import type { ECSWorld } from '@metro/shared';
import type { HelicopterComponent } from '../ecs/components';
import type { DriveInputs } from '../engine/input/types';
import { clamp, lerp, quat, Quat, vec3, Vec3 } from '../engine/math';
import {
  decodeFloat16,
  encodeFloat16,
  packDeformByte,
  packSmallestThreeQuat,
  packUint8SignedAngle,
  packUint8Unit,
  packUint8WrappedAngle,
  RAW_CAR_FRAME_BYTES,
  REPLAY_FLAG_AIRBORNE,
  REPLAY_FLAG_BRAKING,
  REPLAY_FLAG_DETACH_FRONT_BUMPER,
  REPLAY_FLAG_DETACH_HOOD,
  REPLAY_FLAG_DETACH_REAR_BUMPER,
  REPLAY_FLAG_DETACH_SPOILER,
  REPLAY_FLAG_DRIFTING,
  REPLAY_FLAG_HEADLIGHTS,
  REPLAY_MASK_BEACON,
  REPLAY_MASK_ANG,
  REPLAY_MASK_POS,
  REPLAY_MASK_POS_ABS,
  REPLAY_MASK_ROT,
  REPLAY_MASK_STATE,
  REPLAY_MASK_VEL,
  REPLAY_MASK_WHEELS,
  REPLAY_POS_ABS_UNIT_M,
  ReplayByteReader,
  ReplayByteWriter,
  unpackDeformByte,
  unpackSmallestThreeQuat,
  unpackUint8SignedAngle,
  unpackUint8Unit,
  unpackUint8WrappedAngle,
} from './replayCodec';
import type { AgentPhysicsBody } from '../engine/physics';
import { REPLAY_RULES } from '../game/content/replayRules';
import type { SignalPlan } from '../game/trafficRules';
import { ReplaySignalNotes, type ReplaySignals } from './replaySignals';
import { personAt, ReplayPeopleNotes, type ReplayPersonKey, type ReplayPersonPose } from './replayPeople';
import { noteParkedCar, parkedCarAt, type ReplayParkedKey, type ReplayParkedPose } from './replayParkedCars';
import { noteHelicopter, ReplayHelicopterKey, showHelicopterAt } from './replayHelicopter';

export const MAX_REPLAY_CARS = 20;
export const MIN_REPLAY_HZ = 10;
export const MAX_REPLAY_HZ = 30;
export const DEFAULT_REPLAY_HZ = 20;
/** A replay holds the last this long of a drive. */
export const MAX_REPLAY_DURATION_SEC = REPLAY_RULES.lastMin * 60;
/** What is older is dropped once there is this much of it, not with every frame. */
const DROP_EVERY_SEC = 30;
const INPUT_STEPS_PER_SEC = 60;
/** Numbers per entry of `inputs`: how many steps, then what they were. */
const INPUT_FIELDS = 5;
/** Emit a full random-access anchor keyframe every 40 recorded frames (~2s at 20 Hz). */
export const REPLAY_ANCHOR_INTERVAL = 40;

export type ReplayEventTag =
  | 'collision'
  | 'sparks'
  | 'tireSmokeBurst'
  | 'gearShift'
  | 'exhaustBackfire'
  | 'partDetach'
  /** A police car broke down for good, and was put back in order. */
  | 'wrecked'
  | 'repaired';

export interface ReplayEventRecord {
  timeSec: number;
  tag: ReplayEventTag;
  carSlot: number;
  x: number;
  y: number;
  z: number;
  intensity: number;
  /** Optional variant index (e.g. gear index, part index 0..3). */
  variant: number;
}

export type ReplayCarRole = 'player' | 'rival' | 'roamer' | 'remote' | 'traffic' | 'police';

export interface ReplayCarRosterEntry {
  slot: number;
  vehicleId: string;
  name: string;
  color: [number, number, number];
  role: ReplayCarRole;
}

export interface ReplayCarPose {
  active: boolean;
  slot: number;
  position: Vec3;
  rotation: Quat;
  velocity: Vec3;
  angularVelocity: Vec3;
  steerRad: number;
  wheelSpinRad: number;
  suspension: [number, number, number, number];
  deformLevels: [number, number, number, number];
  braking: boolean;
  drifting: boolean;
  airborne: boolean;
  detachedFrontBumper: boolean;
  detachedRearBumper: boolean;
  detachedSpoiler: boolean;
  detachedHood: boolean;
  headlightsOn: boolean;
  /** Its police roof bar flashes. */
  beaconOn?: boolean;
}

export interface ReplayCarSampleInput {
  slot: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  avx: number;
  avy: number;
  avz: number;
  steerRad: number;
  wheelSpinRad: number;
  suspension: readonly [number, number, number, number];
  deformLevels: readonly [number, number, number, number];
  braking: boolean;
  drifting: boolean;
  airborne: boolean;
  detachedFrontBumper: boolean;
  detachedRearBumper: boolean;
  detachedSpoiler: boolean;
  detachedHood: boolean;
  headlightsOn: boolean;
  beaconOn?: boolean;
}

export interface ReplayAnchorEntry {
  frameIndex: number;
  timeSec: number;
  byteOffset: number;
}

export interface ReplayMemoryFootprint {
  totalBytes: number;
  keyframeBytes: number;
  inputBytes: number;
  eventBytes: number;
  rawEquivalentBytes: number;
  compressionRatio: number;
  frameCount: number;
  durationSec: number;
}

export interface RaceReplayRecording {
  readonly version: 1;
  readonly levelId: string;
  readonly missionId: string;
  readonly sampleHz: number;
  readonly roster: readonly ReplayCarRosterEntry[];
  readonly keyframeBytes: Uint8Array;
  readonly keyframeByteLength: number;
  readonly anchors: readonly ReplayAnchorEntry[];
  readonly frameTimes: readonly number[];
  readonly frameCount: number;
  readonly durationSec: number;
  readonly inputs: readonly number[];
  readonly events: readonly ReplayEventRecord[];
  readonly helicopter: readonly ReplayHelicopterKey[];
  /** The cars from the curb, by their place in the city's list of them: the same in every game of it. */
  readonly parked: ReadonlyMap<number, readonly ReplayParkedKey[]>;
  /** The people near the player, by their place among the city's people; recordings from before they were noted have none. */
  readonly people?: ReadonlyMap<number, readonly ReplayPersonKey[]>;
  /** The traffic lights; one kept before they were recorded has none. */
  readonly signals?: ReplaySignals;
  readonly rawCarFrameCount: number;
}

interface SlotQuantCache {
  valid: boolean;
  posMmX: number;
  posMmY: number;
  posMmZ: number;
  packedQuat: number;
  velX16: number;
  velY16: number;
  velZ16: number;
  angX16: number;
  angY16: number;
  angZ16: number;
  steerByte: number;
  spinByte: number;
  susp0: number;
  susp1: number;
  susp2: number;
  susp3: number;
  flagsByte: number;
  deformByte: number;
}

function createQuantCache(): SlotQuantCache {
  return {
    valid: false,
    posMmX: 0,
    posMmY: 0,
    posMmZ: 0,
    packedQuat: 0,
    velX16: 0,
    velY16: 0,
    velZ16: 0,
    angX16: 0,
    angY16: 0,
    angZ16: 0,
    steerByte: 128,
    spinByte: 0,
    susp0: 0,
    susp1: 0,
    susp2: 0,
    susp3: 0,
    flagsByte: 0,
    deformByte: 0,
  };
}

export function createEmptyReplayPose(slot = 0): ReplayCarPose {
  return {
    active: false,
    slot,
    position: vec3.create(),
    rotation: quat.identity(),
    velocity: vec3.create(),
    angularVelocity: vec3.create(),
    steerRad: 0,
    wheelSpinRad: 0,
    suspension: [0, 0, 0, 0],
    deformLevels: [0, 0, 0, 0],
    braking: false,
    drifting: false,
    airborne: false,
    detachedFrontBumper: false,
    detachedRearBumper: false,
    detachedSpoiler: false,
    detachedHood: false,
    headlightsOn: false,
  };
}

function copyReplayPose(dst: ReplayCarPose, src: Readonly<ReplayCarPose>): void {
  dst.active = src.active;
  dst.slot = src.slot;
  vec3.copy(dst.position, src.position);
  quat.copy(dst.rotation, src.rotation);
  vec3.copy(dst.velocity, src.velocity);
  vec3.copy(dst.angularVelocity, src.angularVelocity);
  dst.steerRad = src.steerRad;
  dst.wheelSpinRad = src.wheelSpinRad;
  dst.suspension[0] = src.suspension[0];
  dst.suspension[1] = src.suspension[1];
  dst.suspension[2] = src.suspension[2];
  dst.suspension[3] = src.suspension[3];
  dst.deformLevels[0] = src.deformLevels[0];
  dst.deformLevels[1] = src.deformLevels[1];
  dst.deformLevels[2] = src.deformLevels[2];
  dst.deformLevels[3] = src.deformLevels[3];
  dst.braking = src.braking;
  dst.drifting = src.drifting;
  dst.airborne = src.airborne;
  dst.detachedFrontBumper = src.detachedFrontBumper;
  dst.detachedRearBumper = src.detachedRearBumper;
  dst.detachedSpoiler = src.detachedSpoiler;
  dst.detachedHood = src.detachedHood;
  dst.headlightsOn = src.headlightsOn;
  dst.beaconOn = src.beaconOn;
}

function lerpWrappedAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/** Leaves of a list of notes the last one from before `timeSec`, which says how things stood then, and all later ones. */
function dropOldNotes(notes: { timeSec: number }[], timeSec: number): void {
  let n = 0;
  while (n + 1 < notes.length && notes[n + 1].timeSec <= timeSec) n++;
  notes.splice(0, n);
}

/**
 * Hybrid Keyframe + Input + Discrete Event Recorder for multi-car race replays
 * (up to 20 cars at 10–30 Hz). Of a longer session it holds the last `MAX_REPLAY_DURATION_SEC`.
 */
export class RaceReplayRecorder {
  public readonly sampleHz: number;
  public readonly sampleIntervalSec: number;
  public levelId = '';
  public missionId = '';
  public recording = false;

  private readonly writer: ReplayByteWriter;
  /** All times in here count from the start of the session; `buildRecording` makes them count from the oldest frame left. */
  private readonly anchors: ReplayAnchorEntry[] = [];
  private readonly frameOffsets: number[] = [];
  private readonly frameTimes: number[] = [];
  private readonly roster: ReplayCarRosterEntry[] = [];
  private readonly events: ReplayEventRecord[] = [];
  private readonly helicopter: ReplayHelicopterKey[] = [];
  private readonly parked = new Map<number, ReplayParkedKey[]>();
  private readonly signals = new ReplaySignalNotes();
  private readonly people = new ReplayPeopleNotes();
  private readonly inputs: number[] = [];
  private readonly prevCache: SlotQuantCache[];

  private inputSteps = 0;
  private startTimeSec = 0;
  private nextCaptureRelSec = 0;
  private frameCount = 0;
  private rawCarFrameCount = 0;
  private lastTimeSec = 0;

  constructor(sampleHz = DEFAULT_REPLAY_HZ, initialBufferBytes = 256 * 1024) {
    this.sampleHz = clamp(Math.round(sampleHz), MIN_REPLAY_HZ, MAX_REPLAY_HZ);
    this.sampleIntervalSec = 1 / this.sampleHz;
    this.writer = new ReplayByteWriter(initialBufferBytes);
    this.prevCache = Array.from({ length: MAX_REPLAY_CARS }, () => createQuantCache());
  }

  public get currentDurationSec(): number {
    return this.frameCount > 0 ? this.lastTimeSec - this.frameTimes[0] : 0;
  }

  public get recordedFrameCount(): number {
    return this.frameCount;
  }

  public get carCount(): number {
    return this.roster.length;
  }

  public get eventCount(): number {
    return this.events.length;
  }

  public startSession(
    levelId: string,
    missionId: string,
    elapsedWorldSec: number,
    roster: readonly ReplayCarRosterEntry[],
  ): void {
    this.levelId = levelId;
    this.missionId = missionId;
    this.recording = true;
    this.writer.clear();
    this.anchors.length = 0;
    this.frameTimes.length = 0;
    this.frameOffsets.length = 0;
    this.roster.length = 0;
    for (let i = 0; i < roster.length && i < MAX_REPLAY_CARS; i++) {
      const r = roster[i];
      this.roster.push({
        slot: r.slot,
        vehicleId: r.vehicleId,
        name: r.name,
        color: [r.color[0], r.color[1], r.color[2]],
        role: r.role,
      });
    }
    this.events.length = 0;
    this.helicopter.length = 0;
    this.parked.clear();
    this.signals.clear();
    this.people.clear();
    this.inputs.length = 0;
    this.inputSteps = 0;
    for (let i = 0; i < MAX_REPLAY_CARS; i++) {
      this.prevCache[i].valid = false;
    }
    this.startTimeSec = elapsedWorldSec;
    this.nextCaptureRelSec = 0;
    this.frameCount = 0;
    this.rawCarFrameCount = 0;
    this.lastTimeSec = 0;
  }

  public addRosterCar(entry: Omit<ReplayCarRosterEntry, 'slot'>): number {
    if (!this.recording || this.roster.length >= MAX_REPLAY_CARS) return -1;
    const slot = this.roster.length;
    this.roster.push({
      slot,
      vehicleId: entry.vehicleId,
      name: entry.name,
      color: [entry.color[0], entry.color[1], entry.color[2]],
      role: entry.role,
    });
    this.prevCache[slot].valid = false;
    return slot;
  }

  public stop(): void {
    this.recording = false;
  }

  public recordInputStep(inputs: Readonly<DriveInputs>, manual: boolean, gear: number): void {
    if (!this.recording) return;
    this.inputSteps++;
    const t = Math.round(clamp(inputs.throttle, 0, 1) * 1000);
    const b = Math.round(clamp(inputs.brake, 0, 1) * 1000);
    const s = Math.round(clamp(inputs.steer, -1, 1) * 1000);
    const bits = (inputs.handbrake ? 1 : 0) | (manual ? 2 : 0) | ((clamp(Math.round(gear), -1, 5) + 1) << 2);
    const n = this.inputs.length;
    if (n >= 5 && this.inputs[n - 4] === t && this.inputs[n - 3] === b && this.inputs[n - 2] === s && this.inputs[n - 1] === bits) {
      this.inputs[n - 5]++;
      return;
    }
    this.inputs.push(1, t, b, s, bits);
  }

  /** Cars at the curb hardly ever move, so they take no slot either. */
  public recordParkedCar(worldTimeSec: number, index: number, body: Readonly<AgentPhysicsBody>, here: boolean, driving: boolean): void {
    const relTime = Math.max(0, worldTimeSec - this.startTimeSec);
    if (!this.recording) return;
    let keys = this.parked.get(index);
    if (!keys) this.parked.set(index, (keys = []));
    noteParkedCar(keys, relTime, body, here, driving);
  }

  /** What the traffic lights go by, crossing by crossing (`crossingPlans`). */
  public recordSignals(worldTimeSec: number, plans: readonly Readonly<SignalPlan>[]): void {
    if (this.recording) this.signals.note(Math.max(0, worldTimeSec - this.startTimeSec), plans, worldTimeSec);
  }

  /** The people near the player, a few times a second. */
  public recordPeople(worldTimeSec: number, world: ECSWorld, player: Readonly<{ x: number; z: number }>): void {
    if (this.recording) this.people.note(Math.max(0, worldTimeSec - this.startTimeSec), world, player);
  }

  /** The police helicopter is no car and takes no slot. */
  public recordHelicopter(worldTimeSec: number, h: Readonly<HelicopterComponent>): void {
    const relTime = Math.max(0, worldTimeSec - this.startTimeSec);
    if (this.recording) noteHelicopter(this.helicopter, relTime, h);
  }

  public recordEvent(
    worldTimeSec: number,
    tag: ReplayEventTag,
    carSlot: number,
    x: number,
    y: number,
    z: number,
    intensity = 1,
    variant = 0,
  ): void {
    if (!this.recording) return;
    const relTime = Math.max(0, worldTimeSec - this.startTimeSec);
    this.events.push({
      timeSec: relTime,
      tag,
      carSlot,
      x,
      y,
      z,
      intensity: clamp(intensity, 0, 2),
      variant,
    });
  }

  public shouldCapture(worldTimeSec: number, force = false): boolean {
    if (!this.recording) return false;
    const rel = Math.max(0, worldTimeSec - this.startTimeSec);
    return force || rel + 1e-6 >= this.nextCaptureRelSec;
  }

  public captureKeyFrame(worldTimeSec: number, cars: readonly ReplayCarSampleInput[], forceAnchor = false): boolean {
    if (!this.recording) return false;
    const relTime = Math.max(0, worldTimeSec - this.startTimeSec);
    if (relTime - (this.frameTimes[0] ?? relTime) > MAX_REPLAY_DURATION_SEC + DROP_EVERY_SEC) this.dropBefore(relTime - MAX_REPLAY_DURATION_SEC);

    const lastAnchor = this.anchors[this.anchors.length - 1];
    const isAnchor = forceAnchor || !lastAnchor || this.frameCount - lastAnchor.frameIndex >= REPLAY_ANCHOR_INTERVAL;
    if (isAnchor) {
      this.anchors.push({
        frameIndex: this.frameCount,
        timeSec: relTime,
        byteOffset: this.writer.length,
      });
      // Reading starts at an anchor, so a car that is not in this one has to come back whole.
      for (const cache of this.prevCache) cache.valid = false;
    }
    this.frameTimes.push(relTime);
    this.frameOffsets.push(this.writer.length);
    this.lastTimeSec = relTime;
    this.frameCount++;
    while (this.nextCaptureRelSec <= relTime + 1e-6) {
      this.nextCaptureRelSec += this.sampleIntervalSec;
    }

    const activeCars = Math.min(cars.length, MAX_REPLAY_CARS);
    this.writer.writeFloat32(relTime);
    this.writer.writeUint8(activeCars);
    this.writer.writeUint8(isAnchor ? 1 : 0);

    for (let i = 0; i < activeCars; i++) {
      const car = cars[i];
      const slot = clamp(car.slot, 0, MAX_REPLAY_CARS - 1);
      const prev = this.prevCache[slot];
      this.rawCarFrameCount++;

      const posMmX = Math.round(car.x / REPLAY_POS_ABS_UNIT_M);
      const posMmY = Math.round(car.y / REPLAY_POS_ABS_UNIT_M);
      const posMmZ = Math.round(car.z / REPLAY_POS_ABS_UNIT_M);

      const packedQuat = packSmallestThreeQuat(car.qx, car.qy, car.qz, car.qw);
      const velX16 = encodeFloat16(car.vx);
      const velY16 = encodeFloat16(car.vy);
      const velZ16 = encodeFloat16(car.vz);
      const angX16 = encodeFloat16(car.avx);
      const angY16 = encodeFloat16(car.avy);
      const angZ16 = encodeFloat16(car.avz);
      const steerByte = packUint8SignedAngle(car.steerRad);
      const spinByte = packUint8WrappedAngle(car.wheelSpinRad);
      const susp0 = packUint8Unit(car.suspension[0]);
      const susp1 = packUint8Unit(car.suspension[1]);
      const susp2 = packUint8Unit(car.suspension[2]);
      const susp3 = packUint8Unit(car.suspension[3]);
      const flagsByte =
        (car.braking ? REPLAY_FLAG_BRAKING : 0) |
        (car.drifting ? REPLAY_FLAG_DRIFTING : 0) |
        (car.airborne ? REPLAY_FLAG_AIRBORNE : 0) |
        (car.detachedFrontBumper ? REPLAY_FLAG_DETACH_FRONT_BUMPER : 0) |
        (car.detachedRearBumper ? REPLAY_FLAG_DETACH_REAR_BUMPER : 0) |
        (car.detachedSpoiler ? REPLAY_FLAG_DETACH_SPOILER : 0) |
        (car.detachedHood ? REPLAY_FLAG_DETACH_HOOD : 0) |
        (car.headlightsOn ? REPLAY_FLAG_HEADLIGHTS : 0);
      const deformByte = packDeformByte([
        car.deformLevels[0],
        car.deformLevels[1],
        car.deformLevels[2],
        car.deformLevels[3],
      ]);

      let mask = 0;
      let useAbsPos = isAnchor || !prev.valid;
      let dqx = 0;
      let dqy = 0;
      let dqz = 0;

      if (useAbsPos) {
        mask =
          REPLAY_MASK_POS |
          REPLAY_MASK_POS_ABS |
          REPLAY_MASK_ROT |
          REPLAY_MASK_VEL |
          REPLAY_MASK_ANG |
          REPLAY_MASK_WHEELS |
          REPLAY_MASK_STATE;
      } else {
        // Compute quantized 2mm deltas relative to the exact prior quantized position so decoder stays locked.
        dqx = Math.round((posMmX - prev.posMmX) / 2);
        dqy = Math.round((posMmY - prev.posMmY) / 2);
        dqz = Math.round((posMmZ - prev.posMmZ) / 2);
        if (dqx !== 0 || dqy !== 0 || dqz !== 0) {
          if (Math.abs(dqx) > 32766 || Math.abs(dqy) > 32766 || Math.abs(dqz) > 32766) {
            useAbsPos = true;
            mask |= REPLAY_MASK_POS | REPLAY_MASK_POS_ABS;
          } else {
            mask |= REPLAY_MASK_POS;
          }
        }
        if (packedQuat !== prev.packedQuat) mask |= REPLAY_MASK_ROT;
        if (velX16 !== prev.velX16 || velY16 !== prev.velY16 || velZ16 !== prev.velZ16) mask |= REPLAY_MASK_VEL;
        if (angX16 !== prev.angX16 || angY16 !== prev.angY16 || angZ16 !== prev.angZ16) mask |= REPLAY_MASK_ANG;
        if (
          steerByte !== prev.steerByte ||
          spinByte !== prev.spinByte ||
          susp0 !== prev.susp0 ||
          susp1 !== prev.susp1 ||
          susp2 !== prev.susp2 ||
          susp3 !== prev.susp3
        ) {
          mask |= REPLAY_MASK_WHEELS;
        }
        if (flagsByte !== prev.flagsByte || deformByte !== prev.deformByte) mask |= REPLAY_MASK_STATE;
      }

      this.writer.writeUint8(slot);
      this.writer.writeUint8(car.beaconOn ? mask | REPLAY_MASK_BEACON : mask);

      if ((mask & REPLAY_MASK_POS) !== 0) {
        if (useAbsPos) {
          this.writer.writeInt32(posMmX);
          this.writer.writeInt32(posMmY);
          this.writer.writeInt32(posMmZ);
          prev.posMmX = posMmX;
          prev.posMmY = posMmY;
          prev.posMmZ = posMmZ;
        } else {
          this.writer.writeInt16(dqx);
          this.writer.writeInt16(dqy);
          this.writer.writeInt16(dqz);
          prev.posMmX += dqx * 2;
          prev.posMmY += dqy * 2;
          prev.posMmZ += dqz * 2;
        }
      }

      if ((mask & REPLAY_MASK_ROT) !== 0) {
        this.writer.writeUint32(packedQuat);
        prev.packedQuat = packedQuat;
      }
      if ((mask & REPLAY_MASK_VEL) !== 0) {
        this.writer.writeUint16(velX16);
        this.writer.writeUint16(velY16);
        this.writer.writeUint16(velZ16);
        prev.velX16 = velX16;
        prev.velY16 = velY16;
        prev.velZ16 = velZ16;
      }
      if ((mask & REPLAY_MASK_ANG) !== 0) {
        this.writer.writeUint16(angX16);
        this.writer.writeUint16(angY16);
        this.writer.writeUint16(angZ16);
        prev.angX16 = angX16;
        prev.angY16 = angY16;
        prev.angZ16 = angZ16;
      }
      if ((mask & REPLAY_MASK_WHEELS) !== 0) {
        this.writer.writeUint8(steerByte);
        this.writer.writeUint8(spinByte);
        this.writer.writeUint8(susp0);
        this.writer.writeUint8(susp1);
        this.writer.writeUint8(susp2);
        this.writer.writeUint8(susp3);
        prev.steerByte = steerByte;
        prev.spinByte = spinByte;
        prev.susp0 = susp0;
        prev.susp1 = susp1;
        prev.susp2 = susp2;
        prev.susp3 = susp3;
      }
      if ((mask & REPLAY_MASK_STATE) !== 0) {
        this.writer.writeUint8(flagsByte);
        this.writer.writeUint8(deformByte);
        prev.flagsByte = flagsByte;
        prev.deformByte = deformByte;
      }

      prev.valid = true;
    }

    return true;
  }

  /**
   * Drops what was before `timeSec`, from one anchor on: reading can start at any of them. What still counts at that
   * moment stays: where the parked cars, the people and the helicopter were, what the lights went by, and who stood wrecked.
   */
  private dropBefore(timeSec: number): void {
    const n = this.anchors.findIndex((a) => a.timeSec >= timeSec);
    if (n <= 0) return;
    const first = this.anchors[n];
    const { bytes } = this.writer;
    // How many cars each frame dropped had is in its head.
    for (let f = 0; f < first.frameIndex; f++) this.rawCarFrameCount -= bytes[this.frameOffsets[f] + 4];
    this.writer.dropFirst(first.byteOffset);
    this.frameTimes.splice(0, first.frameIndex);
    this.frameOffsets.splice(0, first.frameIndex);
    for (let i = 0; i < this.frameOffsets.length; i++) this.frameOffsets[i] -= first.byteOffset;
    this.frameCount -= first.frameIndex;
    this.anchors.splice(0, n);
    const { frameIndex, byteOffset, timeSec: from } = first;
    for (const a of this.anchors) {
      a.frameIndex -= frameIndex;
      a.byteOffset -= byteOffset;
    }

    const wrecks = new Map<number, ReplayEventRecord>();
    const gone = this.events.findIndex((e) => e.timeSec >= from);
    for (const e of this.events.splice(0, gone < 0 ? this.events.length : gone)) {
      if (e.tag === 'wrecked') wrecks.set(e.carSlot, e);
      else if (e.tag === 'repaired') wrecks.delete(e.carSlot);
    }
    this.events.unshift(...wrecks.values());
    dropOldNotes(this.helicopter, from);
    for (const keys of this.parked.values()) dropOldNotes(keys, from);
    for (const keys of this.signals.calls.values()) dropOldNotes(keys, from);
    this.people.forget((keys) => dropOldNotes(keys, from));

    const most = Math.ceil((this.lastTimeSec - from) * INPUT_STEPS_PER_SEC);
    let runs = 0;
    while (runs < this.inputs.length && this.inputSteps - this.inputs[runs] >= most) {
      this.inputSteps -= this.inputs[runs];
      runs += INPUT_FIELDS;
    }
    this.inputs.splice(0, runs);
  }

  public getMemoryFootprint(): ReplayMemoryFootprint {
    const keyframeBytes = this.writer.length;
    const inputBytes = this.inputs.length * 4;
    const eventBytes = this.events.length * 32;
    const totalBytes = keyframeBytes + inputBytes + eventBytes;
    const rawEquivalentBytes = Math.max(1, this.rawCarFrameCount * RAW_CAR_FRAME_BYTES);
    return {
      totalBytes,
      keyframeBytes,
      inputBytes,
      eventBytes,
      rawEquivalentBytes,
      compressionRatio: Number((rawEquivalentBytes / Math.max(1, keyframeBytes)).toFixed(2)),
      frameCount: this.frameCount,
      durationSec: this.currentDurationSec,
    };
  }

  /** Produces a self-contained snapshot of the current recording for Replay Theatre playback. */
  public buildRecording(): RaceReplayRecording {
    this.dropBefore(this.lastTimeSec - MAX_REPLAY_DURATION_SEC);
    const from = this.frameTimes[0] ?? 0;
    const since = <T extends { timeSec: number }>(notes: readonly T[]): T[] => notes.map((n) => ({ ...n, timeSec: Math.max(0, n.timeSec - from) }));
    const keyframeBytes = this.writer.bytes.slice(0, this.writer.length);
    const view = new DataView(keyframeBytes.buffer);
    if (from > 0) this.frameOffsets.forEach((offset, i) => view.setFloat32(offset, this.frameTimes[i] - from, true));
    return {
      version: 1,
      levelId: this.levelId,
      missionId: this.missionId,
      sampleHz: this.sampleHz,
      roster: this.roster.map((r) => ({ ...r, color: [r.color[0], r.color[1], r.color[2]] })),
      keyframeBytes,
      keyframeByteLength: this.writer.length,
      anchors: since(this.anchors),
      frameTimes: this.frameTimes.map((t) => t - from),
      frameCount: this.frameCount,
      durationSec: this.currentDurationSec,
      inputs: this.inputs.slice(),
      events: since(this.events),
      helicopter: since(this.helicopter),
      parked: new Map([...this.parked].map(([index, keys]) => [index, since(keys)])),
      people: new Map([...this.people.all(from)].map(([index, keys]) => [index, since(keys)])),
      signals: { startSec: this.startTimeSec + from, calls: new Map([...this.signals.calls].map(([index, keys]) => [index, since(keys)])) },
      rawCarFrameCount: this.rawCarFrameCount,
    };
  }
}

/**
 * Decodes, scrubs, and interpolates bit-packed multi-car race replays with O(1)
 * anchor random-access seeking and zero per-frame allocations during playback.
 */
export class RaceReplayPlayer {
  public readonly data: RaceReplayRecording;
  public currentTimeSec = 0;
  public playing = true;
  public playbackSpeed = 1;

  private readonly stateA: ReplayCarPose[];
  private readonly stateB: ReplayCarPose[];
  private readonly interpPoses: ReplayCarPose[];
  private readonly decodePosMm: Int32Array;
  private readonly scratchEvents: ReplayEventRecord[] = [];
  private readonly wrecks: readonly ReplayEventRecord[];

  private loadedFrameA = -1;
  private loadedFrameB = -1;

  constructor(recording: RaceReplayRecording) {
    this.data = recording;
    this.wrecks = recording.events.filter((e) => e.tag === 'wrecked' || e.tag === 'repaired');
    this.stateA = Array.from({ length: MAX_REPLAY_CARS }, (_, s) => createEmptyReplayPose(s));
    this.stateB = Array.from({ length: MAX_REPLAY_CARS }, (_, s) => createEmptyReplayPose(s));
    this.interpPoses = Array.from({ length: MAX_REPLAY_CARS }, (_, s) => createEmptyReplayPose(s));
    this.decodePosMm = new Int32Array(MAX_REPLAY_CARS * 3);
    this.seek(0);
  }

  public get durationSec(): number {
    return this.data.durationSec;
  }

  public getCarPose(slot: number): Readonly<ReplayCarPose> | null {
    if (slot < 0 || slot >= MAX_REPLAY_CARS) return null;
    return this.interpPoses[slot].active ? this.interpPoses[slot] : null;
  }

  /** Where a car from the curb was at this moment of the replay, in `out`; false when it was not there. */
  public parkedCar(index: number, out: ReplayParkedPose): boolean {
    return parkedCarAt(this.data.parked.get(index) ?? [], this.currentTimeSec, out);
  }

  /** Where one of the people was at this moment of the replay, in `out`; false when they were not near. */
  public person(index: number, out: ReplayPersonPose): boolean {
    return personAt(this.data.people?.get(index) ?? [], this.currentTimeSec, out);
  }

  /** Puts the police helicopter where it was at this moment of the replay. */
  public showHelicopter(h: HelicopterComponent): void {
    showHelicopterAt(this.data.helicopter, this.currentTimeSec, h);
  }

  /** Whether a car stands wrecked at this moment of the replay, whichever way it is played or wound to. */
  public isWrecked(slot: number): boolean {
    let wrecked = false;
    for (const e of this.wrecks) if (e.carSlot === slot && e.timeSec <= this.currentTimeSec) wrecked = e.tag === 'wrecked';
    return wrecked;
  }

  public getRoster(): readonly ReplayCarRosterEntry[] {
    return this.data.roster;
  }

  public seek(targetSec: number): void {
    const dur = this.data.durationSec;
    const t = clamp(targetSec, 0, dur);
    this.currentTimeSec = t;

    const frameTimes = this.data.frameTimes;
    const count = this.data.frameCount;
    if (count === 0) return;
    if (count === 1) {
      this.decodeWindow(0, 0);
      this.interpolate(0);
      return;
    }

    // Binary search largest frameIndex whose timestamp <= t.
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (frameTimes[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    const frameA = lo;
    const frameB = Math.min(count - 1, frameA + 1);
    if (frameA !== this.loadedFrameA || frameB !== this.loadedFrameB) {
      this.decodeWindow(frameA, frameB);
    }
    const tA = frameTimes[frameA];
    const tB = frameTimes[frameB];
    const span = tB - tA;
    const alpha = span > 1e-6 ? clamp((t - tA) / span, 0, 1) : 0;
    this.interpolate(alpha);
  }

  /**
   * Advances playback cursor by `dt * playbackSpeed` (supports reverse speeds,
   * slow motion, and fast-forward) and returns crossed discrete events.
   */
  public stepPlayback(dt: number): { timeSec: number; events: readonly ReplayEventRecord[]; finished: boolean } {
    this.scratchEvents.length = 0;
    const prevTime = this.currentTimeSec;
    if (!this.playing || this.data.frameCount === 0) {
      return { timeSec: prevTime, events: this.scratchEvents, finished: false };
    }

    const rawNext = prevTime + dt * this.playbackSpeed;
    let finished = false;
    let nextTime = rawNext;
    if (rawNext >= this.data.durationSec) {
      nextTime = this.data.durationSec;
      this.playing = false;
      finished = true;
    } else if (rawNext <= 0) {
      nextTime = 0;
      if (this.playbackSpeed < 0) {
        this.playing = false;
        finished = true;
      }
    }

    this.seek(nextTime);

    const events = this.data.events;
    if (this.playbackSpeed >= 0 && nextTime > prevTime) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.timeSec > prevTime && ev.timeSec <= nextTime) {
          this.scratchEvents.push(ev);
        }
      }
    } else if (this.playbackSpeed < 0 && nextTime < prevTime) {
      for (let i = events.length - 1; i >= 0; i--) {
        const ev = events[i];
        if (ev.timeSec >= nextTime && ev.timeSec < prevTime) {
          this.scratchEvents.push(ev);
        }
      }
    }

    return { timeSec: nextTime, events: this.scratchEvents, finished };
  }

  private decodeWindow(targetFrameA: number, targetFrameB: number): void {
    const anchors = this.data.anchors;
    if (anchors.length === 0) return;

    // Binary search nearest prior anchor <= targetFrameA.
    let lo = 0;
    let hi = anchors.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (anchors[mid].frameIndex <= targetFrameA) lo = mid;
      else hi = mid - 1;
    }
    const anchor = anchors[lo];

    for (let s = 0; s < MAX_REPLAY_CARS; s++) {
      this.stateA[s].active = false;
      this.stateB[s].active = false;
    }
    this.decodePosMm.fill(0);

    const reader = new ReplayByteReader(this.data.keyframeBytes, this.data.keyframeByteLength);
    reader.offset = anchor.byteOffset;

    for (let f = anchor.frameIndex; f <= targetFrameB && !reader.eof; f++) {
      reader.readFloat32(); // timeSec
      const carCount = reader.readUint8();
      reader.readUint8(); // isAnchor

      for (let c = 0; c < carCount; c++) {
        const slot = reader.readUint8();
        const mask = reader.readUint8();
        const dst = this.stateB[slot];
        dst.active = true;
        dst.slot = slot;
        dst.beaconOn = (mask & REPLAY_MASK_BEACON) !== 0;
        const p3 = slot * 3;

        if ((mask & REPLAY_MASK_POS) !== 0) {
          if ((mask & REPLAY_MASK_POS_ABS) !== 0) {
            const xMm = reader.readInt32();
            const yMm = reader.readInt32();
            const zMm = reader.readInt32();
            this.decodePosMm[p3] = xMm;
            this.decodePosMm[p3 + 1] = yMm;
            this.decodePosMm[p3 + 2] = zMm;
          } else {
            this.decodePosMm[p3] += reader.readInt16() * 2;
            this.decodePosMm[p3 + 1] += reader.readInt16() * 2;
            this.decodePosMm[p3 + 2] += reader.readInt16() * 2;
          }
          dst.position.x = this.decodePosMm[p3] * REPLAY_POS_ABS_UNIT_M;
          dst.position.y = this.decodePosMm[p3 + 1] * REPLAY_POS_ABS_UNIT_M;
          dst.position.z = this.decodePosMm[p3 + 2] * REPLAY_POS_ABS_UNIT_M;
        }
        if ((mask & REPLAY_MASK_ROT) !== 0) {
          unpackSmallestThreeQuat(reader.readUint32(), dst.rotation);
        }
        if ((mask & REPLAY_MASK_VEL) !== 0) {
          dst.velocity.x = decodeFloat16(reader.readUint16());
          dst.velocity.y = decodeFloat16(reader.readUint16());
          dst.velocity.z = decodeFloat16(reader.readUint16());
        }
        if ((mask & REPLAY_MASK_ANG) !== 0) {
          dst.angularVelocity.x = decodeFloat16(reader.readUint16());
          dst.angularVelocity.y = decodeFloat16(reader.readUint16());
          dst.angularVelocity.z = decodeFloat16(reader.readUint16());
        }
        if ((mask & REPLAY_MASK_WHEELS) !== 0) {
          dst.steerRad = unpackUint8SignedAngle(reader.readUint8());
          dst.wheelSpinRad = unpackUint8WrappedAngle(reader.readUint8());
          dst.suspension[0] = unpackUint8Unit(reader.readUint8());
          dst.suspension[1] = unpackUint8Unit(reader.readUint8());
          dst.suspension[2] = unpackUint8Unit(reader.readUint8());
          dst.suspension[3] = unpackUint8Unit(reader.readUint8());
        }
        if ((mask & REPLAY_MASK_STATE) !== 0) {
          const flags = reader.readUint8();
          const deform = reader.readUint8();
          dst.braking = (flags & REPLAY_FLAG_BRAKING) !== 0;
          dst.drifting = (flags & REPLAY_FLAG_DRIFTING) !== 0;
          dst.airborne = (flags & REPLAY_FLAG_AIRBORNE) !== 0;
          dst.detachedFrontBumper = (flags & REPLAY_FLAG_DETACH_FRONT_BUMPER) !== 0;
          dst.detachedRearBumper = (flags & REPLAY_FLAG_DETACH_REAR_BUMPER) !== 0;
          dst.detachedSpoiler = (flags & REPLAY_FLAG_DETACH_SPOILER) !== 0;
          dst.detachedHood = (flags & REPLAY_FLAG_DETACH_HOOD) !== 0;
          dst.headlightsOn = (flags & REPLAY_FLAG_HEADLIGHTS) !== 0;
          unpackDeformByte(deform, dst.deformLevels);
        }
      }

      if (f === targetFrameA) {
        for (let s = 0; s < MAX_REPLAY_CARS; s++) {
          if (this.stateB[s].active) copyReplayPose(this.stateA[s], this.stateB[s]);
          else this.stateA[s].active = false;
        }
        if (targetFrameA === targetFrameB) break;
      }
    }

    this.loadedFrameA = targetFrameA;
    this.loadedFrameB = targetFrameB;
  }

  private interpolate(alpha: number): void {
    for (let s = 0; s < MAX_REPLAY_CARS; s++) {
      const a = this.stateA[s];
      const b = this.stateB[s];
      const out = this.interpPoses[s];
      if (!a.active && !b.active) {
        out.active = false;
        continue;
      }
      if (!a.active) {
        copyReplayPose(out, b);
        continue;
      }
      if (!b.active) {
        copyReplayPose(out, a);
        continue;
      }

      out.active = true;
      out.slot = s;
      vec3.lerp(out.position, a.position, b.position, alpha);
      quat.slerp(out.rotation, a.rotation, b.rotation, alpha);
      vec3.lerp(out.velocity, a.velocity, b.velocity, alpha);
      vec3.lerp(out.angularVelocity, a.angularVelocity, b.angularVelocity, alpha);
      out.steerRad = lerp(a.steerRad, b.steerRad, alpha);
      out.wheelSpinRad = lerpWrappedAngle(a.wheelSpinRad, b.wheelSpinRad, alpha);
      for (let w = 0; w < 4; w++) {
        out.suspension[w] = lerp(a.suspension[w], b.suspension[w], alpha);
        out.deformLevels[w] = lerp(a.deformLevels[w], b.deformLevels[w], alpha);
      }
      const discrete = alpha < 0.5 ? a : b;
      out.braking = discrete.braking;
      out.drifting = discrete.drifting;
      out.airborne = discrete.airborne;
      out.detachedFrontBumper = discrete.detachedFrontBumper;
      out.detachedRearBumper = discrete.detachedRearBumper;
      out.detachedSpoiler = discrete.detachedSpoiler;
      out.detachedHood = discrete.detachedHood;
      out.headlightsOn = discrete.headlightsOn;
      out.beaconOn = discrete.beaconOn;
    }
  }
}

import { DEFAULT_DIFFICULTY } from '@metro/content';
import type { ECSWorld } from '@metro/shared';
import {
  ActiveComponent,
  KinematicBodyComponent,
  TransformComponent,
} from '../ecs/components';
import { clamp, lerp, quat, Quat, vec3, Vec3 } from '../engine/math';
import type { DynamicPropBody, RaycastVehicle, VehicleDynamics } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import type { MissionManager, MissionProgressSnapshot } from '../game/missions';
import type { PolicePursuitSystem } from '../ecs/police/policePursuitSystem';
import type { PoliceRecoverySystem } from '../ecs/policeRecoverySystem';
import type { PlayerCar } from './playerCar';
import { MEMORY_HZ, PUT_ELSEWHERE_M, RewindMemory, standCarOnBody } from './rewindMemory';

export const MIN_REWIND_DURATION_SEC = 15;
export const MAX_REWIND_DURATION_SEC = 60;
export const DEFAULT_REWIND_DURATION_SEC = 30;
export const REWIND_CAPTURE_HZ = 20;
export const REWIND_INTERVAL_TICKS = 3; // 60 Hz / 3 = 20 Hz
const CAPTURES_PER_MEMORY = REWIND_CAPTURE_HZ / MEMORY_HZ;
const MAX_DELTA_PROPS = 128;
/** Every moment has room for so many props; one with more of them gets more. */
const USUAL_PROPS = 8;
const MAX_NEARBY_AGENTS = 48;
const AGENT_CAPTURE_RADIUS_M = 160;

export interface RewindTarget {
  readonly ecs: ECSWorld;
  readonly city: CitySim;
  readonly missions: MissionManager;
  readonly vehicle: RaycastVehicle;
  readonly car: PlayerCar;
  readonly police: PolicePursuitSystem;
  readonly recovery: PoliceRecoverySystem;
  readonly playerEntity: number;
  elapsedTime: number;
  topSpeedKmh: number;
}

export interface RewindSlot {
  valid: boolean;
  elapsedTime: number;
  topSpeedKmh: number;
  propsSmashed: number;
  dynamics: VehicleDynamics;
  forwardSpeedMs: number;
  isDrifting: boolean;
  wheelSpin: [number, number, number, number];
  wheelSteer: [number, number, number, number];
  wheelBrakeHeat: [number, number, number, number];
  detachedFrontBumper: boolean;
  detachedRearBumper: boolean;
  detachedSpoiler: boolean;
  detachedHood: boolean;
  sinkTimer: number;
  sinkAtX: number;
  sinkAtY: number;
  sinkAtZ: number;
  mission: MissionProgressSnapshot;
  propDeltaCount: number;
  propIndices: Int32Array;
  propPos: Float32Array;
  propRot: Float32Array;
  propVel: Float32Array;
  propAngVel: Float32Array;
  propFlags: Uint8Array;
  agentCount: number;
  agentIds: Int32Array;
  agentPos: Float32Array;
  agentVel: Float32Array;
  agentHeading: Float32Array;
  agentStun: Float32Array;
}

type PropRoom = Pick<RewindSlot, 'propIndices' | 'propPos' | 'propRot' | 'propVel' | 'propAngVel' | 'propFlags'>;

const roomForProps = (count: number): PropRoom => ({
  propIndices: new Int32Array(count),
  propPos: new Float32Array(count * 3),
  propRot: new Float32Array(count * 4),
  propVel: new Float32Array(count * 3),
  propAngVel: new Float32Array(count * 3),
  propFlags: new Uint8Array(count),
});

/** Twice the room for props, with those already in it. */
function growProps(slot: RewindSlot): void {
  const room = roomForProps(slot.propIndices.length * 2);
  for (const key of Object.keys(room) as (keyof PropRoom)[]) room[key].set(slot[key]);
  Object.assign(slot, room);
}

function createRewindSlot(defaultMissionId: string): RewindSlot {
  return {
    valid: false,
    elapsedTime: 0,
    topSpeedKmh: 0,
    propsSmashed: 0,
    dynamics: {
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      velocity: [0, 0, 0],
      angularVelocity: [0, 0, 0],
      steer: 0,
      suspension: [0, 0, 0, 0],
      health: 100,
      engineHealth: 100,
      engineHeat: 0,
      disabledTimer: 0,
      deformLevels: [0, 0, 0, 0],
      transmissionMode: 'auto',
      manualGear: 1,
      reverseArmed: true,
      stoppedSec: 0,
    },
    forwardSpeedMs: 0,
    isDrifting: false,
    wheelSpin: [0, 0, 0, 0],
    wheelSteer: [0, 0, 0, 0],
    wheelBrakeHeat: [0, 0, 0, 0],
    detachedFrontBumper: false,
    detachedRearBumper: false,
    detachedSpoiler: false,
    detachedHood: false,
    sinkTimer: 0,
    sinkAtX: 0,
    sinkAtY: 0,
    sinkAtZ: 0,
    mission: {
      missionId: defaultMissionId,
      status: 'idle',
      failReason: null,
      checkpointIndex: 0,
      currentLap: 1,
      elapsedSec: 0,
      baselineSmashed: 0,
      lastSmashCount: 0,
      racePosition: 1,
      totalRacers: 1,
      difficulty: DEFAULT_DIFFICULTY,
      cargo: 100,
      stuntScore: 0,
      escapeClearSec: 0,
      bustSec: 0,
      tailFarSec: 0,
      tailCloseSec: 0,
    },
    propDeltaCount: 0,
    ...roomForProps(USUAL_PROPS),
    agentCount: 0,
    agentIds: new Int32Array(MAX_NEARBY_AGENTS),
    agentPos: new Float32Array(MAX_NEARBY_AGENTS * 3),
    agentVel: new Float32Array(MAX_NEARBY_AGENTS * 3),
    agentHeading: new Float32Array(MAX_NEARBY_AGENTS),
    agentStun: new Float32Array(MAX_NEARBY_AGENTS),
  };
}

function propWasDisturbed(p: DynamicPropBody): boolean {
  if (p.hitOnce || p.jointBroken) return true;
  const dx = p.position.x - p.homePosition.x;
  const dy = p.position.y - p.homePosition.y;
  const dz = p.position.z - p.homePosition.z;
  if (dx * dx + dy * dy + dz * dz > 1e-4) return true;
  const spdSq = vec3.lenSq(p.velocity) + vec3.lenSq(p.angularVelocity);
  return spdSq > 1e-4;
}

function wrapAngleDelta(fromRad: number, toRad: number): number {
  let d = (toRad - fromRad) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Fixed-memory circular snapshot ring buffer (PDF 04 & 06) covering 15-60s of
 * gameplay at 20 Hz with zero heap allocations during driving, rewind playback,
 * or resumption.
 */
export class RewindRingBuffer {
  public readonly durationSec: number;
  public readonly captureHz = REWIND_CAPTURE_HZ;
  public readonly capacity: number;
  private readonly slots: RewindSlot[];
  private head = 0;
  private count = 0;
  private ticksSinceCapture = REWIND_INTERVAL_TICKS;
  private active = false;
  private cursorFloat = 0;
  /** What the drivers and the police had in mind, and how hurt their cars were. */
  private readonly memory: RewindMemory;
  private capturesSinceMemory = 0;

  public totalCaptures = 0;
  public overwrites = 0;

  private propTouchMask: Uint8Array;
  private propSlotLookupA: Int16Array;
  private propSlotLookupB: Int16Array;
  private readonly agentIndexMap = new Map<number, number>();
  private readonly scratchRotA: Quat = quat.identity();
  private readonly scratchRotB: Quat = quat.identity();
  private readonly scratchOutRot: Quat = quat.identity();
  private readonly scratchPosA: Vec3 = vec3.create();
  private readonly scratchPosB: Vec3 = vec3.create();
  private readonly scratchSinkAt = { x: 0, y: 0, z: 0 };

  constructor(durationSec = DEFAULT_REWIND_DURATION_SEC, propCountHint = 512, defaultMissionId = '') {
    this.durationSec = clamp(durationSec, MIN_REWIND_DURATION_SEC, MAX_REWIND_DURATION_SEC);
    this.capacity = Math.max(10, Math.round(this.durationSec * this.captureHz));
    this.slots = new Array<RewindSlot>(this.capacity);
    for (let i = 0; i < this.capacity; i++) {
      this.slots[i] = createRewindSlot(defaultMissionId);
    }
    this.memory = new RewindMemory(Math.ceil(this.capacity / CAPTURES_PER_MEMORY) + 2);
    const propCap = Math.max(64, propCountHint);
    this.propTouchMask = new Uint8Array(propCap);
    this.propSlotLookupA = new Int16Array(propCap).fill(-1);
    this.propSlotLookupB = new Int16Array(propCap).fill(-1);
  }

  /** The room that the other drivers' part takes, bytes. */
  public get memoryBytes(): number {
    return this.memory.bytes;
  }

  public get length(): number {
    return this.count;
  }

  public get isRewinding(): boolean {
    return this.active;
  }

  public get availableSeconds(): number {
    if (this.count <= 1) return 0;
    const newest = this.getSlot(this.count - 1);
    const oldest = this.getSlot(0);
    return Math.max(0, newest.elapsedTime - oldest.elapsedTime);
  }

  public get rewindCursorSeconds(): number {
    if (!this.active || this.count <= 1) return this.availableSeconds;
    const idxA = Math.floor(this.cursorFloat);
    const idxB = Math.min(this.count - 1, idxA + 1);
    const t = this.cursorFloat - idxA;
    const sA = this.getSlot(idxA);
    const sB = this.getSlot(idxB);
    const oldest = this.getSlot(0);
    return Math.max(0, lerp(sA.elapsedTime, sB.elapsedTime, t) - oldest.elapsedTime);
  }

  private getSlot(logicalIndex: number): RewindSlot {
    const start = this.count === 0 ? 0 : (this.head - this.count + this.capacity) % this.capacity;
    return this.slots[(start + logicalIndex) % this.capacity];
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
    this.ticksSinceCapture = REWIND_INTERVAL_TICKS;
    this.active = false;
    this.cursorFloat = 0;
    this.memory.clear();
    this.capturesSinceMemory = CAPTURES_PER_MEMORY;
  }

  public recordIfDue(target: RewindTarget, force = false): boolean {
    if (this.active) return false;
    this.ticksSinceCapture++;
    if (!force && this.ticksSinceCapture < REWIND_INTERVAL_TICKS) return false;
    this.ticksSinceCapture = 0;
    this.captureIntoNextSlot(target);
    if (force || ++this.capturesSinceMemory >= CAPTURES_PER_MEMORY) {
      this.capturesSinceMemory = 0;
      this.memory.keep(target, target.elapsedTime);
    }
    return true;
  }

  private captureIntoNextSlot(target: RewindTarget): void {
    const slot = this.slots[this.head];
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    } else {
      this.overwrites++;
    }
    this.totalCaptures++;

    slot.valid = true;
    slot.elapsedTime = target.elapsedTime;
    slot.topSpeedKmh = target.topSpeedKmh;

    const v = target.vehicle;
    v.writeDynamicsInto(slot.dynamics);
    slot.propsSmashed = v.propsSmashed;
    slot.forwardSpeedMs = v.forwardSpeedMs;
    slot.isDrifting = v.isDrifting;
    for (let w = 0; w < 4; w++) {
      slot.wheelSpin[w] = v.wheels[w].spinAngle;
      slot.wheelSteer[w] = v.wheels[w].steerAngle;
      slot.wheelBrakeHeat[w] = v.wheels[w].brakeHeat;
    }
    slot.detachedFrontBumper = v.detachedParts.frontBumper;
    slot.detachedRearBumper = v.detachedParts.rearBumper;
    slot.detachedSpoiler = v.detachedParts.spoiler;
    slot.detachedHood = v.detachedParts.hood;

    const carState = target.car.saveState();
    slot.sinkTimer = carState.sinkTimer;
    slot.sinkAtX = carState.sinkAt.x;
    slot.sinkAtY = carState.sinkAt.y;
    slot.sinkAtZ = carState.sinkAt.z;

    target.missions.snapshotInto(slot.mission);

    // Delta-record only disturbed dynamic props (homeTransform deltas).
    const props = target.city.props;
    let pCount = 0;
    for (let i = 0; i < props.length && pCount < MAX_DELTA_PROPS; i++) {
      const p = props[i];
      if (!propWasDisturbed(p)) continue;
      if (pCount === slot.propIndices.length) growProps(slot);
      slot.propIndices[pCount] = i;
      const p3 = pCount * 3;
      const p4 = pCount * 4;
      slot.propPos[p3] = p.position.x;
      slot.propPos[p3 + 1] = p.position.y;
      slot.propPos[p3 + 2] = p.position.z;
      slot.propRot[p4] = p.rotation.x;
      slot.propRot[p4 + 1] = p.rotation.y;
      slot.propRot[p4 + 2] = p.rotation.z;
      slot.propRot[p4 + 3] = p.rotation.w;
      slot.propVel[p3] = p.velocity.x;
      slot.propVel[p3 + 1] = p.velocity.y;
      slot.propVel[p3 + 2] = p.velocity.z;
      slot.propAngVel[p3] = p.angularVelocity.x;
      slot.propAngVel[p3 + 1] = p.angularVelocity.y;
      slot.propAngVel[p3 + 2] = p.angularVelocity.z;
      slot.propFlags[pCount] = (p.hitOnce ? 1 : 0) | (p.jointBroken ? 2 : 0);
      pCount++;
    }
    slot.propDeltaCount = pCount;

    // Record nearby active AI vehicles/agents within local bubble.
    const agents = target.ecs.query(KinematicBodyComponent, ActiveComponent);
    const px = v.position.x;
    const pz = v.position.z;
    const maxD2 = AGENT_CAPTURE_RADIUS_M * AGENT_CAPTURE_RADIUS_M;
    let aCount = 0;
    for (let i = 0; i < agents.length && aCount < MAX_NEARBY_AGENTS; i++) {
      const id = agents[i];
      if (!target.ecs.requireComponent(id, ActiveComponent).active) continue;
      const body = target.ecs.requireComponent(id, KinematicBodyComponent).body;
      const dx = body.position.x - px;
      const dz = body.position.z - pz;
      if (dx * dx + dz * dz > maxD2) continue;
      slot.agentIds[aCount] = id;
      const a3 = aCount * 3;
      slot.agentPos[a3] = body.position.x;
      slot.agentPos[a3 + 1] = body.position.y;
      slot.agentPos[a3 + 2] = body.position.z;
      slot.agentVel[a3] = body.velocity.x;
      slot.agentVel[a3 + 1] = body.velocity.y;
      slot.agentVel[a3 + 2] = body.velocity.z;
      slot.agentHeading[aCount] = body.headingRad;
      slot.agentStun[aCount] = body.stunTimer;
      aCount++;
    }
    slot.agentCount = aCount;
  }

  /** Enters Rewind playback mode from the newest snapshot. Returns false if history < 2 frames. */
  public beginRewind(target: RewindTarget): boolean {
    if (this.active) return true;
    if (this.ticksSinceCapture > 0) {
      this.captureIntoNextSlot(target);
      this.ticksSinceCapture = 0;
    }
    if (this.count < 2) return false;
    this.active = true;
    this.cursorFloat = this.count - 1;
    return true;
  }

  /** Steps backward through the ring buffer, interpolating transforms smoothly in-place. */
  public stepRewind(target: RewindTarget, dt: number, speedMultiplier = 2.5): boolean {
    if (!this.active || this.count < 2) return false;
    this.cursorFloat = Math.max(0, this.cursorFloat - dt * this.captureHz * speedMultiplier);
    const idxA = Math.floor(this.cursorFloat);
    const idxB = Math.min(this.count - 1, idxA + 1);
    const t = this.cursorFloat - idxA;
    this.applyInterpolatedFrame(target, idxA, idxB, t, false);
    return this.cursorFloat > 0;
  }

  /** Writes the chosen snapshot straight into the live solver and truncates discarded future frames. */
  public resumeFromRewind(target: RewindTarget): void {
    if (!this.active) return;
    const idxA = Math.floor(this.cursorFloat);
    const idxB = Math.min(this.count - 1, idxA + 1);
    const t = this.cursorFloat - idxA;
    this.applyInterpolatedFrame(target, idxA, idxB, t, true);

    // Truncate any future slots after the chosen resume cursor so re-rewinding stays consistent.
    const keepCount = Math.max(1, Math.round(this.cursorFloat) + 1);
    if (keepCount < this.count) {
      const start = this.count === 0 ? 0 : (this.head - this.count + this.capacity) % this.capacity;
      this.head = (start + keepCount) % this.capacity;
      this.count = keepCount;
    }
    this.memory.forgetAfter(target.elapsedTime);
    this.capturesSinceMemory = 0;
    this.ticksSinceCapture = 0;
    this.active = false;
  }

  private ensurePropMaskCapacity(propCount: number): void {
    if (propCount > this.propTouchMask.length) {
      this.propTouchMask = new Uint8Array(propCount);
    }
    if (propCount > this.propSlotLookupA.length) {
      this.propSlotLookupA = new Int16Array(propCount).fill(-1);
      this.propSlotLookupB = new Int16Array(propCount).fill(-1);
    }
  }

  private applyInterpolatedFrame(
    target: RewindTarget,
    idxA: number,
    idxB: number,
    t: number,
    isResumeCommit: boolean,
  ): void {
    const slotA = this.getSlot(idxA);
    const slotB = this.getSlot(idxB);
    const discrete = t < 0.5 ? slotA : slotB;
    const v = target.vehicle;

    // 1. Load exact discrete solver metadata + interpolate continuous pose/velocity/suspension.
    v.loadDynamics(discrete.dynamics);
    v.position.x = lerp(slotA.dynamics.position[0], slotB.dynamics.position[0], t);
    v.position.y = lerp(slotA.dynamics.position[1], slotB.dynamics.position[1], t);
    v.position.z = lerp(slotA.dynamics.position[2], slotB.dynamics.position[2], t);
    vec3.copy(v.prevPosition, v.position);

    quat.set(this.scratchRotA, slotA.dynamics.rotation[0], slotA.dynamics.rotation[1], slotA.dynamics.rotation[2], slotA.dynamics.rotation[3]);
    quat.set(this.scratchRotB, slotB.dynamics.rotation[0], slotB.dynamics.rotation[1], slotB.dynamics.rotation[2], slotB.dynamics.rotation[3]);
    quat.slerp(this.scratchOutRot, this.scratchRotA, this.scratchRotB, t);
    quat.copy(v.rotation, this.scratchOutRot);
    quat.copy(v.prevRotation, this.scratchOutRot);

    v.velocity.x = lerp(slotA.dynamics.velocity[0], slotB.dynamics.velocity[0], t);
    v.velocity.y = lerp(slotA.dynamics.velocity[1], slotB.dynamics.velocity[1], t);
    v.velocity.z = lerp(slotA.dynamics.velocity[2], slotB.dynamics.velocity[2], t);
    v.angularVelocity.x = lerp(slotA.dynamics.angularVelocity[0], slotB.dynamics.angularVelocity[0], t);
    v.angularVelocity.y = lerp(slotA.dynamics.angularVelocity[1], slotB.dynamics.angularVelocity[1], t);
    v.angularVelocity.z = lerp(slotA.dynamics.angularVelocity[2], slotB.dynamics.angularVelocity[2], t);
    v.forwardSpeedMs = lerp(slotA.forwardSpeedMs, slotB.forwardSpeedMs, t);
    v.steerInputSmoothed = lerp(slotA.dynamics.steer, slotB.dynamics.steer, t);
    v.isDrifting = discrete.isDrifting;
    v.propsSmashed = discrete.propsSmashed;

    v.detachedParts.frontBumper = discrete.detachedFrontBumper;
    v.detachedParts.rearBumper = discrete.detachedRearBumper;
    v.detachedParts.spoiler = discrete.detachedSpoiler;
    v.detachedParts.hood = discrete.detachedHood;

    for (let w = 0; w < 4; w++) {
      v.wheels[w].suspensionCompression = lerp(slotA.dynamics.suspension[w], slotB.dynamics.suspension[w], t);
      v.wheels[w].spinAngle = lerp(slotA.wheelSpin[w], slotB.wheelSpin[w], t);
      v.wheels[w].steerAngle = lerp(slotA.wheelSteer[w], slotB.wheelSteer[w], t);
      v.wheels[w].brakeHeat = lerp(slotA.wheelBrakeHeat[w], slotB.wheelBrakeHeat[w], t);
      const springLen = v.config.suspensionRestLength * (1 - v.wheels[w].suspensionCompression);
      v.wheels[w].visualYOffset = v.wheels[w].localOffset.y - springLen;
    }

    // Sync player ECS TransformComponent so renderer renders the rewound pose cleanly.
    const playerTf = target.ecs.getComponent(target.playerEntity, TransformComponent);
    if (playerTf) {
      vec3.copy(playerTf.position, v.position);
      vec3.copy(playerTf.prevPosition, v.position);
      quat.copy(playerTf.rotation, v.rotation);
      quat.copy(playerTf.prevRotation, v.rotation);
    }

    // Car river sink state
    this.scratchSinkAt.x = discrete.sinkAtX;
    this.scratchSinkAt.y = discrete.sinkAtY;
    this.scratchSinkAt.z = discrete.sinkAtZ;
    target.car.loadState({ sinkTimer: discrete.sinkTimer, sinkAt: this.scratchSinkAt });

    // Mission & world clock
    target.elapsedTime = lerp(slotA.elapsedTime, slotB.elapsedTime, t);
    target.topSpeedKmh = discrete.topSpeedKmh;
    target.missions.restore(discrete.mission);
    target.city.updateDynamicWorld(target.elapsedTime);
    // Before the props, as barriers go back into store, and before the finer poses of the cars nearby.
    this.memory.putBack(target, target.elapsedTime);

    // 2. Restore / interpolate dynamic props via delta indices + home fallback.
    const props = target.city.props;
    this.ensurePropMaskCapacity(props.length);
    const mask = this.propTouchMask;
    mask.fill(0, 0, props.length);

    // Map prop indices present in slotA and slotB without allocations when props <= lookup length.
    const useFastLookup = props.length <= this.propSlotLookupA.length;
    if (useFastLookup) {
      for (let i = 0; i < slotA.propDeltaCount; i++) {
        const pi = slotA.propIndices[i];
        if (pi >= 0 && pi < props.length) {
          this.propSlotLookupA[pi] = i;
          mask[pi] |= 1;
        }
      }
      for (let i = 0; i < slotB.propDeltaCount; i++) {
        const pi = slotB.propIndices[i];
        if (pi >= 0 && pi < props.length) {
          this.propSlotLookupB[pi] = i;
          mask[pi] |= 2;
        }
      }
    } else {
      for (let i = 0; i < slotA.propDeltaCount; i++) {
        const pi = slotA.propIndices[i];
        if (pi >= 0 && pi < props.length) mask[pi] |= 1;
      }
      for (let i = 0; i < slotB.propDeltaCount; i++) {
        const pi = slotB.propIndices[i];
        if (pi >= 0 && pi < props.length) mask[pi] |= 2;
      }
    }

    for (let pi = 0; pi < props.length; pi++) {
      const p = props[pi];
      const m = mask[pi];
      if (m === 0) {
        // Untouched in both A and B -> snap in place to homePosition/homeRotation.
        vec3.copy(p.position, p.homePosition);
        vec3.copy(p.prevPosition, p.homePosition);
        quat.copy(p.rotation, p.homeRotation);
        quat.copy(p.prevRotation, p.homeRotation);
        vec3.set(p.velocity, 0, 0, 0);
        vec3.set(p.angularVelocity, 0, 0, 0);
        p.hitOnce = false;
        p.jointBroken = false;
        continue;
      }

      const ia = useFastLookup ? this.propSlotLookupA[pi] : -1;
      const ib = useFastLookup ? this.propSlotLookupB[pi] : -1;

      if (ia >= 0 && ib >= 0) {
        const a3 = ia * 3;
        const a4 = ia * 4;
        const b3 = ib * 3;
        const b4 = ib * 4;
        p.position.x = lerp(slotA.propPos[a3], slotB.propPos[b3], t);
        p.position.y = lerp(slotA.propPos[a3 + 1], slotB.propPos[b3 + 1], t);
        p.position.z = lerp(slotA.propPos[a3 + 2], slotB.propPos[b3 + 2], t);
        quat.set(this.scratchRotA, slotA.propRot[a4], slotA.propRot[a4 + 1], slotA.propRot[a4 + 2], slotA.propRot[a4 + 3]);
        quat.set(this.scratchRotB, slotB.propRot[b4], slotB.propRot[b4 + 1], slotB.propRot[b4 + 2], slotB.propRot[b4 + 3]);
        quat.slerp(p.rotation, this.scratchRotA, this.scratchRotB, t);
        p.velocity.x = lerp(slotA.propVel[a3], slotB.propVel[b3], t);
        p.velocity.y = lerp(slotA.propVel[a3 + 1], slotB.propVel[b3 + 1], t);
        p.velocity.z = lerp(slotA.propVel[a3 + 2], slotB.propVel[b3 + 2], t);
        p.angularVelocity.x = lerp(slotA.propAngVel[a3], slotB.propAngVel[b3], t);
        p.angularVelocity.y = lerp(slotA.propAngVel[a3 + 1], slotB.propAngVel[b3 + 1], t);
        p.angularVelocity.z = lerp(slotA.propAngVel[a3 + 2], slotB.propAngVel[b3 + 2], t);
        const flags = t < 0.5 ? slotA.propFlags[ia] : slotB.propFlags[ib];
        p.hitOnce = (flags & 1) !== 0;
        p.jointBroken = (flags & 2) !== 0;
      } else if (ia >= 0) {
        const a3 = ia * 3;
        const a4 = ia * 4;
        p.position.x = lerp(slotA.propPos[a3], p.homePosition.x, t);
        p.position.y = lerp(slotA.propPos[a3 + 1], p.homePosition.y, t);
        p.position.z = lerp(slotA.propPos[a3 + 2], p.homePosition.z, t);
        quat.set(this.scratchRotA, slotA.propRot[a4], slotA.propRot[a4 + 1], slotA.propRot[a4 + 2], slotA.propRot[a4 + 3]);
        quat.slerp(p.rotation, this.scratchRotA, p.homeRotation, t);
        p.velocity.x = lerp(slotA.propVel[a3], 0, t);
        p.velocity.y = lerp(slotA.propVel[a3 + 1], 0, t);
        p.velocity.z = lerp(slotA.propVel[a3 + 2], 0, t);
        p.angularVelocity.x = lerp(slotA.propAngVel[a3], 0, t);
        p.angularVelocity.y = lerp(slotA.propAngVel[a3 + 1], 0, t);
        p.angularVelocity.z = lerp(slotA.propAngVel[a3 + 2], 0, t);
        const flags = t < 0.5 ? slotA.propFlags[ia] : 0;
        p.hitOnce = (flags & 1) !== 0;
        p.jointBroken = (flags & 2) !== 0;
      } else if (ib >= 0) {
        const b3 = ib * 3;
        const b4 = ib * 4;
        p.position.x = lerp(p.homePosition.x, slotB.propPos[b3], t);
        p.position.y = lerp(p.homePosition.y, slotB.propPos[b3 + 1], t);
        p.position.z = lerp(p.homePosition.z, slotB.propPos[b3 + 2], t);
        quat.set(this.scratchRotB, slotB.propRot[b4], slotB.propRot[b4 + 1], slotB.propRot[b4 + 2], slotB.propRot[b4 + 3]);
        quat.slerp(p.rotation, p.homeRotation, this.scratchRotB, t);
        p.velocity.x = lerp(0, slotB.propVel[b3], t);
        p.velocity.y = lerp(0, slotB.propVel[b3 + 1], t);
        p.velocity.z = lerp(0, slotB.propVel[b3 + 2], t);
        p.angularVelocity.x = lerp(0, slotB.propAngVel[b3], t);
        p.angularVelocity.y = lerp(0, slotB.propAngVel[b3 + 1], t);
        p.angularVelocity.z = lerp(0, slotB.propAngVel[b3 + 2], t);
        const flags = t < 0.5 ? 0 : slotB.propFlags[ib];
        p.hitOnce = (flags & 1) !== 0;
        p.jointBroken = (flags & 2) !== 0;
      }

      vec3.copy(p.prevPosition, p.position);
      quat.copy(p.prevRotation, p.rotation);
    }

    if (useFastLookup) {
      for (let i = 0; i < slotA.propDeltaCount; i++) this.propSlotLookupA[slotA.propIndices[i]] = -1;
      for (let i = 0; i < slotB.propDeltaCount; i++) this.propSlotLookupB[slotB.propIndices[i]] = -1;
    }

    if (isResumeCommit) {
      target.city.propGrid.rebuild();
    }

    // 3. Interpolate nearby captured AI agents cleanly.
    this.agentIndexMap.clear();
    for (let i = 0; i < slotB.agentCount; i++) {
      this.agentIndexMap.set(slotB.agentIds[i], i);
    }
    for (let i = 0; i < slotA.agentCount; i++) {
      const id = slotA.agentIds[i];
      const kin = target.ecs.getComponent(id, KinematicBodyComponent);
      if (!kin) continue;
      const ib = this.agentIndexMap.get(id);
      const a3 = i * 3;
      if (ib !== undefined) {
        const b3 = ib * 3;
        vec3.set(this.scratchPosA, slotA.agentPos[a3], slotA.agentPos[a3 + 1], slotA.agentPos[a3 + 2]);
        vec3.set(this.scratchPosB, slotB.agentPos[b3], slotB.agentPos[b3 + 1], slotB.agentPos[b3 + 2]);
        const s = vec3.distance(this.scratchPosA, this.scratchPosB) > PUT_ELSEWHERE_M ? 0 : t;
        vec3.lerp(kin.body.position, this.scratchPosA, this.scratchPosB, s);
        kin.body.velocity.x = lerp(slotA.agentVel[a3], slotB.agentVel[b3], t);
        kin.body.velocity.y = lerp(slotA.agentVel[a3 + 1], slotB.agentVel[b3 + 1], t);
        kin.body.velocity.z = lerp(slotA.agentVel[a3 + 2], slotB.agentVel[b3 + 2], t);
        kin.body.headingRad = slotA.agentHeading[i] + wrapAngleDelta(slotA.agentHeading[i], slotB.agentHeading[ib]) * t;
        kin.body.stunTimer = lerp(slotA.agentStun[i], slotB.agentStun[ib], t);
      } else {
        vec3.set(kin.body.position, slotA.agentPos[a3], slotA.agentPos[a3 + 1], slotA.agentPos[a3 + 2]);
        vec3.set(kin.body.velocity, slotA.agentVel[a3], slotA.agentVel[a3 + 1], slotA.agentVel[a3 + 2]);
        kin.body.headingRad = slotA.agentHeading[i];
        kin.body.stunTimer = slotA.agentStun[i];
      }
      standCarOnBody(kin);
    }
  }
}

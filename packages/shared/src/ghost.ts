import { CarConfigDTO, CarNetStateDTO, SIM_HZ } from './netsim';
import { isFiniteNumber } from './protocol';

/*
 * Time trials, leaderboards and ghosts (roadmap 3.7). A time trial records
 * every fixed step's inputs plus the car's full state once a second
 * (`RunRecordingDTO`). The server checks a run by driving it again: from
 * each keyframe it steps the recorded inputs and must arrive within
 * `KEYFRAME_TOLERANCE` of the next one, so every second of the run is
 * physics the car could have done, while tiny float differences between
 * the browser's engine and the server's never pile up. The time is the
 * server's own mission clock on that drive, and the poses it passes
 * through become the ghost (`GhostTrackDTO`) others race against.
 */

/** Steps between keyframes (one second). */
export const KEYFRAME_STEPS = SIM_HZ;
/** How far (see `carStateError`) a re-driven second may end from its recorded keyframe. */
export const KEYFRAME_TOLERANCE = 0.25;
/** Steps between ghost poses (10 a second). */
export const GHOST_SAMPLE_STEPS = 6;
/** The longest run accepted: ten minutes. */
export const MAX_RUN_STEPS = 10 * 60 * SIM_HZ;
/** Rows a leaderboard shows. */
export const LEADERBOARD_SIZE = 10;

export type RunDifficulty = 'easy' | 'normal' | 'hard';

/** What the levels were called while there were two of them: saved runs and records still say so. */
const OLD_DIFFICULTY: Readonly<Record<string, RunDifficulty>> = { amateur: 'easy', professional: 'hard' };

/** The difficulty a saved run or record names, by its name of today; null when it is none. */
export function runDifficulty(value: unknown): RunDifficulty | null {
  if (value === 'easy' || value === 'normal' || value === 'hard') return value;
  return typeof value === 'string' && Object.hasOwn(OLD_DIFFICULTY, value) ? OLD_DIFFICULTY[value] : null;
}

/**
 * How cars drive, as a number: raise it with every change that makes an old
 * recording drive differently, so its driver is told why it can't be posted.
 * 2: dents pull the steering.
 * 3: traffic light posts stand elsewhere on one-way streets.
 * 4: every crossing has one plan for its lights: posts moved or gone, none between crossings close together.
 * 5: a second light stands across most crossings, with a post of its own.
 * 6: the space under the last piece of a low raised road out of town is walled off.
 */
export const DRIVE_RULES = 6;

/** One time-trial run as the client drove it. */
export interface RunRecordingDTO {
  v: 1;
  /** The `DRIVE_RULES` it was driven by; 1 for recordings that do not say. */
  rules: number;
  levelId: string;
  missionId: string;
  difficulty: RunDifficulty;
  vehicleId: string;
  /** Weather grip, 0.5..1. */
  grip: number;
  /** World time (drawbridge, train) of the first step, seconds. */
  worldTime: number;
  /**
   * Inputs from the mission start, run-length encoded: groups of
   * [steps, throttle, brake, steer, bits], the three axes in 1/1000 and
   * bits = handbrake | manual << 1 | (gear + 1) << 2.
   */
  inputs: number[];
  /** The car's state after every `KEYFRAME_STEPS`-th step. */
  keyframes: CarNetStateDTO[];
  /** The time the client's own mission clock gave, ms. */
  timeMs: number;
}

/** Where a car was every `GHOST_SAMPLE_STEPS` steps of a run, on the mission clock. */
export interface GhostTrackDTO {
  /** Mission time of the first sample, seconds; then one every `GHOST_SAMPLE_STEPS / SIM_HZ`. */
  t0: number;
  /** Rows of [x, y, z] cm, [qx, qy, qz, qw] 1/10000, [vx, vy, vz] cm/s. */
  p: number[];
}

export const GHOST_STRIDE = 10;

export interface GhostSampleDTO {
  t: number;
  position: [number, number, number];
  rotation: [number, number, number, number];
  velocity: [number, number, number];
}

/** One row of a mission's leaderboard: a driver's best checked time. */
export interface LeaderboardEntryDTO {
  id: string;
  levelId: string;
  missionId: string;
  name: string;
  vehicleId: string;
  difficulty: RunDifficulty;
  timeMs: number;
  /** The `ghosts` record of this run. */
  ghostId: string;
  createdAt: number;
  updatedAt?: number;
}

/** A checked run's ghost, by `LeaderboardEntryDTO.ghostId`. */
export interface GhostRecordDTO {
  id: string;
  name: string;
  vehicleId: string;
  timeMs: number;
  track: GhostTrackDTO;
  createdAt: number;
  updatedAt?: number;
}

/** What the server says to a submitted run. */
export type RunVerdictDTO =
  | { ok: true; timeMs: number; rank: number; personalBest: boolean; entry: LeaderboardEntryDTO }
  | { ok: false; reason: string };

/** One step of a recording's controls, decoded. */
export interface RunStepInputs {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  manual: boolean;
  gear: number;
}

const q3 = (v: number): number => Math.round(v * 1000);

/** Appends one step to run-length encoded inputs. */
export function pushRunInputs(out: number[], s: RunStepInputs): void {
  const t = q3(s.throttle);
  const b = q3(s.brake);
  const st = q3(s.steer);
  const bits = (s.handbrake ? 1 : 0) | (s.manual ? 2 : 0) | ((Math.max(-1, Math.min(5, Math.round(s.gear))) + 1) << 2);
  const n = out.length;
  if (n >= 5 && out[n - 4] === t && out[n - 3] === b && out[n - 2] === st && out[n - 1] === bits) {
    out[n - 5]++;
    return;
  }
  out.push(1, t, b, st, bits);
}

/** Every step of run-length encoded inputs, in order. */
export function* runInputSteps(inputs: readonly number[]): Generator<RunStepInputs> {
  for (let k = 0; k + 4 < inputs.length; k += 5) {
    const bits = inputs[k + 4];
    const s: RunStepInputs = {
      throttle: inputs[k + 1] / 1000,
      brake: inputs[k + 2] / 1000,
      steer: inputs[k + 3] / 1000,
      handbrake: (bits & 1) === 1,
      manual: (bits & 2) === 2,
      gear: (bits >> 2) - 1,
    };
    for (let i = 0; i < inputs[k]; i++) yield s;
  }
}

export function runStepCount(inputs: readonly number[]): number {
  let n = 0;
  for (let k = 0; k + 4 < inputs.length; k += 5) n += inputs[k];
  return n;
}

export function pushGhostSample(track: GhostTrackDTO, s: Omit<GhostSampleDTO, 't'>): void {
  const [x, y, z] = s.position;
  const [qx, qy, qz, qw] = s.rotation;
  const [vx, vy, vz] = s.velocity;
  track.p.push(
    Math.round(x * 100),
    Math.round(y * 100),
    Math.round(z * 100),
    Math.round(qx * 10000),
    Math.round(qy * 10000),
    Math.round(qz * 10000),
    Math.round(qw * 10000),
    Math.round(vx * 100),
    Math.round(vy * 100),
    Math.round(vz * 100),
  );
}

export function ghostSamples(track: GhostTrackDTO): GhostSampleDTO[] {
  const out: GhostSampleDTO[] = [];
  const dt = GHOST_SAMPLE_STEPS / SIM_HZ;
  const p = track.p;
  for (let k = 0, i = 0; k + GHOST_STRIDE <= p.length; k += GHOST_STRIDE, i++) {
    const q = [p[k + 3], p[k + 4], p[k + 5], p[k + 6]];
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    out.push({
      t: track.t0 + i * dt,
      position: [p[k] / 100, p[k + 1] / 100, p[k + 2] / 100],
      rotation: [q[0] / n, q[1] / n, q[2] / n, q[3] / n],
      velocity: [p[k + 7] / 100, p[k + 8] / 100, p[k + 9] / 100],
    });
  }
  return out;
}

/** A name for the board: printable, trimmed, 1..24 characters; null when nothing is left. */
export function cleanDriverName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
  return s.length > 0 ? s : null;
}

function isNumArray(v: unknown, n?: number): v is number[] {
  return Array.isArray(v) && (n === undefined || v.length === n) && v.every(isFiniteNumber);
}

function parseCarState(raw: unknown): CarNetStateDTO | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (
    !isNumArray(s.position, 3) ||
    !isNumArray(s.rotation, 4) ||
    !isNumArray(s.velocity, 3) ||
    !isNumArray(s.angularVelocity, 3) ||
    !isNumArray(s.suspension, 4) ||
    !isNumArray(s.deformLevels, 4) ||
    !isNumArray(s.sinkAt, 3)
  ) {
    return null;
  }
  for (const k of ['steer', 'health', 'disabledTimer', 'manualGear', 'stoppedSec', 'sinkTimer'] as const) {
    if (!isFiniteNumber(s[k])) return null;
  }
  return {
    position: s.position as CarNetStateDTO['position'],
    rotation: s.rotation as CarNetStateDTO['rotation'],
    velocity: s.velocity as CarNetStateDTO['velocity'],
    angularVelocity: s.angularVelocity as CarNetStateDTO['angularVelocity'],
    steer: s.steer as number,
    suspension: s.suspension as CarNetStateDTO['suspension'],
    health: s.health as number,
    disabledTimer: s.disabledTimer as number,
    deformLevels: s.deformLevels as CarNetStateDTO['deformLevels'],
    transmissionMode: s.transmissionMode === 'manual' ? 'manual' : 'auto',
    manualGear: s.manualGear as number,
    reverseArmed: s.reverseArmed === true,
    stoppedSec: s.stoppedSec as number,
    sinkTimer: s.sinkTimer as number,
    sinkAt: s.sinkAt as CarNetStateDTO['sinkAt'],
  };
}

/** A recording from the wire with every field checked; null when it is not one. */
export function parseRunRecording(raw: unknown): RunRecordingDTO | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return null;
  const rules = r.rules ?? 1;
  if (!Number.isInteger(rules) || (rules as number) < 1) return null;
  const ids = [r.levelId, r.missionId, r.vehicleId];
  if (!ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 64)) return null;
  const difficulty = runDifficulty(r.difficulty);
  if (!difficulty) return null;
  if (!isFiniteNumber(r.grip) || r.grip < 0.5 || r.grip > 1) return null;
  if (!isFiniteNumber(r.worldTime) || r.worldTime < 0 || !isFiniteNumber(r.timeMs)) return null;
  if (!isNumArray(r.inputs) || r.inputs.length % 5 !== 0) return null;
  for (let k = 0; k < r.inputs.length; k += 5) {
    const [n, t, b, s, bits] = (r.inputs as number[]).slice(k, k + 5);
    const ok =
      Number.isInteger(n) && n >= 1 &&
      Number.isInteger(t) && t >= 0 && t <= 1000 &&
      Number.isInteger(b) && b >= 0 && b <= 1000 &&
      Number.isInteger(s) && s >= -1000 && s <= 1000 &&
      Number.isInteger(bits) && bits >= 0 && bits < 32;
    if (!ok) return null;
  }
  const steps = runStepCount(r.inputs);
  if (steps < 1 || steps > MAX_RUN_STEPS) return null;
  if (!Array.isArray(r.keyframes) || r.keyframes.length !== Math.floor(steps / KEYFRAME_STEPS)) return null;
  const keyframes: CarNetStateDTO[] = [];
  for (const k of r.keyframes as unknown[]) {
    const s = parseCarState(k);
    if (!s) return null;
    keyframes.push(s);
  }
  return {
    v: 1,
    rules: rules as number,
    levelId: r.levelId as string,
    missionId: r.missionId as string,
    difficulty,
    vehicleId: r.vehicleId as string,
    grip: r.grip,
    worldTime: r.worldTime,
    inputs: r.inputs,
    keyframes,
    timeMs: r.timeMs,
  };
}

/** The settings a recording's car drives with, as the server's car takes them; `damageScale` is its difficulty's. */
export function runCarConfig(r: RunRecordingDTO, circuit: boolean, damageScale: number): CarConfigDTO {
  return {
    levelId: r.levelId,
    vehicleId: r.vehicleId,
    grip: r.grip,
    damageScale,
    circuit,
  };
}

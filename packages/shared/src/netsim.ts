import { isFiniteNumber } from './protocol';

/*
 * Server-authoritative cars (`RealtimeHubOptions.authority = 'server'`):
 * clients send their inputs, the server runs every car's physics and sends
 * the results back. Each client predicts its own car from its inputs at once
 * and, when a server state disagrees with what it predicted, snaps to it and
 * replays the inputs the server has not used yet.
 */

/** Who runs the cars' physics: each client its own (relayed states), or the server. */
export type NetAuthority = 'client' | 'server';

/** Fixed steps per second, on the server and on every client. */
export const SIM_HZ = 60;
export const SIM_DT = 1 / SIM_HZ;
/** Server states per second. */
export const SIM_STATE_HZ = 20;
/** The newest inputs each batch repeats, so a few lost batches lose no input. */
export const INPUT_REDUNDANCY = 8;
/** Grid slots a teleport or hold may use (see `raceGridPose`). */
export const MAX_GRID_SLOTS = 8;

export interface PoseDTO {
  x: number;
  y: number;
  z: number;
  yawRad: number;
}

/** One fixed step of a player's controls. */
export interface InputFrameDTO {
  seq: number;
  /** Throttle, brake, steer (> 0 left), handbrake (0 or 1), each rounded to 1/1000. */
  i: [number, number, number, number];
  /** Manual gear (-1 R, 0 N, 1..5) and whether the box is manual (1) or automatic (0). */
  g: number;
  m: 0 | 1;
  /** 1 while the car is held on a race grid (pose in `InputBatchDTO.hold`). */
  h: 0 | 1;
}

/** The car a client drives and the settings that change its physics. */
export interface CarConfigDTO {
  levelId: string;
  vehicleId: string;
  /** Weather grip, 0.5..1. */
  grip: number;
  /** Difficulty's damage scale. */
  damageScale: number;
  /** A circuit race's barriers are up. */
  circuit: boolean;
}

export interface InputBatchDTO {
  /** New for each client sim: a level change or reload starts the sequence again. */
  epoch: string;
  cfg: CarConfigDTO;
  /** The newest frames, oldest first. */
  frames: InputFrameDTO[];
  /** Teleports (reset, mission start) the server has not acknowledged, each applied before the step `seq`. */
  teleports: Array<{ seq: number; pose: PoseDTO }>;
  /** Where the car is held while frames say `h: 1`. */
  hold: PoseDTO | null;
  /** Non-solid ghosting state: 0 = solid, 1 = menu/paused, 2 = speedzone/fast-travel/swap. */
  ghost?: 0 | 1 | 2;
  /** 1 when the driver's headlights are lit. */
  hl?: 0 | 1;
}

/** A car's full state after a step: physics (see `RaycastVehicle.saveDynamics`) and river sinking. */
export interface CarNetStateDTO {
  position: [number, number, number];
  rotation: [number, number, number, number];
  velocity: [number, number, number];
  angularVelocity: [number, number, number];
  steer: number;
  suspension: [number, number, number, number];
  health: number;
  disabledTimer: number;
  deformLevels: [number, number, number, number];
  transmissionMode: 'auto' | 'manual';
  manualGear: number;
  reverseArmed: boolean;
  stoppedSec: number;
  sinkTimer: number;
  sinkAt: [number, number, number];
}

export interface SimCarDTO {
  peerId: string;
  /** The last input step the server has run for this car; -1 before the first. */
  ack: number;
  /** Server world time (seconds) of that step, for the client to set its clock (drawbridge, train) by. */
  at: number;
  /** The last teleport the server applied (its step); the client stops resending it. -1 before the first. */
  tp: number;
  s: CarNetStateDTO;
  kmh: number;
  drift: boolean;
  /** Non-solid ghosting state: 0 = solid, 1 = menu/paused, 2 = speedzone/transition. */
  ghost?: 0 | 1 | 2;
  /** True when the player's headlights are lit. */
  hl?: boolean;
  /** The car the player drives, so others draw and hear it. */
  vehicleId?: string;
}

function isTuple(v: unknown, n: number): v is number[] {
  return Array.isArray(v) && v.length === n && v.every(isFiniteNumber);
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function parsePose(raw: unknown): PoseDTO | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (!isFiniteNumber(p.x) || !isFiniteNumber(p.y) || !isFiniteNumber(p.z) || !isFiniteNumber(p.yawRad)) return null;
  return { x: p.x, y: p.y, z: p.z, yawRad: p.yawRad };
}

/** A batch from the wire with every field checked and clamped; null when it is not one. */
export function parseInputBatch(raw: unknown): InputBatchDTO | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  const cfg = b.cfg as Record<string, unknown> | undefined;
  if (typeof b.epoch !== 'string' || b.epoch.length === 0 || b.epoch.length > 40) return null;
  if (!cfg || typeof cfg.levelId !== 'string' || typeof cfg.vehicleId !== 'string') return null;
  if (!Array.isArray(b.frames) || b.frames.length > INPUT_REDUNDANCY * 2) return null;
  const frames: InputFrameDTO[] = [];
  for (const f of b.frames as unknown[]) {
    const o = f as Record<string, unknown> | null;
    if (!o || !isFiniteNumber(o.seq) || !isTuple(o.i, 4) || !isFiniteNumber(o.g)) return null;
    const i = o.i as number[];
    frames.push({
      seq: Math.floor(o.seq),
      i: [clamp(i[0], 0, 1), clamp(i[1], 0, 1), clamp(i[2], -1, 1), i[3] ? 1 : 0],
      g: clamp(Math.round(o.g), -1, 5),
      m: o.m ? 1 : 0,
      h: o.h ? 1 : 0,
    });
  }
  const teleports: InputBatchDTO['teleports'] = [];
  if (Array.isArray(b.teleports)) {
    for (const t of (b.teleports as unknown[]).slice(0, 4)) {
      const o = t as Record<string, unknown> | null;
      const pose = parsePose(o?.pose);
      if (o && isFiniteNumber(o.seq) && pose) teleports.push({ seq: Math.floor(o.seq), pose });
    }
  }
  return {
    epoch: b.epoch,
    cfg: {
      levelId: cfg.levelId.slice(0, 64),
      vehicleId: cfg.vehicleId.slice(0, 64),
      grip: isFiniteNumber(cfg.grip) ? clamp(cfg.grip, 0.5, 1) : 1,
      damageScale: isFiniteNumber(cfg.damageScale) ? clamp(cfg.damageScale, 0.65, 1.35) : 1,
      circuit: cfg.circuit === true,
    },
    frames,
    teleports,
    hold: parsePose(b.hold),
    ghost: b.ghost === 1 ? 1 : b.ghost === 2 ? 2 : 0,
    hl: b.hl ? 1 : 0,
  };
}

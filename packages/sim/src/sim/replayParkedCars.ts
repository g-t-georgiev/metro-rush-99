import type { AgentPhysicsBody } from '../engine/physics';
import { lerp } from '../engine/math';

/** One that moves is noted this often. */
const NOTE_EVERY_SEC = 0.1;
/** Less than this is standing still, m and rad. */
const STILL_M = 0.02;
const STILL_RAD = 0.005;
/** Further than this between two notes, it was put somewhere else, m. */
const PUT_ELSEWHERE_M = 12;

/** Where one of the cars from the curb was at one moment of a replay; `here` is false from the moment it is gone. */
export interface ReplayParkedKey {
  timeSec: number;
  here: boolean;
  x: number;
  y: number;
  z: number;
  headingRad: number;
  /** Somebody is at the wheel. */
  driving: boolean;
}

export type ReplayParkedPose = Pick<ReplayParkedKey, 'x' | 'y' | 'z' | 'headingRad' | 'driving'>;

/** Adds where a car from the curb is to its list; one that just stands there costs one note. */
export function noteParkedCar(keys: ReplayParkedKey[], timeSec: number, body: Readonly<AgentPhysicsBody>, here: boolean, driving: boolean): void {
  const last = keys[keys.length - 1];
  if (!here) {
    if (last?.here) keys.push({ ...last, timeSec, here: false });
    return;
  }
  const { x, y, z } = body.position;
  const { headingRad } = body;
  if (last?.here) {
    if (Math.hypot(x - last.x, z - last.z) < STILL_M && Math.abs(headingRad - last.headingRad) < STILL_RAD && driving === last.driving) return;
    if (timeSec - last.timeSec < NOTE_EVERY_SEC) return;
    // It stood there until just now.
    if (timeSec - last.timeSec > NOTE_EVERY_SEC * 2) keys.push({ ...last, timeSec: timeSec - NOTE_EVERY_SEC });
  }
  keys.push({ timeSec, here, x, y, z, headingRad, driving });
}

/** Where a car was at that moment, in `out`; false when it was not there. */
export function parkedCarAt(keys: readonly ReplayParkedKey[], timeSec: number, out: ReplayParkedPose): boolean {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].timeSec <= timeSec) lo = mid + 1;
    else hi = mid;
  }
  const a = keys[lo - 1];
  if (!a?.here) return false;
  const next = keys[lo];
  const b = next?.here && Math.hypot(next.x - a.x, next.z - a.z) < PUT_ELSEWHERE_M ? next : a;
  out.driving = a.driving;
  const t = b === a ? 0 : (timeSec - a.timeSec) / (b.timeSec - a.timeSec);
  out.x = lerp(a.x, b.x, t);
  out.y = lerp(a.y, b.y, t);
  out.z = lerp(a.z, b.z, t);
  const turn = b.headingRad - a.headingRad;
  out.headingRad = a.headingRad + Math.atan2(Math.sin(turn), Math.cos(turn)) * t;
  return true;
}

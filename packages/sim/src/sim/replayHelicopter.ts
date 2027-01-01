import type { HelicopterComponent } from '../ecs/components';
import { lerp } from '../engine/math';

/** Noted this often; it flies smoothly, so what lies between is a straight line. */
const NOTE_EVERY_SEC = 0.1;

/** Where the police helicopter was at one moment of a replay; `here` is false from the moment it is gone. */
export interface ReplayHelicopterKey {
  timeSec: number;
  here: boolean;
  /** Its searchlight is on somebody or looks for them. */
  lit: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  headingRad: number;
  aimX: number;
  aimY: number;
  aimZ: number;
}

/** Adds where it is now to a recording; a chase without one costs nothing. */
export function noteHelicopter(keys: ReplayHelicopterKey[], timeSec: number, h: Readonly<HelicopterComponent>): void {
  const last = keys[keys.length - 1];
  const here = h.phase !== 'away';
  if (here === (last?.here ?? false) && (!here || timeSec - last.timeSec < NOTE_EVERY_SEC)) return;
  const { x, y, z, vx, vz, headingRad, aimX, aimY, aimZ } = h;
  keys.push({ timeSec, here, lit: h.phase === 'over' || h.phase === 'searching', x, y, z, vx, vz, headingRad, aimX, aimY, aimZ });
}

/** Puts `h` where it was at that moment, or away. */
export function showHelicopterAt(keys: readonly ReplayHelicopterKey[], timeSec: number, h: HelicopterComponent): void {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].timeSec <= timeSec) lo = mid + 1;
    else hi = mid;
  }
  const a = keys[lo - 1];
  if (!a?.here) {
    h.phase = 'away';
    return;
  }
  const b = keys[lo]?.here ? keys[lo] : a;
  const t = b === a ? 0 : (timeSec - a.timeSec) / (b.timeSec - a.timeSec);
  h.phase = a.lit ? 'over' : 'coming';
  for (const key of ['x', 'y', 'z', 'vx', 'vz', 'aimX', 'aimY', 'aimZ'] as const) h[key] = lerp(a[key], b[key], t);
  const turn = b.headingRad - a.headingRad;
  h.headingRad = a.headingRad + Math.atan2(Math.sin(turn), Math.cos(turn)) * t;
}

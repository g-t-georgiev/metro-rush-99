import type { TrafficObstacle } from './trafficRules';

/** A driver who has to get past the cars ahead, going from (x, z) along the unit direction (ux, uz). */
export interface PassingDriver {
  x: number;
  y: number;
  z: number;
  ux: number;
  uz: number;
  speedMs: number;
  halfWidth: number;
  halfLength: number;
  /** How far to the right of that line it is passing now, m; it keeps to that side while it can. */
  offsetM: number;
}

export interface PassingRules {
  /** It minds cars it would reach within this long, s, and at least this far ahead, m. */
  lookSec: number;
  lookMinM: number;
  /** Room it wants on either side, m. */
  roomM: number;
  /** How far to the side it goes, m. */
  maxSideM: number;
  /** One nearer than this ahead is in the way even at our own pace, m. */
  keepM?: number;
}

export interface PassingPlan {
  /** Steer for this far to the right of the line, `atM` ahead. */
  offsetM: number;
  atM: number;
  /** With no way past: the car to stay behind, how far its tail is from our nose and how fast it goes our way. */
  behind: { gapM: number; speedMs: number } | null;
}

/** Cars further apart in height than this are on different roads. */
const LEVEL_M = 2.5;
/** A driver about to set off minds what is ahead as if going this fast, m/s. */
const SETS_OFF_MS = 3;
/** One that is not caught up with faster than this is no obstacle, m/s. */
const CLOSING_MS = 1;
/** Changing sides counts as this much further to go, m. */
const CHANGE_COST_M = 1.5;

/**
 * The way past the cars ahead: the free gap that takes the least moving over,
 * where `open` says there is road, or none, and then whom to brake for. Null
 * with nothing in the way.
 */
export function planPass(me: Readonly<PassingDriver>, others: readonly Readonly<TrafficObstacle>[], rules: Readonly<PassingRules>, open: (offsetM: number, atM: number) => boolean): PassingPlan | null {
  const { x, z, ux, uz } = me;
  const blocked: { lo: number; hi: number; gapM: number; speedMs: number }[] = [];
  let atM = Infinity;
  for (const o of others) {
    if (Math.abs((o.y ?? me.y) - me.y) > LEVEL_M) continue;
    const dx = o.x - x;
    const dz = o.z - z;
    const along = dx * ux + dz * uz;
    if (along <= 0.5) continue;
    const speed = o.speedMs ?? 0;
    const fx = -Math.sin(o.headingRad);
    const fz = -Math.cos(o.headingRad);
    const ahead = fx * ux + fz * uz;
    const across = fz * ux - fx * uz;
    const length = o.halfLength ?? 2.2;
    const width = o.halfWidth ?? 1;
    const gapM = along - me.halfLength - Math.abs(ahead) * length - Math.abs(across) * width;
    const caughtUpMs = Math.max(me.speedMs, SETS_OFF_MS) - speed * ahead;
    const closing = Math.max(caughtUpMs, CLOSING_MS);
    if (gapM > Math.max(rules.lookMinM, closing * rules.lookSec) || (caughtUpMs < CLOSING_MS && !(gapM < (rules.keepM ?? -Infinity)))) continue;
    // Where it will be by the time we are there.
    const side = dz * ux - dx * uz + across * speed * Math.min(rules.lookSec, Math.max(0, gapM) / closing);
    const half = Math.abs(across) * length + Math.abs(ahead) * width + me.halfWidth + rules.roomM;
    if (side - half > rules.maxSideM || side + half < -rules.maxSideM) continue;
    blocked.push({ lo: side - half, hi: side + half, gapM, speedMs: speed * ahead });
    atM = Math.min(atM, along);
  }
  const inWay = (offset: number) => blocked.filter((b) => offset > b.lo && offset < b.hi);
  if (inWay(0).length === 0) return null;
  const cost = (offset: number): number => Math.abs(offset) + (offset * me.offsetM < 0 ? CHANGE_COST_M : 0);
  const sides = blocked
    .flatMap((b) => [b.lo, b.hi])
    .filter((offset) => Math.abs(offset) <= rules.maxSideM && inWay(offset).length === 0)
    .sort((a, b) => cost(a) - cost(b));
  for (const offsetM of sides) if (open(offsetM, atM)) return { offsetM, atM, behind: null };
  const { gapM, speedMs } = inWay(0).reduce((a, b) => (b.gapM < a.gapM ? b : a));
  return { offsetM: 0, atM, behind: { gapM, speedMs } };
}

import type { Slipstream } from '@metro/content';
import { clamp } from '../engine/math';

/*
 * The pull behind a car ahead, by one rule for everybody who races: it builds
 * up while a car sits in the pocket and lasts a moment after it pulls out, so
 * there is something to get past with.
 */

/** A car as this rule sees it. */
export interface SlipCar {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  headingRad: number;
  halfLength: number;
  halfWidth: number;
}

/** Cars further apart in height than this are on different roads, m. */
const LEVEL_M = 2;
/** Both have to go much the same way (cosine). */
const SAME_WAY = 0.9;

/** How much of its pull there is this far behind a car's tail, 0..1. */
export const pullAt = (gapM: number, { fullM, reachM }: Readonly<Slipstream['pocket']>): number => clamp((reachM - gapM) / (reachM - fullM), 0, 1);

/** How deep `me` sits in the pocket behind `lead`, 0..1. */
export function pocketBehind(me: Readonly<SlipCar>, lead: Readonly<SlipCar>, pocket: Readonly<Slipstream['pocket']>): number {
  const dx = lead.x - me.x;
  const dz = lead.z - me.z;
  const far = pocket.reachM + me.halfLength + lead.halfLength;
  if (dx * dx + dz * dz > far * far || Math.abs(lead.y - me.y) > LEVEL_M) return 0;
  const fx = -Math.sin(lead.headingRad);
  const fz = -Math.cos(lead.headingRad);
  const speed = lead.vx * fx + lead.vz * fz;
  if (speed <= pocket.fromMs || me.vx * fx + me.vz * fz <= pocket.fromMs || Math.cos(me.headingRad - lead.headingRad) < SAME_WAY) return 0;
  const gapM = dx * fx + dz * fz - me.halfLength - lead.halfLength;
  // Level with its tail or past it there is only wind.
  if (gapM < -0.5) return 0;
  const aside = Math.abs(dx * fz - dz * fx) - lead.halfWidth;
  return clamp(1 - aside / pocket.sideM, 0, 1) * pullAt(gapM, pocket) * clamp((speed - pocket.fromMs) / (pocket.fullMs - pocket.fromMs), 0, 1);
}

/** The pull a car has a step later, sitting this deep in a pocket. */
export function stepTow(tow: number, depth: number, dt: number, { fillSec, fadeSec }: Readonly<Pick<Slipstream, 'fillSec' | 'fadeSec'>>): number {
  return tow < depth ? Math.min(depth, tow + dt / fillSec) : Math.max(depth, tow - dt / fadeSec);
}

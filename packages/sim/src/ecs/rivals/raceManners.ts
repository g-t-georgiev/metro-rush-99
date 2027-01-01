import { flatLength } from '../../engine/math';
import { RACER_TUNING } from '../../game/content/racerTuning';
import type { BoxedCar } from './standoff';

const { race: RACE } = RACER_TUNING;
const CAR_LENGTH_M = 5;

/** A place on the race line, m along it, and how fast the car there goes. */
export interface OnLine {
  readonly s: number;
  readonly speedMs: number;
}

/**
 * How fast a rival may go into the loop where the course turns back at a gate
 * (from `startM` to `endM` along the line): one after another, as they would
 * all turn on the same spot. `ahead` are the others on the line.
 */
export function turnQueueLimit(me: OnLine, startM: number, endM: number, ahead: readonly OnLine[]): number {
  const { fromM, gapM } = RACE.turnQueue;
  if (me.s < startM - fromM || me.s > endM) return Infinity;
  let limit = Infinity;
  for (const o of ahead) {
    if (o.s <= me.s || o.s > endM + CAR_LENGTH_M) continue;
    const room = o.s - me.s - CAR_LENGTH_M - gapM;
    limit = Math.min(limit, room > 0 ? o.speedMs + Math.sqrt(RACE.brakeMs2 * room) : o.speedMs * 0.8);
  }
  return limit;
}

/**
 * How fast a car at (x, z) may go toward `aim` because of one that comes at it
 * or drives across its way: it could still stop where they would meet. Those
 * that go its way are for overtaking, those that stand for going round.
 */
export function oncomingLimit(id: number, me: Readonly<{ x: number; y: number; z: number; speedMs: number; halfLength: number; halfWidth: number }>, aim: Readonly<{ x: number; z: number }>, others: readonly Readonly<BoxedCar>[]): number {
  const { lookSec, roomM, leastMs } = RACE.oncoming;
  const dist = flatLength(aim.x - me.x, aim.z - me.z);
  if (dist < 1) return Infinity;
  const ux = (aim.x - me.x) / dist;
  const uz = (aim.z - me.z) / dist;
  let limit = Infinity;
  for (const o of others) {
    if (o.id === id || Math.abs(o.y - me.y) > 2.5) continue;
    const [dx, dz] = [o.x - me.x, o.z - me.z];
    const along = dx * ux + dz * uz;
    const theirs = o.vx * ux + o.vz * uz;
    const speed = flatLength(o.vx, o.vz);
    if (along <= 0 || theirs > speed * 0.5) continue;
    const across = Math.abs(-Math.sin(o.headingRad) * uz + Math.cos(o.headingRad) * ux);
    const gap = along - me.halfLength - (1 - across) * o.halfLength - across * o.halfWidth;
    const closing = me.speedMs - theirs;
    if (closing <= 1 || gap > closing * lookSec) continue;
    const meetSec = Math.max(0, gap) / closing;
    const side = (o.z + o.vz * meetSec - me.z) * ux - (o.x + o.vx * meetSec - me.x) * uz;
    if (Math.abs(side) > me.halfWidth + (1 - across) * o.halfWidth + across * o.halfLength + roomM) continue;
    // Its share of the way until they meet.
    const share = gap * (me.speedMs / closing);
    limit = Math.min(limit, Math.max(leastMs, Math.sqrt(2 * RACE.brakeMs2 * Math.max(0, share))));
  }
  return limit;
}

import { clamp, flatLength } from '../../engine/math';
import type { AgentPhysicsBody } from '../../engine/physics';
import { RACER_TUNING } from '../../game/content/racerTuning';
import type { DynamicObstacle } from '../../sim/overtakeAvoidance';
import type { KinematicBodyComponent } from '../components';
import { freeBehind } from '../traffic/wayPast';

const { standing: STANDING, standoff: STANDOFF } = RACER_TUNING;

/** A car about, with the box it fills. */
export type BoxedCar = DynamicObstacle & { halfLength: number; halfWidth: number };

/** What a driver remembers of a car it ran into: how long they have been pushing, for how much longer it waits, whom it met and how often. */
export interface StandoffDriver {
  heldUpSec: number;
  waitSec: number;
  metId: number;
  meetings: number;
}

/** Whether `o` is right up against the nose of a car standing or creeping at (x, z), or the other way round: it takes both boxes. */
function isNoseTo(at: Readonly<{ x: number; y: number; z: number; headingRad: number; halfLength: number; halfWidth: number }>, o: Readonly<BoxedCar>): boolean {
  const fx = -Math.sin(at.headingRad);
  const fz = -Math.cos(at.headingRad);
  const [dx, dz] = [o.x - at.x, o.z - at.z];
  const along = dx * fx + dz * fz;
  if (along <= 0.5 || Math.abs(o.y - at.y) > 2) return false;
  const turned = Math.abs(Math.cos(o.headingRad - at.headingRad));
  const length = turned * o.halfLength + (1 - turned) * o.halfWidth;
  const width = turned * o.halfWidth + (1 - turned) * o.halfLength;
  return along - length - at.halfLength < STANDING.noseM && Math.abs(dz * fx - dx * fz) < width + at.halfWidth;
}

const boxOf = (body: Readonly<AgentPhysicsBody>) => ({ ...body.position, headingRad: body.headingRad, halfLength: body.halfLength ?? 2.2, halfWidth: body.halfWidth ?? 1 });

/** Whether a car is right behind, so that there is no room to back off into. */
const isBehind = (at: ReturnType<typeof boxOf>, o: Readonly<BoxedCar>): boolean => isNoseTo({ ...at, headingRad: at.headingRad + Math.PI, halfLength: at.halfLength + STANDOFF.behindM }, o);

/**
 * Two cars that ran into each other do not go on pushing: one backs off, and
 * where they are nose to nose the other waits for it. If they meet again they
 * change parts and leave each other more time, so no try is like the last.
 * Behind a car there is no way past (`canPass`) it waits a few times first, as
 * in any queue, and it never backs into a car behind it. True while this one has to stand.
 */
export function keepStandoff(id: number, kin: KinematicBodyComponent, d: StandoffDriver, others: readonly Readonly<BoxedCar>[], canPass: boolean, dt: number): boolean {
  const { body } = kin;
  if (d.waitSec > 0) {
    const gone = !others.some((o) => o.id === d.metId && flatLength(o.x - body.position.x, o.z - body.position.z) < STANDOFF.goneM);
    d.waitSec = gone ? 0 : Math.max(0, d.waitSec - dt);
    return d.waitSec > 0;
  }
  if (kin.reverseSec > 0) return false;
  const slow = flatLength(body.velocity.x, body.velocity.z) <= STANDING.belowMs;
  const me = slow ? boxOf(body) : null;
  const met = me && others.find((o) => o.id !== id && flatLength(o.vx, o.vz) <= STANDING.belowMs && isNoseTo(me, o));
  d.heldUpSec = met ? d.heldUpSec + dt : 0;
  if (!met) return false;
  // It does not push while it makes up its mind.
  if (d.heldUpSec < STANDING.backAfterSec) return !canPass;
  d.heldUpSec = 0;
  d.meetings = met.id === d.metId ? d.meetings + 1 : 1;
  d.metId = met.id;
  const longer = STANDOFF.longerBy ** clamp(d.meetings - 1, 0, STANDOFF.longest);
  const mutual = isNoseTo(met, { ...me, id, vx: 0, vz: 0, radius: 0 });
  const queues = !mutual && !canPass && d.meetings % (STANDOFF.patience + 1) !== 0;
  const boxedIn = others.some((o) => o.id !== id && o.id !== met.id && isBehind(me, o));
  const waits = queues || boxedIn || (mutual && met.id >= 0 && id < met.id === (d.meetings % 2 === 1));
  if (waits) d.waitSec = STANDING.backSec * longer;
  else kin.reverseSec = STANDING.backSec * longer;
  return waits;
}

/** A driver with its car. */
export interface DrivenCar {
  id: number;
  kin: KinematicBodyComponent;
  driver: StandoffDriver;
}

/**
 * One that is held in front of a car and has another right behind it cannot
 * back off, and the one behind waits for it to go on: neither would ever move
 * again. So the last of the queue backs off first, and stands until those
 * before it had their turn.
 */
export function letOut(held: Readonly<DrivenCar>, racers: readonly Readonly<DrivenCar>[], others: readonly Readonly<BoxedCar>[], asked: Set<number> = new Set([held.id])): void {
  const at = boxOf(held.kin.body);
  for (const behind of racers) {
    const { id, kin, driver } = behind;
    if (asked.has(id) || kin.reverseSec > 0 || driver.waitSec > 0) continue;
    const { x, z } = kin.body.velocity;
    if (flatLength(x, z) > STANDING.belowMs || freeBehind(at, STANDOFF.behindM, [boxOf(kin.body)])) continue;
    asked.add(id);
    if (!freeBehind(boxOf(kin.body), STANDOFF.behindM, others.filter((o) => o.id !== id))) {
      letOut(behind, racers, others, asked);
      continue;
    }
    kin.reverseSec = STANDING.backSec;
    driver.metId = held.id;
    driver.waitSec = STANDING.backSec * 2;
  }
}

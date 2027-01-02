import { flatLength } from '../engine/math';
import type { TrafficObstacle } from '../game/trafficRules';
import { lateralAt } from './lineFollow';
import type { RibbonProjection, TrackRibbon, TrackRibbonSample } from './racingLine';

/** A driver following a racing line. */
export interface LineDriver {
  readonly y: number;
  readonly speedMs: number;
  readonly halfWidth: number;
  readonly halfLength: number;
  /** How far to the right of the line it is, m; and how far it would like to be. */
  readonly offLineM: number;
  readonly wantedM: number;
  /** To which side of it it is on its way already, m. */
  readonly sideM: number;
  /** In a race, where braking early for everybody would cost it the place. */
  readonly racing?: boolean;
}

/** A car on its way. */
export interface MovingCar extends TrafficObstacle {
  id: number;
  vx: number;
  vz: number;
  /** In a race as well: whoever races it fights it for the place, and brakes for it only where it is already. */
  racing?: boolean;
}

/** Cars further apart in height than this are on different roads. */
const LEVEL_M = 2.5;
/** And further from the line than this, m, not on its road. */
const NEAR_LINE_M = 30;
/** So that it is past a car and not just touching the room it leaves it, m. */
const JUST_PAST_M = 0.05;
/** Following, it leaves this much air ahead and minds cars it would pass closer than this, m. */
const FOLLOW_GAP_M = 1.5;
const FOLLOW_ROOM_M = 0.2;
/** Where a car is as seen from a driver further back on the line. */
interface OnLineCar {
  sample: TrackRibbonSample;
  /** From middle to middle along the line, m. */
  alongM: number;
  /** Half of what it takes up along the line and across it, m. */
  halfAlong: number;
  halfAcross: number;
  /** How far to the right of the line it is, m. */
  sideM: number;
}

/** Where `o` is on the next `lookM` of the line, round bends too; null if it is not. Without a `y` it is known to be on this road. */
function onLineAhead(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, y: number | null, lookM: number, o: Readonly<TrafficObstacle>): OnLineCar | null {
  const { samples, closed } = ribbon;
  const from = samples[at.sampleIndex];
  if (flatLength(o.x - from.cx, o.z - from.cz) > lookM + NEAR_LINE_M) return null;
  let s: TrackRibbonSample | null = null;
  let bestSq = NEAR_LINE_M ** 2;
  let bestM = 0;
  let gone = samples[at.sampleIndex].s - at.s;
  for (let i = at.sampleIndex, k = 0; k < samples.length && gone < lookM; k++) {
    const d = (o.x - samples[i].cx) ** 2 + (o.z - samples[i].cz) ** 2;
    if (d < bestSq) [s, bestSq, bestM] = [samples[i], d, gone];
    gone += samples[i].segLenM;
    if (!closed && i === samples.length - 1) break;
    i = (i + 1) % samples.length;
  }
  if (!s) return null;
  // On a ramp a car ahead is higher or lower, and yet on the same road.
  const climbM = (s.y ?? 0) - ((s.y === undefined ? undefined : from.y) ?? s.y ?? 0);
  if (y !== null && Math.abs((o.y ?? y) - y - climbM) > LEVEL_M) return null;
  const [dx, dz] = [o.x - s.cx, o.z - s.cz];
  const ahead = Math.abs(-Math.sin(o.headingRad) * s.tx - Math.cos(o.headingRad) * s.tz);
  const across = Math.sqrt(Math.max(0, 1 - ahead * ahead));
  const [length, width] = [o.halfLength ?? 2.2, o.halfWidth ?? 1];
  return {
    sample: s,
    alongM: bestM + dx * s.tx + dz * s.tz,
    halfAlong: ahead * length + across * width,
    halfAcross: across * length + ahead * width,
    sideM: dx * s.nx + dz * s.nz - lateralAt(s, 0, true),
  };
}

/**
 * How fast to go at most so as not to run into a car that goes the same way ahead on the line, as one that slows down for
 * a bend, or one that drives across it; braking at `brakeMs2`. It minds those between here and where it is on its way to as
 * well, in time to react (`reactSec`): who gives up a pass steers back in behind them. Infinity with none in the way.
 */
export function behindOnLine(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, me: LineDriver, selfId: number, going: readonly Readonly<MovingCar>[], brakeMs2: number, reactSec = 0): number {
  const lookM = me.halfLength * 2 + (me.speedMs * me.speedMs) / (2 * brakeMs2) + me.speedMs * reactSec;
  let limit = Infinity;
  for (const o of going) {
    if (o.id === selfId) continue;
    const car = onLineAhead(ribbon, at, me.y, lookM, o);
    if (!car) continue;
    const theirs = o.vx * car.sample.tx + o.vz * car.sample.tz;
    const gapM = car.alongM - car.halfAlong - me.halfLength;
    if (car.alongM <= 0) continue;
    const speed = flatLength(o.vx, o.vz);
    const crosses = Math.abs(theirs) < speed / 2;
    if (theirs < 0 && !crosses) continue;
    // One that crosses may stop anywhere between here and where it is by then.
    const over = crosses ? ((o.vx * car.sample.nx + o.vz * car.sample.nz) * Math.max(0, gapM)) / Math.max(me.speedMs, speed) : 0;
    const [lo, hi] = [car.sideM + Math.min(0, over), car.sideM + Math.max(0, over)];
    const apart = car.halfAcross + me.halfWidth + FOLLOW_ROOM_M;
    // Racing, it bets on those that cross to be gone by the time it is over there.
    const whereItIs = o.racing || (crosses && me.racing);
    const toM = whereItIs ? me.offLineM : me.sideM;
    if (Math.max(me.offLineM, toM) < lo - apart || Math.min(me.offLineM, toM) > hi + apart) continue;
    const lateM = whereItIs ? 0 : Math.max(0, me.speedMs - Math.max(0, theirs)) * reactSec;
    limit = Math.min(limit, Math.max(0, theirs) + Math.sqrt(2 * brakeMs2 * Math.max(0, gapM - lateM - FOLLOW_GAP_M)));
  }
  return limit;
}

/**
 * How far off the line to keep for the cars that come the other way: over to the right, as they do. Null where none is in
 * the way, and never further than the road goes.
 */
export function keepRight(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, me: LineDriver, selfId: number, going: readonly Readonly<MovingCar>[], rules: Readonly<{ lookSec: number; roomM: number }>): number | null {
  let over: number | null = null;
  for (const o of going) {
    if (o.id === selfId) continue;
    const lookM = (me.speedMs + flatLength(o.vx, o.vz)) * rules.lookSec;
    const car = onLineAhead(ribbon, at, me.y, lookM, o);
    if (!car || car.alongM < -car.halfAlong - me.halfLength) continue;
    const { sample: s } = car;
    if (o.vx * s.tx + o.vz * s.tz > -flatLength(o.vx, o.vz) / 2) continue;
    const apart = car.halfAcross + me.halfWidth + rules.roomM;
    // Well to its right already, it needs no room.
    if (car.sideM - Math.max(me.offLineM, me.wantedM) > apart) continue;
    const right = s.rightBoundM - me.halfWidth - lateralAt(s, 0, true);
    over = Math.max(over ?? -Infinity, Math.min(car.sideM + apart, right));
  }
  return over !== null && over > me.wantedM ? over : null;
}

/** The places right beside the cars ahead on the line, m to the right of it: with so much room, and no more, a car fits past them there. They are all on this road. */
export function placesBesideCars(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, lookM: number, cars: readonly Readonly<TrafficObstacle>[], halfWidth: number, roomM: number): number[] {
  return cars.flatMap((o) => {
    const car = onLineAhead(ribbon, at, null, lookM, o);
    if (!car) return [];
    const apart = car.halfAcross + halfWidth + roomM + JUST_PAST_M;
    return [car.sideM - apart, car.sideM + apart];
  });
}

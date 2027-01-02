import type { Passing } from '@metro/content';
import { clamp, flatLength } from '../engine/math';
import type { TrafficObstacle } from '../game/trafficRules';
import { lateralAt } from './lineFollow';
import { DEFAULT_MARGIN_M, type RibbonProjection, type TrackRibbon, type TrackRibbonSample } from './racingLine';

/** A driver following a racing line. */
export interface LineDriver {
  readonly y: number;
  readonly speedMs: number;
  readonly halfWidth: number;
  readonly halfLength: number;
  /** How far to the right of the line it is, m; and how far it would like to be. */
  readonly offLineM: number;
  readonly wantedM: number;
  /** How fast it is moving to the right of it now, m/s. */
  readonly sidewaysMs?: number;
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

export interface LinePass {
  offLineM: number;
  limitMs: number;
  /** There is no way past in the room the line has: it stops behind them, or goes round further out. */
  full?: boolean;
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
/** Changing sides counts as this much further to go, m. */
const CHANGE_COST_M = 1.5;
/** Beside a car already, it minds only this much less of the room it likes to have. */
const BESIDE_SHARE = 0.7;
/** Where the road is too narrow for all of that room, this share of it has to do. */
const TIGHT_SHARE = 0.4;
/** It stops this far behind a car it cannot pass, m, so that there is room to swing out, and creeps up to it no slower than this, m/s. */
const STOP_GAP_M = 5;
const CREEP_MS = 2;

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

/**
 * How to get past the cars that stand on the line ahead, seen along the line and so round bends too: how far off the
 * line to go, over in time, or behind them where the road is full. Null with none in the way.
 */
export function passStanding(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, me: LineDriver, standing: readonly Readonly<TrafficObstacle>[], rules: Readonly<Passing>): LinePass | null {
  if (standing.length === 0) return null;
  const lookM = Math.max(rules.lookMinM, me.speedMs * rules.lookSec) + me.halfLength;
  const blocked: { sideM: number; halfM: number; gapM: number }[] = [];
  let roomLo = -Infinity;
  let roomHi = Infinity;
  let beside = false;
  let touching = false;
  for (const o of standing) {
    const car = onLineAhead(ribbon, at, me.y, lookM + (o.halfLength ?? 2.2), o);
    if (!car) continue;
    const { sample: s, alongM: along, halfAlong, sideM: side } = car;
    // Itself.
    if (Math.abs(along) < 0.5 && Math.abs(side - me.offLineM) < 0.5) continue;
    // One beside it counts until it is past.
    if (along < -halfAlong - me.halfLength || along - halfAlong > lookM) continue;
    const line = lateralAt(s, 0, true);
    const half = car.halfAcross + me.halfWidth + rules.roomM;
    const [lo, hi] = [-(s.leftBoundM - DEFAULT_MARGIN_M) - line, s.rightBoundM - DEFAULT_MARGIN_M - line];
    if (side - half > hi || side + half < lo) continue;
    const gapM = along - halfAlong - me.halfLength;
    if (gapM <= 0) {
      // Beside it already: on past it, on the side it is on.
      if (me.offLineM > side) roomLo = Math.max(roomLo, side + half - rules.roomM * BESIDE_SHARE);
      else roomHi = Math.min(roomHi, side - half + rules.roomM * BESIDE_SHARE);
      beside = true;
      touching ||= Math.abs(me.offLineM - side) < car.halfAcross + me.halfWidth;
      continue;
    }
    roomLo = Math.max(roomLo, lo);
    roomHi = Math.min(roomHi, hi);
    blocked.push({ sideM: side, halfM: half, gapM });
  }
  if (blocked.length === 0 && !beside) return null;
  const inWay = (offset: number, lessM = 0) => blocked.filter((b) => Math.abs(offset - b.sideM) < b.halfM - lessM - 1e-6);
  const wanted = roomLo < roomHi ? clamp(me.wantedM, roomLo, roomHi) : me.offLineM;
  // A car that is sweeping across the road ends up further over than it is now.
  const soonM = me.offLineM + (me.sidewaysMs ?? 0) * (rules.lagSec ?? 0);
  const gapM = Math.max(0, Math.min(...[...inWay(me.offLineM), ...inWay(soonM)].map((b) => b.gapM)));
  // Only so fast that it is over in time.
  const goOver = (offLineM: number): LinePass => {
    const over = Math.max(Math.abs(offLineM - me.offLineM), Math.abs(offLineM - soonM));
    const overSec = rules.sideMs ? over / rules.sideMs + (rules.lagSec ?? 0) * Math.min(1, over) : 0;
    return { offLineM, limitMs: touching ? CREEP_MS : overSec > 0 && Number.isFinite(gapM) ? Math.max(CREEP_MS, gapM / overSec) : Infinity };
  };
  if (inWay(wanted).length === 0) return goOver(wanted);
  // The side of the nearest car it is on its way to already is the one it stays with.
  const nearest = blocked.reduce((a, b) => (b.gapM < a.gapM ? b : a)).sideM;
  const cost = (offset: number) => Math.abs(offset - me.offLineM) + ((offset - nearest) * (me.sideM - nearest) < 0 ? CHANGE_COST_M : 0);
  const waysWith = (lessM: number) =>
    blocked
      .flatMap((b) => [b.sideM - b.halfM + lessM, b.sideM + b.halfM - lessM])
      .filter((offset) => offset >= roomLo && offset <= roomHi && inWay(offset, lessM).length === 0)
      .sort((a, b) => cost(a) - cost(b));
  const roomy = waysWith(0);
  const ways = roomy.length > 0 ? roomy : waysWith(rules.roomM * (1 - TIGHT_SHARE));
  if (ways.length === 0) return { offLineM: clamp(me.offLineM, roomLo, Math.max(roomLo, roomHi)), limitMs: Math.max(CREEP_MS, Math.sqrt(2 * rules.brakeMs2 * Math.max(0, gapM - STOP_GAP_M))), full: true };
  return goOver(ways[0]);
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

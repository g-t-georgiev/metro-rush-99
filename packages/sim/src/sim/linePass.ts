import type { Passing } from '@metro/content';
import { clamp } from '../engine/math';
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
  /** To which side of it it is on its way already, m. */
  readonly sideM: number;
}

/** A car on its way. */
export interface MovingCar extends TrafficObstacle {
  id: number;
  vx: number;
  vz: number;
}

export interface LinePass {
  offLineM: number;
  limitMs: number;
}

/** Cars further apart in height than this are on different roads. */
const LEVEL_M = 2.5;
/** And further from the line than this, m, not on its road. */
const NEAR_LINE_M = 30;
/** Following, it leaves this much air ahead and minds cars it would pass closer than this, m. */
const FOLLOW_GAP_M = 1.5;
const FOLLOW_ROOM_M = 0.2;
/** Changing sides counts as this much further to go, m. */
const CHANGE_COST_M = 1.5;
/** Beside a car already, it minds only this much less of the room it likes to have. */
const BESIDE_SHARE = 0.7;
/** It stops this far behind a car it cannot pass, m, and creeps up to it no slower than this, m/s. */
const STOP_GAP_M = 2;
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

/** Where `o` is on the next `lookM` of the line, round bends too; null if it is not. */
function onLineAhead(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, y: number, lookM: number, o: Readonly<TrafficObstacle>): OnLineCar | null {
  if (Math.abs((o.y ?? y) - y) > LEVEL_M) return null;
  const { samples, closed } = ribbon;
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
 * a bend; braking at `brakeMs2`. Infinity with none in the way.
 */
export function behindOnLine(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, me: LineDriver, selfId: number, going: readonly Readonly<MovingCar>[], brakeMs2: number): number {
  const lookM = me.halfLength * 2 + (me.speedMs * me.speedMs) / (2 * brakeMs2);
  let limit = Infinity;
  for (const o of going) {
    if (o.id === selfId) continue;
    const car = onLineAhead(ribbon, at, me.y, lookM, o);
    if (!car) continue;
    const theirs = o.vx * car.sample.tx + o.vz * car.sample.tz;
    const gapM = car.alongM - car.halfAlong - me.halfLength;
    if (car.alongM <= 0 || theirs < 0 || Math.abs(car.sideM - me.offLineM) > car.halfAcross + me.halfWidth + FOLLOW_ROOM_M) continue;
    limit = Math.min(limit, theirs + Math.sqrt(2 * brakeMs2 * Math.max(0, gapM - FOLLOW_GAP_M)));
  }
  return limit;
}

/**
 * How to get past the cars that stand on the line ahead, seen along the line and so round bends too: how far off the
 * line to go, over in time, or behind them where the road is full. Null with none in the way.
 */
export function passStanding(ribbon: TrackRibbon, at: Readonly<RibbonProjection>, me: LineDriver, standing: readonly Readonly<TrafficObstacle>[], rules: Readonly<Passing>): LinePass | null {
  if (standing.length === 0) return null;
  const lookM = Math.max(rules.lookMinM, me.speedMs * rules.lookSec) + me.halfLength;
  const blocked: { lo: number; hi: number; gapM: number }[] = [];
  let roomLo = -Infinity;
  let roomHi = Infinity;
  let beside = false;
  for (const o of standing) {
    const car = onLineAhead(ribbon, at, me.y, lookM + (o.halfLength ?? 2.2), o);
    if (!car) continue;
    const { sample: s, alongM: along, halfAlong, sideM: side } = car;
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
      continue;
    }
    roomLo = Math.max(roomLo, lo);
    roomHi = Math.min(roomHi, hi);
    blocked.push({ lo: side - half, hi: side + half, gapM });
  }
  if (blocked.length === 0 && !beside) return null;
  const inWay = (offset: number) => blocked.filter((b) => offset > b.lo && offset < b.hi);
  const wanted = roomLo < roomHi ? clamp(me.wantedM, roomLo, roomHi) : me.offLineM;
  if (inWay(wanted).length === 0) return { offLineM: wanted, limitMs: Infinity };
  const cost = (offset: number) => Math.abs(offset - me.offLineM) + (offset * me.sideM < 0 ? CHANGE_COST_M : 0);
  const ways = blocked
    .flatMap((b) => [b.lo, b.hi])
    .filter((offset) => offset >= roomLo && offset <= roomHi && inWay(offset).length === 0)
    .sort((a, b) => cost(a) - cost(b));
  const gapM = Math.max(0, Math.min(...inWay(me.offLineM).map((b) => b.gapM)));
  if (ways.length === 0) return { offLineM: clamp(me.offLineM, roomLo, Math.max(roomLo, roomHi)), limitMs: Math.max(CREEP_MS, Math.sqrt(2 * rules.brakeMs2 * Math.max(0, gapM - STOP_GAP_M))) };
  const over = Math.abs(ways[0] - me.offLineM);
  // Only so fast that it is over in time.
  return { offLineM: ways[0], limitMs: rules.sideMs && Number.isFinite(gapM) ? Math.max(CREEP_MS, (gapM * rules.sideMs) / Math.max(over, 0.01)) : Infinity };
}

import { flatLength } from '../engine/math';

/*
 * A right turn sharper than a square corner. Between two lanes on the right a
 * car has hardly any room for it: it has to begin well before the junction, on
 * the tightest circle it can drive, or it ends up on the wrong side of the road.
 * So the way round is worked out as an arc between the two lanes, clear of the
 * curb inside, and the driver follows it from wherever the car is.
 */

type Point = Readonly<{ x: number; z: number }>;

export interface SharpTurnCar {
  halfWidth: number;
  /** The tightest circle it can drive, m. */
  circleM: number;
}

/** A road of the turn: how far right of its middle the car drives, how far off the edge is, and how far it runs on straight. */
export interface TurnRoad {
  lane: number;
  halfWidth: number;
  runM: number;
}

export interface SharpTurn {
  /** The middle of the arc, its radius, and where it begins and ends. */
  middle: Point;
  radiusM: number;
  begin: Point;
  end: Point;
  /** How far round it goes, rad. */
  angle: number;
  /** Unit directions along the two roads. */
  come: Point;
  go: Point;
  /** The lane it goes on in. */
  laneOut: number;
}

/** Turns between these two are sharp ones: a wider one has room, and a sharper one is turning round. */
const SHARP_FROM_RAD = 1.75;
const SHARP_TO_RAD = 2.6;
/** It would rather drive a wider circle than its tightest, by up to this much. */
const EASY_CIRCLE = 1.25;
/** Kept between its side and the curb inside, m. */
const CURB_ROOM_M = 0.4;
/** Where the curb leaves no room it goes over by such steps: out before the turn, never over the middle, or wide out of it. */
const STEP_M = 0.4;
/** Coming out wide is worth this many times as much as swinging out before. */
const WIDE_COST = 1.5;
/** And no wider than this, m to the left of its lane. */
const WIDE_MOST_M = 8;
/** It steers for a point this share of the radius ahead on the arc. */
const AIM_SHARE = 0.45;

const dot = (a: Point, b: Point): number => a.x * b.x + a.z * b.z;
const rightOf = (u: Point): Point => ({ x: -u.z, z: u.x });

function direction(a: Point, b: Point): Point {
  const len = flatLength(b.x - a.x, b.z - a.z) || 1;
  return { x: (b.x - a.x) / len, z: (b.z - a.z) / len };
}

/** The way round the corner `at` between two roads, or null where it is no sharp right turn or they are too short for it. */
export function planSharpRight(from: Point, at: Point, to: Point, roadIn: Readonly<TurnRoad>, roadOut: Readonly<TurnRoad>, car: Readonly<SharpTurnCar>): SharpTurn | null {
  const [come, go] = [direction(from, at), direction(at, to)];
  const sin = come.x * go.z - come.z * go.x;
  const angle = Math.atan2(sin, dot(come, go));
  if (angle < SHARP_FROM_RAD || angle > SHARP_TO_RAD) return null;
  const [right, outRight] = [rightOf(come), rightOf(go)];
  // The point `a` to the right of the one road's middle and `b` to the right of the other's.
  const across = (a: number, b: number): Point => ({ x: at.x + (a * outRight.z - b * right.z) / sin, z: at.z + (b * right.x - a * outRight.x) / sin });
  const clear = car.halfWidth + CURB_ROOM_M;
  const fits = (inM: number, outM: number, radiusM: number): boolean => {
    const middle = across(inM + radiusM, outM + radiusM);
    for (let k = 1; k < 8; k++) {
      const p = onArc(middle, radiusM, right, (angle * k) / 8);
      const off = { x: p.x - at.x, z: p.z - at.z };
      if (dot(off, right) > roadIn.halfWidth - clear && dot(off, outRight) > roadOut.halfWidth - clear) return false;
    }
    return true;
  };
  let best: { inM: number; outM: number; radiusM: number; cost: number } | null = null;
  for (const radiusM of [car.circleM * EASY_CIRCLE, car.circleM]) {
    for (let inM = roadIn.lane; inM >= Math.min(roadIn.lane, car.halfWidth); inM -= STEP_M) {
      for (let wide = 0; wide <= WIDE_MOST_M; wide += STEP_M) {
        const cost = roadIn.lane - inM + wide * WIDE_COST;
        if (best && cost >= best.cost) break;
        if (fits(inM, roadOut.lane - wide, radiusM)) best = { inM, outM: roadOut.lane - wide, radiusM, cost };
      }
    }
  }
  if (!best) return null;
  const { inM, outM, radiusM } = best;
  const middle = across(inM + radiusM, outM + radiusM);
  const begin = onArc(middle, radiusM, right, 0);
  const end = onArc(middle, radiusM, right, angle);
  if (dot({ x: at.x - begin.x, z: at.z - begin.z }, come) > roadIn.runM || dot({ x: end.x - at.x, z: end.z - at.z }, go) > roadOut.runM) return null;
  return { middle, radiusM, begin, end, angle, come, go, laneOut: roadOut.lane - outM };
}

/** How far before the junction such a turn of `angle` (to the right) begins, m; 0 for one that is not sharp. */
export function sharpTurnLeadM(angle: number, laneM: number, circleM: number): number {
  return angle < SHARP_FROM_RAD || angle > SHARP_TO_RAD ? 0 : (laneM + circleM) * Math.tan(angle / 2);
}

/** The point `turned` round the arc from its beginning; `right` is to the right of the road it comes by. */
function onArc(middle: Point, radiusM: number, right: Point, turned: number): Point {
  const [c, s] = [Math.cos(turned), Math.sin(turned)];
  return { x: middle.x - (right.x * c - right.z * s) * radiusM, z: middle.z - (right.x * s + right.z * c) * radiusM };
}

/** Where to steer on the way round from (x, z), `carrotM` ahead on the straights; null while the turn is still further off than that. */
export function aimSharpRight(turn: Readonly<SharpTurn>, { x, z }: Point, carrotM: number): Point | null {
  const { middle, radiusM, begin, end, angle, come, go } = turn;
  const right = rightOf(come);
  const toBegin = (begin.x - x) * come.x + (begin.z - z) * come.z;
  const past = (x - end.x) * go.x + (z - end.z) * go.z;
  const off = { x: x - middle.x, z: z - middle.z };
  const firstHalf = dot(off, come) + dot(off, go) < 0;
  // Begun a little earlier, to be on the line of the arc by then.
  if (firstHalf && toBegin > carrotM * 2) return null;
  // Well out of it the road's own lane is all it needs.
  if (!firstHalf && past > carrotM) return null;
  const turned = Math.min(angle, Math.max(0, Math.atan2(dot(off, come), -dot(off, right))));
  const aheadM = Math.min(carrotM, radiusM * AIM_SHARE);
  const done = firstHalf ? (toBegin > 0 ? -toBegin : radiusM * turned) : radiusM * (past > 0 ? angle : turned) + Math.max(0, past);
  const to = done + aheadM;
  if (to < 0) return { x: begin.x + come.x * to, z: begin.z + come.z * to };
  if (to < radiusM * angle) return onArc(middle, radiusM, right, to / radiusM);
  // Out of it and over to its lane again.
  const onM = Math.max(to - radiusM * angle, past + carrotM);
  const out = rightOf(go);
  return { x: end.x + go.x * onM + out.x * turn.laneOut, z: end.z + go.z * onM + out.z * turn.laneOut };
}

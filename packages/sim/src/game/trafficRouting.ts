import type { TrafficProfile } from '@metro/content';
import type { CityRoadNode } from './cityBake';
import type { CityRoadEdge } from './roadNetwork';

/*
 * What a way on at a junction costs a driver: big vehicles would rather not
 * take a turn they cut the kerb in, and nobody cares to be led straight back
 * where they came from. Costs only make a way rarer, so no junction is ever a
 * dead end because of them.
 */

type Point = Readonly<{ x: number; z: number }>;

/** Gentler bends than this fit anything that fits the road. */
const BEND_RAD = 0.4;
/** Nobody drives the tightest circle there is: they need this many times its radius. */
const STEER_SLACK = 1.2;
/** Being over the kerb by more than this is no worse. */
const MAX_OVER_M = 5;
/** A link this short is driven as one turn with the next. */
const SHORT_LINK_M = 30;
/** Two turns the same way that add up to this lead back. */
const TURN_BACK_RAD = 2.4;
/** ...each at least this sharp: a gentle bend before a corner is not half a U-turn. */
const TURN_BACK_PART_RAD = 0.5;

/** The turn at `b` from `a` to `c`, radians; right is positive. */
export function signedTurn(a: Point, b: Point, c: Point): number {
  const inX = b.x - a.x;
  const inZ = b.z - a.z;
  const outX = c.x - b.x;
  const outZ = c.z - b.z;
  return Math.atan2(inX * outZ - inZ * outX, inX * outX + inZ * outZ);
}

/**
 * How far over the inside corner of a turn a body cuts, metres (0 when it
 * fits). It drives the tightest circle it can (`radiusM`) between two lanes
 * whose lines run `insideInM` and `insideOutM` from the kerb on the inside.
 */
export function kerbOverlap(turnRad: number, insideInM: number, insideOutM: number, radiusM: number, halfWidth: number): number {
  const turn = Math.abs(turnRad);
  if (turn < BEND_RAD) return 0;
  // The circle's middle is `radiusM` from both lines; the corner is short of it by this much along each.
  const a = radiusM - insideInM;
  const b = radiusM - insideOutM;
  if (a <= 0 || b <= 0) return 0;
  const toCorner = Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(turn)) / Math.max(Math.sin(turn), 0.05);
  return Math.min(MAX_OVER_M, Math.max(0, toCorner - (radiusM - halfWidth)));
}

/** From the lane's line to the kerb on the inside of a turn. */
export function insideRoom(edge: Pick<CityRoadEdge, 'halfWidth'> | undefined, laneOffset: number, right: boolean): number {
  return (edge?.halfWidth ?? 8) + (right ? -laneOffset : laneOffset);
}

/** Whether going `from`, `at`, `to`, `next` turns right round over the short link in the middle. */
export function turnsStraightBack(from: Point, at: Point, to: Point, next: Point): boolean {
  if (Math.hypot(to.x - at.x, to.z - at.z) > SHORT_LINK_M) return false;
  const first = signedTurn(from, at, to);
  const second = signedTurn(at, to, next);
  return first * second > 0 && Math.min(Math.abs(first), Math.abs(second)) > TURN_BACK_PART_RAD && Math.abs(first + second) > TURN_BACK_RAD;
}

/** The car whose way is being picked. */
export interface TurningCar {
  profile: TrafficProfile;
  /** The tightest circle its middle can drive, metres. */
  radiusM: number;
  halfWidth: number;
  /** How far right of the middle it drives on a road. */
  laneOn: (edge: CityRoadEdge | undefined) => number;
}

/** What it costs `car`, that came over `before` (if known) and `from`, to go on from `at` to `to`. `ways` lists where one may go from a junction. */
export function wayCost(
  car: Readonly<TurningCar>,
  nodes: readonly CityRoadNode[],
  edgeOf: (a: number, b: number) => CityRoadEdge | undefined,
  ways: (node: CityRoadNode) => readonly number[],
  before: number,
  from: number,
  at: number,
  to: number,
): number {
  const { routing, turning } = car.profile;
  const [a, b, c] = [nodes[from], nodes[at], nodes[to]];
  if (!a || !b || !c) return 0;
  let cost = 0;
  if (routing.overKerbCost > 0) {
    const turn = signedTurn(a, b, c);
    const edgeIn = edgeOf(from, at);
    const edgeOut = edgeOf(at, to);
    const right = turn > 0;
    const swing = right ? turning.swingM : 0;
    const over = kerbOverlap(turn, insideRoom(edgeIn, car.laneOn(edgeIn), right) + swing, insideRoom(edgeOut, car.laneOn(edgeOut), right) + swing, car.radiusM * STEER_SLACK, car.halfWidth);
    cost += routing.overKerbCost * over;
  }
  if (routing.turnBackCost > 0) {
    const start = nodes[before];
    // Already on the short link, or about to pick one that only leads back.
    const on = ways(c).filter((n) => n !== at && nodes[n]);
    if ((start && turnsStraightBack(start, a, b, c)) || (on.length > 0 && on.every((n) => turnsStraightBack(a, b, c, nodes[n])))) cost += routing.turnBackCost;
  }
  return cost;
}

/** A number 0..1 out of a whole one, evenly spread also for seeds that follow each other. */
function unitOf(seed: number): number {
  let h = Math.imul(seed ^ 0x5bd1e995, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/**
 * The next junction to head for from `neighbors`: any but the one just left
 * (unless it's a dead end), chosen by `seed`, dear ones less often.
 */
export function pickNextNode(neighbors: readonly number[], cameFrom: number, seed: number, costOf?: (to: number) => number): number {
  let choices = 0;
  for (const n of neighbors) if (n !== cameFrom) choices++;
  if (choices === 0) return neighbors[seed % neighbors.length];
  if (costOf && choices > 1) {
    const ways = neighbors.filter((n) => n !== cameFrom);
    const costs = ways.map(costOf);
    if (costs.some((c) => c !== costs[0])) {
      const total = costs.reduce((sum, c) => sum + 1 / (1 + c), 0);
      let left = unitOf(seed) * total;
      for (let i = 0; i < ways.length; i++) {
        left -= 1 / (1 + costs[i]);
        if (left < 0) return ways[i];
      }
      return ways[ways.length - 1];
    }
  }
  let k = seed % choices;
  for (const n of neighbors) {
    if (n === cameFrom) continue;
    if (k-- === 0) return n;
  }
  return neighbors[0];
}

import { clamp, flatLength } from '../engine/math';
import type { CityRoadGraph } from './cityBake';
import { aimSharpRight, planSharpRight } from './sharpTurn';
import { signedTurn } from './trafficRouting';
import { sampleTurnSpline, TURN_LEAD_MOST_M, TURN_LOOK_SHARE } from './trafficRules';

/*
 * The curve a driver takes a turn on. Roads are drawn in short pieces, raised
 * ones above all, so it looks along all the pieces that go straight on: a long
 * vehicle has to begin its turn well before the last of them.
 */

type RoadNode = CityRoadGraph['nodes'][number];

/** A turn is over this far past its junction. */
export const TURN_EXIT_M = 10;
/** Swinging out for a turn, a long vehicle goes this far over the middle of the road at most. */
const SWING_OVER_M = 0.4;
/** On the outside of a turn a long vehicle's tail keeps this far off the edge, m. */
const OUTER_ROOM_M = 0.8;
/** A road is drawn in short pieces: one that bends by less than this goes straight on. */
const STRAIGHT_ON_RAD = 0.25;
/** So much of a road before and after a turn is all that its curve needs, m. */
const TURN_RUN_M = 42;

/** How far the road from `at` through `first` runs on straight, over all its pieces, m. */
export function straightRun(nodes: readonly RoadNode[], at: RoadNode, first: RoadNode): number {
  let [from, node] = [at, first];
  let len = flatLength(node.x - from.x, node.z - from.z);
  while (len < TURN_RUN_M && node.neighbors.length === 2) {
    const next = nodes[node.neighbors[0] === from.id ? node.neighbors[1] : node.neighbors[0]];
    if (!next || next === from || Math.abs(signedTurn(from, node, next)) > STRAIGHT_ON_RAD) break;
    len += flatLength(next.x - node.x, next.z - node.z);
    [from, node] = [node, next];
  }
  return len;
}

/** A point `runM` from `at` toward `to`. */
function pointToward(at: Readonly<{ x: number; z: number }>, to: Readonly<{ x: number; z: number }>, runM: number): { x: number; z: number } {
  const len = flatLength(to.x - at.x, to.z - at.z) || 1;
  return { x: at.x + ((to.x - at.x) / len) * runM, z: at.z + ((to.z - at.z) / len) * runM };
}

/** The car that takes a turn, as far as its curve goes. */
export interface CurveDriver {
  /** The road from one node to the next: how far right of the middle it drives there, and how far off the edge is. */
  roadTo: (from: number, to: number) => { lane: number; halfWidth: number };
  halfRoad: number;
  /** How far ahead on the curve it aims. */
  carrot: number;
  halfWidth: number;
  halfLength: number;
  /** It swings out by this much at most before a right turn, and drives no tighter circle than this; 0 for a car. */
  swingM: number;
  radiusM: number;
  /** Where a car is and the tightest circle it can drive: it takes a sharp right turn on an arc (`sharpTurn.ts`). */
  spot?: { x: number; z: number; circleM: number };
}

/** A long car's tail goes out as it turns: where it drives so that the tail stays off the edge on the outside of the turn. */
function offOuterEdge({ radiusM, halfWidth, halfLength }: Readonly<CurveDriver>, right: boolean, road: Readonly<{ lane: number; halfWidth: number }>): number {
  if (radiusM === 0) return road.lane;
  const tailM = flatLength(radiusM + halfWidth, halfLength) - radiusM - halfWidth;
  const most = Math.max(0, road.halfWidth - halfWidth - tailM - OUTER_ROOM_M);
  return right ? Math.max(road.lane, -most) : Math.min(road.lane, most);
}

/** The curve from `cur` over `at` to `nxt`, however short the pieces are that the two roads are drawn in; `toCorner` is how far before `at` the car is. */
function curveThrough(nodes: readonly RoadNode[], cur: RoadNode, at: RoadNode, nxt: RoadNode, toCorner: number, car: Readonly<CurveDriver>): { x: number; z: number } | null {
  const [inX, inZ, outX, outZ] = [at.x - cur.x, at.z - cur.z, nxt.x - at.x, nxt.z - at.z];
  const right = inX * outZ - inZ * outX > 0;
  // Most of the time a corner is still far off, and only one sharply to the right may begin that early.
  const maybeSharp = right && inX * outX + inZ * outZ < 0;
  if (!maybeSharp && toCorner > TURN_LEAD_MOST_M + car.carrot * TURN_LOOK_SHARE + 0.01) return null;
  const inRun = straightRun(nodes, at, cur);
  if (maybeSharp && car.spot && car.radiusM === 0) {
    const [come, go] = [car.roadTo(cur.id, at.id), car.roadTo(at.id, nxt.id)];
    const sharp = planSharpRight(cur, at, nxt, { ...come, runM: inRun }, { ...go, runM: straightRun(nodes, at, nxt) }, { halfWidth: car.halfWidth, circleM: car.spot.circleM });
    if (sharp) return aimSharpRight(sharp, car.spot, car.carrot);
  }
  const lane = offOuterEdge(car, right, car.roadTo(cur.id, at.id));
  const swing = clamp(lane - car.halfWidth + SWING_OVER_M, 0, car.swingM);
  return sampleTurnSpline(pointToward(at, cur, inRun), at, pointToward(at, nxt, straightRun(nodes, at, nxt)), lane, car.halfRoad, inRun - toCorner, car.carrot, swing, car.radiusM, offOuterEdge(car, right, car.roadTo(at.id, nxt.id)));
}

/** Where to steer on the curve of a turn: the rest of the one just begun, else the one ahead; null on the straight. */
export function turnCurveAim(nodes: readonly RoadNode[], route: Readonly<{ prevNodeId: number; nextNodeId: number }>, cur: RoadNode, tgt: RoadNode, along: number, car: Readonly<CurveDriver>): { x: number; z: number } | null {
  const cameFrom = nodes[route.prevNodeId];
  if (cameFrom && along + car.carrot * 0.55 < TURN_EXIT_M) {
    const rest = curveThrough(nodes, cameFrom, cur, tgt, -along, car);
    if (rest) return rest;
  }
  const next = tgt.neighbors.includes(route.nextNodeId) ? nodes[route.nextNodeId] : undefined;
  return next ? curveThrough(nodes, cur, tgt, next, flatLength(tgt.x - cur.x, tgt.z - cur.z) - along, car) : null;
}

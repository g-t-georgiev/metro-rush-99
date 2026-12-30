import type { TrafficProfile } from '@metro/content';
import { flatLength } from '../engine/math';
import type { CityRoadGraph } from './cityBake';
import { type CityRoadEdge, distanceToEdge } from './roadNetwork';

/*
 * Getting back into the right lane. A car can end up on the wrong side of a
 * two-way road, or facing the wrong way down it: pushed, spun round, or wide
 * out of a turn. Whatever the reason, its driver makes for the right side
 * again. Traffic and cops on patrol share these rules.
 */

/** Nearer than this to either end of a road a car is still turning in or out of it. */
const JUNCTION_ROOM_M = 14;
/** Facing at least this much back down the road (cosine) is facing the wrong way. */
const FACING_BACK = -0.3;

type Point = Readonly<{ x: number; z: number }>;

/** Where a car is on the road from `a` to `b`: metres along it and to the right of its middle, and how much it faces along it (1 to -1). */
export function placeOnRoad(a: Point, b: Point, at: Point, headingRad: number): { along: number; right: number; length: number; facing: number } {
  const length = flatLength(b.x - a.x, b.z - a.z) || 1;
  const ux = (b.x - a.x) / length;
  const uz = (b.z - a.z) / length;
  return {
    along: (at.x - a.x) * ux + (at.z - a.z) * uz,
    right: (at.z - a.z) * ux - (at.x - a.x) * uz,
    length,
    facing: -Math.sin(headingRad) * ux - Math.cos(headingRad) * uz,
  };
}

/** Whether a car that was meant to drive from `from` to `to` now faces the other way, on a road where it may just drive on like that. */
export function shouldTurnAbout(graph: CityRoadGraph, edge: CityRoadEdge | undefined, from: number, to: number, ways: readonly number[], at: Point, headingRad: number): boolean {
  if (!edge || edge.oneWay || !ways.includes(from)) return false;
  const { along, length, facing } = placeOnRoad(graph.nodes[from], graph.nodes[to], at, headingRad);
  return facing < FACING_BACK && along > JUNCTION_ROOM_M && length - along > JUNCTION_ROOM_M && distanceToEdge(graph.nodes, edge, at.x, at.z) < edge.halfWidth;
}

/** How a driver on the wrong side of a two-way road gets back: no faster than `speedMs`, steering for a point `aimM` ahead in its lane; null when it is on its own side. */
export function backToLane(edge: CityRoadEdge | undefined, a: Point, b: Point, at: Point, lane: Readonly<TrafficProfile['lane']>): { speedMs: number; aimM: number } | null {
  if (!edge || edge.oneWay) return null;
  return placeOnRoad(a, b, at, 0).right < 0 ? { speedMs: lane.returnMs, aimM: lane.returnAimM } : null;
}

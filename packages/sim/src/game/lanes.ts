import { clamp } from '../engine/math';
import type { CityRoadGraph } from './cityBake';
import { isPatrolNode, isTrafficNode, patrolWays, trafficWays } from './oneWay';
import { type CityRoadEdge, edgeHeightAt, edgesNear } from './roadNetwork';
import type { LaneSide } from './turnLanes';

/** The right-hand lane of a road that does not say where its lanes are, metres from its centre line. */
export const DEFAULT_LANE_M = 4.2;
/** Cars start on a street at least this long, where there is one. */
export const START_STREET_M = 25;
/** A car joins a road at most this far above or below it. */
const JOIN_LEVEL_M = 1.2;
/** Where to look for a road round a lost car. */
const JOIN_REACH_M = [0, 10, 20];
/** Turning right round to join a road is worth this much extra way. */
const JOIN_TURN_COST_M = 12;
/** A road that leads out of town or nowhere, which its kind of driver would have to come back along, is worth this much extra way. */
const JOIN_NO_WAY_ON_M = 15;
/** A road is joined with at least this much of it left to drive. */
const JOIN_LEFT_M = 6;

/**
 * How far right of a road's centre line this driver keeps: its right-hand
 * lane, or on a wide one-way road the one on `side` (each driver has a side of their own while that is 0).
 */
export function laneFor(edge: CityRoadEdge | undefined, id: number, current: number, side: LaneSide = 0): number {
  if (edge?.laneOffsetM === undefined) return current;
  const left = side === 0 ? id % 2 === 1 : side < 0;
  return edge.oneWay && left ? -edge.laneOffsetM : edge.laneOffsetM;
}

/** A place in the lane from node `from` to node `to`, `along` metres down it, facing the way it goes. */
export function lanePose(nodes: CityRoadGraph['nodes'], from: number, to: number, laneOffset: number, along: number): { x: number; z: number; headingRad: number } {
  const a = nodes[from];
  const b = nodes[to];
  const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const ux = (b.x - a.x) / len;
  const uz = (b.z - a.z) / len;
  return { x: a.x + ux * along - uz * laneOffset, z: a.z + uz * along + ux * laneOffset, headingRad: Math.atan2(-ux, -uz) };
}

/** The road a car that lost its own should take from where it stands: near, on its level, and much the way it faces. `waysFrom` are the roads its kind of driver may take. */
export function laneToJoin(graph: CityRoadGraph, x: number, y: number, z: number, headingRad: number, waysFrom = trafficWays): { from: number; to: number } | null {
  const { nodes, edges } = graph;
  if (!edges) return null;
  const goesOn = waysFrom === patrolWays ? isPatrolNode : isTrafficNode;
  let best: { from: number; to: number } | null = null;
  let bestCost = Infinity;
  const consider = (e: CityRoadEdge) => {
    for (const [from, to] of [[e.a, e.b], [e.b, e.a]]) {
      if (!waysFrom(nodes[from]).includes(to) || waysFrom(nodes[to]).length === 0) continue;
      const a = nodes[from];
      const b = nodes[to];
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const ux = (b.x - a.x) / len;
      const uz = (b.z - a.z) / len;
      const along = clamp((x - a.x) * ux + (z - a.z) * uz, 0, len);
      const [px, pz] = [a.x + ux * along, a.z + uz * along];
      if (len - along < JOIN_LEFT_M || Math.abs(edgeHeightAt(nodes, e, px, pz) - y) > JOIN_LEVEL_M) continue;
      const facing = -Math.sin(headingRad) * ux - Math.cos(headingRad) * uz;
      const cost = Math.hypot(x - px, z - pz) + ((1 - facing) / 2) * JOIN_TURN_COST_M + (goesOn(a) && goesOn(b) ? 0 : JOIN_NO_WAY_ON_M);
      if (cost < bestCost) {
        bestCost = cost;
        best = { from, to };
      }
    }
  };
  for (const reach of JOIN_REACH_M) {
    for (let k = 0; k < (reach === 0 ? 1 : 8); k++) {
      const angle = (k * Math.PI) / 4;
      for (const e of edgesNear(nodes, edges, x + Math.sin(angle) * reach, z + Math.cos(angle) * reach)) consider(e);
    }
    if (best) break;
  }
  return best;
}

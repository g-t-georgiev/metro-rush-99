import type { Vec3 } from '../engine/math';
import type { CityRoadGraph } from './cityBake';
import { type Approach, approachOf } from './junctions';
import { laneToJoin } from './lanes';
import { patrolWays } from './oneWay';
import { signalLight, signalSpeedLimit } from './trafficRules';

/** The junction ahead of a car on the road between two nodes, and how far its middle is by road, m. */
function junctionAhead(graph: CityRoadGraph, from: number, to: number, at: Readonly<Vec3>): { approach: Approach; toJunctionM: number } | null {
  const approach = approachOf(graph, from, to);
  const [start, end] = [graph.nodes[from], graph.nodes[to]];
  if (!approach || !start || !end) return null;
  const [dx, dz] = [end.x - start.x, end.z - start.z];
  // Along this piece of the road, then round its bends: the way into the junction may be another direction.
  return { approach, toJunctionM: ((end.x - at.x) * dx + (end.z - at.z) * dz) / (Math.hypot(dx, dz) || 1) + approach.beyondM };
}

/** The same for a car that follows no route, by the road it is on and the way it faces. */
export function junctionInFront(graph: CityRoadGraph, at: Readonly<Vec3>, wheelsY: number, headingRad: number): { approach: Approach; toJunctionM: number } | null {
  const road = laneToJoin(graph, at.x, wheelsY, at.z, headingRad, patrolWays);
  return road && junctionAhead(graph, road.from, road.to, at);
}

/** The share of its speed that the light ahead leaves a car on the road between two nodes, 1 when it may drive on. */
function shareAtLight(graph: CityRoadGraph, from: number, to: number, at: Readonly<Vec3>, speedMs: number, elapsedTime: number): number {
  const ahead = junctionAhead(graph, from, to, at);
  if (!ahead) return 1;
  const { approach, toJunctionM } = ahead;
  return signalSpeedLimit(signalLight(approach.node, approach.from, elapsedTime), toJunctionM, 1, approach.stopM, speedMs);
}

/**
 * Whether a car still has to wait at the junction its road ends at. Until then it must not turn its mind to the road after
 * it, which has a light of its own: at a sharp corner that one begins before the stop line.
 */
export function waitsAtJunction(graph: CityRoadGraph, from: number, to: number, at: Readonly<Vec3>, speedMs: number, elapsedTime: number): boolean {
  return approachOf(graph, from, to)?.beyondM === 0 && shareAtLight(graph, from, to, at, speedMs, elapsedTime) < 1;
}

/** The highest speed the lights allow a car that follows no route, by the road it is on and the way it faces. */
export function lightSpeedLimit(graph: CityRoadGraph, at: Readonly<Vec3>, wheelsY: number, headingRad: number, speedMs: number, cruise: number, elapsedTime: number): number {
  const road = laneToJoin(graph, at.x, wheelsY, at.z, headingRad, patrolWays);
  return road ? cruise * shareAtLight(graph, road.from, road.to, at, speedMs, elapsedTime) : cruise;
}

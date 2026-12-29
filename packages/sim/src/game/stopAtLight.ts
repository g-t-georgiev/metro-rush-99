import type { Vec3 } from '../engine/math';
import type { CityRoadGraph } from './cityBake';
import { approachOf } from './junctions';
import { laneToJoin } from './lanes';
import { patrolWays } from './oneWay';
import { signalLight, signalSpeedLimit } from './trafficRules';

/** The share of its speed that the light ahead leaves a car on the road between two nodes, 1 when it may drive on. */
function shareAtLight(graph: CityRoadGraph, from: number, to: number, at: Readonly<Vec3>, speedMs: number, elapsedTime: number): number {
  const approach = approachOf(graph, from, to);
  const [start, end] = [graph.nodes[from], graph.nodes[to]];
  if (!approach || !start || !end) return 1;
  const [dx, dz] = [end.x - start.x, end.z - start.z];
  // Along this piece of the road, then round its bends: the way into the junction may be another direction.
  const toJunction = ((end.x - at.x) * dx + (end.z - at.z) * dz) / (Math.hypot(dx, dz) || 1) + approach.beyondM;
  return signalSpeedLimit(signalLight(approach.node, approach.axis, elapsedTime), toJunction, 1, approach.stopM, speedMs);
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

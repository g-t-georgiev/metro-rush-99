import type { CityRoadGraph } from './cityBake';
import { distanceToEdge, edgeHeightAt, edgesNear } from './roadNetwork';

/** A road further than this above or below a car is not the one it is on. */
const SAME_ROAD_M = 1.6;

/** The speed limit where a car's wheels are at (x, y, z), m/s: of the fastest road there, for one is at a junction too. Null off the road. */
export function speedLimitAt(graph: Pick<CityRoadGraph, 'nodes' | 'edges'>, x: number, y: number, z: number): number | null {
  const { nodes, edges } = graph;
  if (!edges) return null;
  let limit: number | null = null;
  for (const e of edgesNear(nodes, edges, x, z)) {
    if (e.speedLimitMs === undefined || e.speedLimitMs <= (limit ?? 0)) continue;
    if (distanceToEdge(nodes, e, x, z) > e.halfWidth || Math.abs(edgeHeightAt(nodes, e, x, z) - y) > SAME_ROAD_M) continue;
    limit = e.speedLimitMs;
  }
  return limit;
}

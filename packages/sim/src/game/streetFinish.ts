import { clamp } from '../engine/math';
import type { CityRoadGraph } from './cityBake';

/** How far off the finish of a street race may be, as in `duel` of the racer tuning. */
export interface FinishRange {
  nearShare: number;
  nearM: readonly [number, number];
  farShare: number;
  farM: readonly [number, number];
}

/** Where a street race from (x, z) ends: a junction on the ground, ahead along (fwdX, fwdZ) if there is one, and in the middle of the range. Null when none is in range. */
export function pickStreetFinish(graph: CityRoadGraph, halfExtent: number, x: number, z: number, fwdX: number, fwdZ: number, range: Readonly<FinishRange>): CityRoadGraph['nodes'][number] | null {
  const minDist = clamp(halfExtent * range.nearShare, ...range.nearM);
  const maxDist = clamp(halfExtent * range.farShare, ...range.farM);
  let best: CityRoadGraph['nodes'][number] | null = null;
  let bestScore = -Infinity;
  for (const n of graph.nodes) {
    if (n.neighbors.length === 0 || (n.y ?? 0) >= 0.3) continue;
    const dx = n.x - x;
    const dz = n.z - z;
    const d = Math.hypot(dx, dz);
    if (d < minDist || d > maxDist) continue;
    const ahead = (dx / d) * fwdX + (dz / d) * fwdZ;
    const score = ahead * 2.0 + (1 - Math.abs(d - (minDist + maxDist) * 0.5) / maxDist);
    if (score > bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return best;
}

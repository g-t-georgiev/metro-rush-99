import type { PoliceTuning } from '@metro/content';
import type { CityRoadGraph } from './cityBake';
import { POLICE_TUNING } from './content/policeTuning';
import { laneFor, lanePose } from './lanes';
import { trafficWays } from './oneWay';
import { edgeHeightAt } from './roadNetwork';

export const BUSTED_MESSAGE = 'Busted!';

/** Shorter pieces of road are mostly junction. */
const MIN_ROAD_M = 40;

export interface BustSpot {
  x: number;
  y: number;
  z: number;
  headingRad: number;
}

/**
 * Where a busted player starts again: in the lane of a street nearby, facing
 * the way it goes, clear of everyone in `cars`. The nearest one that is far
 * enough away; null when there is none in reach.
 */
export function pickBustSpot(
  graph: CityRoadGraph,
  from: Readonly<{ x: number; z: number }>,
  cars: readonly Readonly<{ x: number; z: number }>[],
  usable: (x: number, y: number, z: number) => boolean = () => true,
  tuning: Readonly<PoliceTuning['bust']> = POLICE_TUNING.bust,
): BustSpot | null {
  const { nodes, edges } = graph;
  let best: BustSpot | null = null;
  let bestAway = tuning.maxAwayM;
  for (const e of edges ?? []) {
    if (e.freeway) continue;
    const A = nodes[e.a];
    const B = nodes[e.b];
    const len = Math.hypot(B.x - A.x, B.z - A.z);
    if (len < MIN_ROAD_M) continue;
    const away = Math.hypot((A.x + B.x) / 2 - from.x, (A.z + B.z) / 2 - from.z);
    if (away < tuning.minAwayM || away >= bestAway) continue;
    const [a, b] = trafficWays(A).includes(e.b) ? [e.a, e.b] : [e.b, e.a];
    if (!trafficWays(nodes[a]).includes(b)) continue;
    const pose = lanePose(nodes, a, b, laneFor(e, 0, 0), len / 2);
    if (cars.some((c) => Math.hypot(c.x - pose.x, c.z - pose.z) < tuning.clearM)) continue;
    const y = edgeHeightAt(nodes, e, pose.x, pose.z);
    if (!usable(pose.x, y, pose.z)) continue;
    best = { ...pose, y };
    bestAway = away;
  }
  return best;
}

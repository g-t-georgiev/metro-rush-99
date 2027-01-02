import type { DrivingRules } from '@metro/content';
import type { CityRoadNode } from './cityBake';
import type { Approach } from './junctions';
import type { CityRoadEdge } from './roadNetwork';
import { isSignalized, type SignalLight, signalLight } from './trafficRules';

/*
 * What a driver's rules (`content/catalog/driving/`) make of the road ahead.
 * Ask here, and never by what kind of driver it is.
 */

type Rules<K extends keyof DrivingRules> = Readonly<Pick<DrivingRules, K>>;

/** Each meter against a one-way road counts as this many for one who never drives there: only with no other way at all. */
const NEVER_COST = 1000;
const GIVES_WAY = { yieldsToArterial: true } as const;

/** The light as this driver takes it. */
export function lightFor(rules: Rules<'stopsAtRed'>, node: Readonly<CityRoadNode>, road: Parameters<typeof signalLight>[1], t: number): SignalLight {
  return rules.stopsAtRed ? signalLight(node, road, t) : 'green';
}

/** As what this driver comes to the junction, for `rightOfWaySpeedLimit`; undefined for one who lets nobody go first. */
export function givingWay(
  rules: Rules<'givesWay'>,
  approach: Readonly<Approach> | null | undefined,
  junction: Readonly<CityRoadNode>,
  edge: CityRoadEdge | undefined,
): { yieldsToArterial?: boolean; isMerge?: boolean } | undefined {
  if (!rules.givesWay) return undefined;
  return approach?.givesWay && !isSignalized(junction) ? GIVES_WAY : edge;
}

/** What each meter against a one-way road counts as when this driver plans its way. */
export function wrongWayCost({ oneWay }: Rules<'oneWay'>): number {
  return oneWay === 'never' ? NEVER_COST : oneWay;
}

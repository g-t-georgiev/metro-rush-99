import { flatLength } from '../engine/math';
import { STREET_RULES } from './content/streetRules';
import type { CityRoadNode } from './cityBake';
import { trafficWays } from './oneWay';
import { buildEdgeLookup, type CityRoadEdge, edgeHeightAt, edgesNear, ROAD_LEVEL_M, roadEdgeKey } from './roadNetwork';
import { signedTurn } from './trafficRouting';
import type { CarFootprint, TrafficObstacle } from './trafficRules';

/*
 * Which lane of a one-way road a turn is taken from, and which it ends in: the one on that side. A road for both ways
 * has one lane each way here, so only one-way roads leave a choice.
 */

const RULES = STREET_RULES.lanes;

/** The left lane of a one-way road, the right one, or whichever the driver likes. */
export type LaneSide = -1 | 0 | 1;

type Place = Readonly<{ x: number; z: number; id?: number }>;

/** Whether a road has two lanes that go the same way. */
export function hasTwoLanes(edge: Readonly<CityRoadEdge> | undefined): boolean {
  return edge?.oneWay === true && (edge.laneOffsetM ?? 0) > 0;
}

/** The lane for going from `from` over the junction `at` to `to`: that on the side of the turn, 0 for straight on and where both lanes turn. */
export function laneForTurn(from: Place, at: Place & { readonly neighbors: readonly number[]; readonly doubleTurns?: readonly number[] }, to: Place): LaneSide {
  if (at.neighbors.length < 3 || (from.id !== undefined && at.doubleTurns?.includes(from.id))) return 0;
  const turn = signedTurn(from, at, to);
  return Math.abs(turn) < RULES.turnRad ? 0 : turn > 0 ? 1 : -1;
}

/**
 * Notes on each junction the one-way roads whose two lanes both turn there: the only way on is a turn, into a road
 * with two lanes as well. Each driver keeps their lane through it, so nobody's way crosses another's.
 */
export function markDoubleTurns(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[]): void {
  const lookup = buildEdgeLookup(edges);
  for (const edge of edges) {
    if (!hasTwoLanes(edge)) continue;
    const [from, at] = [nodes[edge.a], nodes[edge.b]];
    const ways = trafficWays(at).filter((to) => to !== from.id);
    if (ways.length !== 1 || !hasTwoLanes(lookup.get(roadEdgeKey(at.id, ways[0])))) continue;
    if (laneForTurn(from, at, nodes[ways[0]]) !== 0) (at.doubleTurns ??= []).push(from.id);
  }
}

/** Along a road every this many metres is looked at for one beside it. */
const LOOK_EVERY_M = 4;
/** Roads that meet at more than this angle cross: they do not run beside each other. */
const BESIDE_COS = Math.cos(0.45);

/** Notes the one-way roads whose left lane runs into a lane the other way of a road drawn close beside it, over a quarter of their length or more. */
export function markMetLanes(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[]): void {
  for (const edge of edges) {
    if (!hasTwoLanes(edge)) continue;
    const [a, b] = [nodes[edge.a], nodes[edge.b]];
    const len = flatLength(b.x - a.x, b.z - a.z) || 1;
    const [ux, uz] = [(b.x - a.x) / len, (b.z - a.z) / len];
    let [looks, met] = [0, 0];
    for (let along = Math.min(LOOK_EVERY_M, len) / 2; along < len; along += LOOK_EVERY_M) {
      const [x, z] = [a.x + ux * along + uz * edge.laneOffsetM!, a.z + uz * along - ux * edge.laneOffsetM!];
      const y = edgeHeightAt(nodes, edge, x, z);
      looks++;
      if (edgesNear(nodes, edges, x, z).some((o) => o !== edge && comesToward(nodes, o, x, y, z, ux, uz))) met++;
    }
    if (met * 4 >= looks) edge.leftIsMet = true;
  }
}

/** Whether a lane of `road` against the way (`ux`, `uz`) passes too near to (x, z). */
function comesToward(nodes: readonly CityRoadNode[], road: Readonly<CityRoadEdge>, x: number, y: number, z: number, ux: number, uz: number): boolean {
  const [a, b] = [nodes[road.a], nodes[road.b]];
  const len = flatLength(b.x - a.x, b.z - a.z) || 1;
  const [ox, oz] = [(b.x - a.x) / len, (b.z - a.z) / len];
  const same = ox * ux + oz * uz;
  if (Math.abs(same) < BESIDE_COS || (road.oneWay && same > 0)) return false;
  const along = (x - a.x) * ox + (z - a.z) * oz;
  if (along < 0 || along > len || Math.abs(edgeHeightAt(nodes, road, x, z) - y) > ROAD_LEVEL_M) return false;
  const right = -(x - a.x) * oz + (z - a.z) * ox;
  const lane = road.laneOffsetM ?? 0;
  // A road for both ways has only its lane on the other side of the middle come toward us.
  const lanes = road.oneWay ? [lane, -lane] : [same > 0 ? -lane : lane];
  return lanes.some((at) => Math.abs(right - at) < RULES.oncomingM);
}

/** Whether a driver who goes (`dirX`, `dirZ`) finds the lane `rightM` to their right free: nobody beside them, just ahead, or coming up fast from behind. */
export function laneIsFree(me: Readonly<TrafficObstacle>, dirX: number, dirZ: number, rightM: number, others: readonly Readonly<TrafficObstacle>[], player: Readonly<CarFootprint> & { readonly speedMs: number }): boolean {
  const half = me.halfLength ?? 2.2;
  const ownMs = me.speedMs ?? 0;
  const taken = (o: Readonly<TrafficObstacle>): boolean => {
    if (o === me || o.parked) return false;
    const [dx, dz] = [o.x - me.x, o.z - me.z];
    const right = -dx * dirZ + dz * dirX;
    if (Math.abs(right - rightM) > (o.halfWidth ?? 1) + (me.halfWidth ?? 1) + RULES.sideM) return false;
    if (Math.abs((o.y ?? 0) - (me.y ?? 0)) > 2.5) return false;
    const along = dx * dirX + dz * dirZ;
    const apart = Math.abs(along) - half - (o.halfLength ?? 2.2);
    const closing = along > 0 ? ownMs - (o.speedMs ?? 0) : (o.speedMs ?? 0) - ownMs;
    return apart < RULES.gapM + Math.max(0, closing) * RULES.closingSec;
  };
  return !taken(player) && !others.some(taken);
}

/** Whether somebody comes toward the junction `at` on the road to `to` and would be there soon: a long vehicle that comes out wide into it waits for them. */
export function isMetComingOut(at: Place & { readonly y?: number }, to: Place, me: Readonly<TrafficObstacle>, others: readonly Readonly<TrafficObstacle>[]): boolean {
  const len = flatLength(to.x - at.x, to.z - at.z) || 1;
  const [ux, uz] = [(to.x - at.x) / len, (to.z - at.z) / len];
  return others.some((o) => {
    const ms = o.speedMs ?? 0;
    // One who stands lets them out first.
    if (o === me || o.parked || ms < RULES.metMs || Math.abs((o.y ?? 0) - (me.y ?? 0)) > 2.5) return false;
    const [dx, dz] = [o.x - at.x, o.z - at.z];
    const along = dx * ux + dz * uz;
    const right = -dx * uz + dz * ux;
    const towards = Math.sin(o.headingRad) * ux + Math.cos(o.headingRad) * uz;
    return along > 0 && along < Math.min(len, RULES.metM + ms * RULES.metSec) && right < 0 && right > -RULES.metSideM && towards > 0.7;
  });
}

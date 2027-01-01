import type { CityRoadGraph } from '../../game/cityBake';
import { STREET_RULES } from '../../game/content/streetRules';
import { laneFor } from '../../game/lanes';
import type { CityRoadEdge } from '../../game/roadNetwork';
import { hasTwoLanes, laneForTurn, laneIsFree, type LaneSide } from '../../game/turnLanes';
import { signedTurn } from '../../game/trafficRouting';
import type { CarFootprint, TrafficObstacle } from '../../game/trafficRules';
import type { RouteFollowerComponent } from '../components';

const RULES = STREET_RULES.lanes;

/** A driver on the way to a junction. */
export interface LaneDriver {
  id: number;
  route: RouteFollowerComponent;
  edge: CityRoadEdge | undefined;
  self: Readonly<TrafficObstacle>;
  /** The way the road goes, and how far it is to the line where cars stop, m. */
  dirX: number;
  dirZ: number;
  toStopM: number;
  /** A long vehicle takes the right one of two lanes that both turn left, for the room that needs. */
  isLong?: boolean;
}

/** Has drivers on one-way roads get over in time to the lane their turn is taken from. */
export class LaneChooser {
  /** Whoever is over the lane they were in goes on to theirs; `movedM` is how far they have driven since. */
  public static keep(route: RouteFollowerComponent, edge: CityRoadEdge | undefined, id: number, movedM: number): void {
    const lane = laneFor(edge, id, route.laneOffset, route.side);
    const left = lane - route.laneOffset;
    const step = movedM * RULES.sidePerM;
    if (!route.changesLane || Math.abs(left) <= step) {
      route.laneOffset = lane;
      route.changesLane = false;
    } else route.laneOffset += Math.sign(left) * step;
  }

  /**
   * Picks the lane for the turn ahead, once that is known. One who cannot get over any more goes on another way
   * that their lane leads to, if there is one: `wayFrom` gives it, or -1.
   */
  public choose(graph: Pick<CityRoadGraph, 'nodes'>, car: Readonly<LaneDriver>, others: readonly Readonly<TrafficObstacle>[], player: Readonly<CarFootprint> & { readonly speedMs: number }, wayFrom: (fits: (to: number) => boolean) => number): void {
    const { route, edge, id } = car;
    if (!hasTwoLanes(edge) || route.nextNodeId < 0) return;
    const { nodes } = graph;
    const [from, at] = [nodes[route.currentNodeId], nodes[route.targetNodeId]];
    const laneOf = (to: number): LaneSide => laneForTurn(from, at, nodes[to]);
    const forTurn: LaneSide = car.isLong && at.doubleTurns?.includes(from.id) && signedTurn(from, at, nodes[route.nextNodeId]) < 0 ? 1 : laneOf(route.nextNodeId);
    // Beside oncoming cars the left lane is only for a left turn just ahead.
    const keepsRight = edge!.leftIsMet === true && (forTurn === 0 || car.toStopM > RULES.leftM);
    const wanted: LaneSide = keepsRight ? 1 : forTurn;
    const now: LaneSide = laneFor(edge, id, 0, route.side) < 0 ? -1 : 1;
    if (wanted === 0 || wanted === now) return;
    if (keepsRight || car.toStopM > RULES.changeM) {
      const over = wanted * edge!.laneOffsetM! - route.laneOffset;
      if (!laneIsFree(car.self, car.dirX, car.dirZ, over, others, player)) return;
      route.side = wanted;
      route.changesLane = true;
      return;
    }
    const other = wayFrom((to) => laneOf(to) !== wanted);
    if (other >= 0) route.nextNodeId = other;
  }
}

/** The lane a driver is in after the junction `at`: on the side they turned to, or the one they were in. */
export function sideAfter(nodes: CityRoadGraph['nodes'], from: number, at: number, to: number, side: LaneSide): LaneSide {
  const [a, b, c] = [nodes[from], nodes[at], nodes[to]];
  return a && b && c ? laneForTurn(a, b, c) || side : side;
}

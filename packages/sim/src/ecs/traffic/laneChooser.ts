import { flatLength } from '../../engine/math';
import type { CityRoadGraph } from '../../game/cityBake';
import { STREET_RULES } from '../../game/content/streetRules';
import { approachOf } from '../../game/junctions';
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

/** How a kind of driver gets on from junction to junction. */
export interface WaysOn {
  road(a: number, b: number): CityRoadEdge | undefined;
  /** Where they may go from a junction. */
  from(at: number): readonly number[];
  /** Picks one of those that `fits` for who comes to `at` from `from`, or -1. */
  pick(from: number, at: number, fits: (to: number) => boolean): number;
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
   * that their lane leads to, if there is one. Where the next turn leaves the lane open, the one after it counts, if
   * the road there is too short to get over on.
   */
  public choose(graph: Pick<CityRoadGraph, 'nodes' | 'approaches'>, car: Readonly<LaneDriver>, others: readonly Readonly<TrafficObstacle>[], player: Readonly<CarFootprint> & { readonly speedMs: number }, ways: WaysOn): void {
    const { route, edge, id } = car;
    if (route.nextNodeId < 0) return;
    const { nodes } = graph;
    const [from, at] = [nodes[route.currentNodeId], nodes[route.targetNodeId]];
    const laneOf = (to: number): LaneSide => laneForTurn(from, at, nodes[to]);
    const forTurn: LaneSide = car.isLong && at.doubleTurns?.includes(from.id) && signedTurn(from, at, nodes[route.nextNodeId]) < 0 ? 1 : laneOf(route.nextNodeId);
    const now: LaneSide = laneFor(edge, id, 0, route.side) < 0 ? -1 : 1;
    if (!hasTwoLanes(edge)) {
      // Into the right lane straight away: there is none to get over to here.
      const then = this.laneAfterNext(graph, route, forTurn, ways);
      if (forTurn === 0 && then !== 0) route.side = then;
      return;
    }
    const canChange = car.toStopM > RULES.changeM;
    const then = this.laneAfterNext(graph, route, forTurn || (canChange ? 0 : now), ways);
    // Beside oncoming cars the left lane is only for a left turn just ahead.
    const keepsRight = edge!.leftIsMet === true && ((forTurn || then) === 0 || car.toStopM > RULES.leftM);
    const wanted: LaneSide = keepsRight ? 1 : forTurn || then;
    if (wanted === 0 || wanted === now) return;
    if (keepsRight || canChange) {
      const over = wanted * edge!.laneOffsetM! - route.laneOffset;
      if (!laneIsFree(car.self, car.dirX, car.dirZ, over, others, player)) return;
      route.side = wanted;
      route.changesLane = true;
      return;
    }
    if (forTurn === 0) return;
    const other = ways.pick(from.id, at.id, (to) => laneOf(to) !== wanted);
    if (other >= 0) route.goOnTo(other);
  }

  /**
   * The lane for the turn after the next one, if the road there is too short to get over to it: 0 if not, or if either
   * will do. Picks that turn now, one that fits the lane `side` they come out in if there is such a one.
   */
  private laneAfterNext({ nodes, approaches }: Pick<CityRoadGraph, 'nodes' | 'approaches'>, route: RouteFollowerComponent, side: LaneSide, ways: WaysOn): LaneSide {
    let [a, b] = [route.targetNodeId, route.nextNodeId];
    for (let lenM = 0; ; ) {
      const road = ways.road(a, b);
      if (!hasTwoLanes(road)) return 0;
      lenM += flatLength(nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z);
      const stopM = approachOf({ approaches }, a, b)?.stopM ?? 0;
      // Infinity: nobody waits there, so they go straight through.
      const roomM = RULES.changeM + (2 * road!.laneOffsetM!) / RULES.sidePerM;
      if (lenM - Math.min(stopM, roomM) > roomM) return 0;
      const on = ways.from(b).filter((to) => to !== a);
      if (on.length === 0) return 0;
      const laneOf = (to: number): LaneSide => laneForTurn(nodes[a], nodes[b], nodes[to]);
      const fits = (to: number): boolean => side === 0 || laneOf(to) === 0 || laneOf(to) === side;
      let to = on[0];
      if (on.length > 1) {
        const meant = route.thenAtId === b && on.includes(route.thenNodeId) ? route.thenNodeId : -1;
        to = meant >= 0 && fits(meant) ? meant : ways.pick(a, b, fits);
        if (to < 0) to = meant >= 0 ? meant : ways.pick(a, b, () => true);
        if (to < 0) return 0;
        route.thenAtId = b;
        route.thenNodeId = to;
      }
      const lane = laneOf(to);
      if (lane !== 0 || on.length > 1) return lane;
      [a, b] = [b, to];
    }
  }
}

/** The lane a driver is in after the junction `at`: on the side they turned to, or the one they were in. */
export function sideAfter(nodes: CityRoadGraph['nodes'], from: number, at: number, to: number, side: LaneSide): LaneSide {
  const [a, b, c] = [nodes[from], nodes[at], nodes[to]];
  return a && b && c ? laneForTurn(a, b, c) || side : side;
}

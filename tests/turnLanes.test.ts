import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { LaneChooser, type WaysOn } from '@metro/sim/ecs/traffic/laneChooser';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { buildEdgeLookup, type CityRoadEdge, roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { signedTurn } from '@metro/sim/game/trafficRouting';
import type { TrafficObstacle } from '@metro/sim/game/trafficRules';
import { hasTwoLanes, isMetComingOut, markDoubleTurns, markMetLanes, laneForTurn, laneIsFree } from '@metro/sim/game/turnLanes';
import { Simulation } from '@metro/sim/sim/Simulation';

const node = (id: number, x: number, z: number, neighbors: number[]) => ({ id, x, z, neighbors }) as unknown as CityRoadNode;
// From the south to a crossing: left is west (2), right is east (3), straight on north (4).
const nodes = [node(0, 0, 100, [1]), node(1, 0, 0, [0, 2, 3, 4]), node(2, -100, 0, [1]), node(3, 100, 0, [1]), node(4, 0, -100, [1])];
const EDGE = { a: 0, b: 1, oneWay: true, halfWidth: 8, laneOffsetM: 3.6 } as CityRoadEdge;
const FAR_AWAY = { x: 900, y: 0, z: 900, headingRad: 0, halfWidth: 1, halfLength: 2, speedMs: 0 };
const car = (x: number, z: number, speedMs = 10, headingRad = 0): TrafficObstacle => ({ x, z, headingRad, y: 0, speedMs, halfLength: 2.2, halfWidth: 0.95 });

/** Ways on where only the junction ahead matters. */
const onlyThis = (pick: (fits: (to: number) => boolean) => number): WaysOn => ({ road: () => undefined, from: () => [], pick: (_from, _at, fits) => pick(fits) });

describe('the lane for a turn', () => {
  test('is that on its side, either for straight on, and there is a choice only on a wide one-way road', () => {
    expect([2, 3, 4].map((to) => laneForTurn(nodes[0], nodes[1], nodes[to]))).toEqual([-1, 1, 0]);
    // A bend in a road is no turn.
    expect(laneForTurn(nodes[0], { ...nodes[1], neighbors: [0, 3] }, nodes[3])).toBe(0);
    expect([EDGE, { ...EDGE, oneWay: false }, { ...EDGE, laneOffsetM: 0 }, undefined].map((e) => hasTwoLanes(e as CityRoadEdge))).toEqual([true, false, false, false]);
  });

  /** A driver in the left lane who means to turn right, `toStopM` before the line. */
  function choose(toStopM: number, others: TrafficObstacle[] = [], next = 3, edge = EDGE) {
    const route = new RouteFollowerComponent(0, 1, -EDGE.laneOffsetM!);
    route.side = -1;
    route.nextNodeId = next;
    const self = car(-EDGE.laneOffsetM!, toStopM + 10);
    new LaneChooser().choose({ nodes }, { id: 2, route, edge, self, dirX: 0, dirZ: -1, toStopM }, [self, ...others], FAR_AWAY, onlyThis((fits) => [2, 3, 4].find(fits) ?? -1));
    return route;
  }

  test('where a road ends in a turn into another wide one, both lanes turn, long vehicles in the right one', () => {
    const at = [node(0, 0, 100, [1]), { ...node(1, 0, 0, [0, 2, 3]), trafficOut: [2] }, node(2, -100, 0, [1]), node(3, 100, 0, [1])];
    const west = { ...EDGE, a: 1, b: 2 };
    markDoubleTurns(at, [EDGE, { ...west, oneWay: false }]);
    expect(at[1].doubleTurns).toBeUndefined();
    markDoubleTurns(at, [EDGE, west]);
    expect(at[1].doubleTurns).toEqual([0]);
    const lane = (side: -1 | 1, isLong: boolean) => {
      const route = new RouteFollowerComponent(0, 1, side * 3.6);
      Object.assign(route, { side, nextNodeId: 2 });
      const self = car(side * 3.6, 70);
      new LaneChooser().choose({ nodes: at }, { id: 2, route, edge: EDGE, self, dirX: 0, dirZ: -1, toStopM: 60, isLong }, [self], FAR_AWAY, onlyThis(() => -1));
      return route.side;
    };
    expect([lane(-1, false), lane(1, false), lane(-1, true), lane(1, true)]).toEqual([-1, 1, 1, 1]);
  });

  test('is changed to in time, if it is free', () => {
    expect(choose(60)).toMatchObject({ side: 1, changesLane: true, nextNodeId: 3 });
    expect(choose(60, [], 4)).toMatchObject({ side: -1, changesLane: false });
    // Somebody beside them: they keep their lane for now.
    expect(choose(60, [car(3.6, 70)])).toMatchObject({ side: -1, nextNodeId: 3 });
  });

  test('too late for that, they go on by a way their own lane leads to', () => {
    const route = choose(8);
    expect(route.side).toBe(-1);
    expect(laneForTurn(nodes[0], nodes[1], nodes[route.nextNodeId])).not.toBe(1);
  });

  describe('two junctions ahead', () => {
    // North over the crossing 1 to another, `pieceM` on, where 5 is to the left, 6 to the right and 7 straight on.
    const ahead = (pieceM: number) => [...nodes.slice(0, 4), node(4, 0, -pieceM, [1, 5, 6, 7]), node(5, -90, -pieceM, [4]), node(6, 90, -pieceM, [4]), node(7, 0, -pieceM - 90, [4])];
    /** A driver in the left lane who goes straight on over the first and is to go to one of `liked` after that, the first best. */
    function drive(pieceM: number, toStopM: number, liked: number[], edge = EDGE, next = 4) {
      const at = ahead(pieceM);
      const route = new RouteFollowerComponent(0, 1, -3.6);
      Object.assign(route, { side: -1, nextNodeId: next });
      const self = car(-3.6, toStopM + 10);
      const ways: WaysOn = { road: (a, b) => (a === 1 && b === 4 ? { ...EDGE, a, b } : undefined), from: (n) => (n === 4 ? [5, 6, 7] : []), pick: (_a, n, fits) => (n === 4 ? liked.find(fits) ?? -1 : -1) };
      new LaneChooser().choose({ nodes: at }, { id: 2, route, edge, self, dirX: 0, dirZ: -1, toStopM }, [self], FAR_AWAY, ways);
      return route;
    }

    test('the lane is the one the second turn starts from, if the road there is too short to get over', () => {
      expect(drive(16, 60, [6])).toMatchObject({ nextNodeId: 4, thenAtId: 4, thenNodeId: 6, side: 1, changesLane: true });
      expect(drive(150, 60, [6])).toMatchObject({ thenNodeId: -1, side: -1, changesLane: false });
      // From a road with one lane they come straight into it.
      expect(drive(16, 60, [6], { ...EDGE, oneWay: false })).toMatchObject({ side: 1, changesLane: false });
    });

    test('too late to get over, they take a second way their lane leads to', () => {
      expect(drive(16, 8, [6, 5])).toMatchObject({ nextNodeId: 4, thenNodeId: 5, side: -1 });
      // None there: they go as they meant to.
      expect(drive(16, 8, [6])).toMatchObject({ thenNodeId: 6, side: -1 });
    });

    test('they keep to it past the first junction, and forget it once they mean to go elsewhere', () => {
      const route = drive(16, 60, [6]);
      route.advance(4);
      expect(route).toMatchObject({ prevNodeId: 0, currentNodeId: 1, targetNodeId: 4, nextNodeId: 6, thenAtId: -1 });
      const other = drive(16, 60, [6]);
      other.goOnTo(3);
      expect(other).toMatchObject({ nextNodeId: 3, thenAtId: -1, thenNodeId: -1 });
    });
  });

  test('beside oncoming cars it is the right one, but for a left turn just ahead', () => {
    const beside = { ...EDGE, leftIsMet: true as const };
    expect(choose(60, [], 4, beside)).toMatchObject({ side: 1, changesLane: true });
    expect(choose(60, [], 2, beside)).toMatchObject({ side: 1, changesLane: true });
    expect(choose(40, [], 2, beside)).toMatchObject({ side: -1, changesLane: false });
    expect(choose(60, [car(3.6, 70)], 4, beside)).toMatchObject({ side: -1, changesLane: false });
  });

  test('a road close beside the left lane counts only if its cars come toward it', () => {
    // Another road `x` to the left, from its first point to its second.
    const met = (x: number, back: boolean, road: Partial<CityRoadEdge> = {}, y = 0) => {
      const at = [node(0, 0, 100, [1]), node(1, 0, 0, [0]), { ...node(2, x, back ? 100 : 0, [3]), y }, { ...node(3, x, back ? 0 : 100, [2]), y }];
      const mine = { ...EDGE };
      markMetLanes(at, [mine, { ...EDGE, a: 2, b: 3, ...road }]);
      return mine.leftIsMet === true;
    };
    expect([met(-7, false), met(-7, true), met(-16, false), met(-7, false, {}, 6)]).toEqual([true, false, false, false]);
    // A road for both ways: its near lane goes our way, whichever way it is drawn.
    const both = { oneWay: false, laneOffsetM: 3.6 };
    expect([met(-7.2, false, both), met(-7.2, true, both), met(-1, false, both), met(-1, true, both)]).toEqual([false, false, true, true]);
  });

  test('they get over bit by bit as they drive, and not at all while they stand', () => {
    const route = choose(60);
    LaneChooser.keep(route, EDGE, 2, 0);
    expect(route.laneOffset).toBe(-3.6);
    let drivenM = 0;
    for (; route.changesLane && drivenM < 60; drivenM++) LaneChooser.keep(route, EDGE, 2, 1);
    expect(route.laneOffset).toBe(3.6);
    expect(drivenM).toBeGreaterThan(15);
    expect(drivenM).toBeLessThan(40);
  });

  test('is taken by whoever is beside them or comes up fast', () => {
    const me = car(-3.6, 0);
    const free = (o: TrafficObstacle) => laneIsFree(me, 0, -1, 7.2, [me, o], FAR_AWAY);
    expect(free(car(3.6, 1))).toBe(false);
    expect(free(car(3.6, 14, 20))).toBe(false);
    expect(free(car(3.6, 14, 8))).toBe(true);
    expect(free(car(3.6, -14, 0))).toBe(false);
    expect(free(car(-3.6, 9))).toBe(true);
    expect(laneIsFree(me, 0, -1, 7.2, [me], { ...FAR_AWAY, x: 3.6, z: 2 })).toBe(false);
  });

  test('a long vehicle waits for whoever comes toward it on the road it turns into, not for those who stand or drive away', () => {
    const me = car(4, 20, 3);
    const met = (o: TrafficObstacle) => isMetComingOut(nodes[1], nodes[3], me, [me, o]);
    // They come from the east, on the north side of it, facing west.
    expect(met(car(18, -4, 8, Math.PI / 2))).toBe(true);
    expect(met(car(18, -4, 0, Math.PI / 2))).toBe(false);
    expect(met(car(18, 4, 8, -Math.PI / 2))).toBe(false);
    expect(met(car(80, -4, 8, Math.PI / 2))).toBe(false);
  });
});

describe('in both cities', () => {
  for (const city of ['midtown', 'chicago']) {
    test(`${city}: hardly anybody turns off a one-way road from the wrong lane`, () => {
      const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      sim.leaveEvent();
      const { nodes: at, edges } = sim.city.roadGraph;
      const lookup = buildEdgeLookup(edges);
      const { position } = sim.vehicle;
      const last = new Map<number, { from: number; to: number; laneM: number }>();
      let [right, wrong] = [0, 0];
      for (let i = 0; i < 60 * 40; i++) {
        sim.setBubbleView({ camX: position.x, camZ: position.z + 6, fwdX: 0, fwdZ: -1, cosHalfFov: Math.cos(0.9), fogRangeM: 520 }, 'noon', 1);
        sim.step(1 / 60);
        for (const id of sim.ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent)) {
          if (!sim.ecs.requireComponent(id, ActiveComponent).active || sim.ecs.getComponent(id, ParkedCarComponent)?.parked) {
            last.delete(id);
            continue;
          }
          const { currentNodeId, targetNodeId, laneOffset } = sim.ecs.requireComponent(id, RouteFollowerComponent);
          const was = last.get(id);
          last.set(id, { from: currentNodeId, to: targetNodeId, laneM: laneOffset });
          if (!was || was.to !== currentNodeId || was.from === currentNodeId || at[was.to].neighbors.length < 3) continue;
          if (!hasTwoLanes(lookup.get(roadEdgeKey(was.from, was.to)))) continue;
          const turn = signedTurn(at[was.from], at[was.to], at[targetNodeId]);
          if (Math.abs(turn) < 0.6 || at[was.to].doubleTurns?.includes(was.from)) continue;
          if (turn * was.laneM > 0) right++;
          else wrong++;
        }
      }
      expect(right).toBeGreaterThan(8);
      expect(wrong / (right + wrong)).toBeLessThan(0.1);
    }, 60_000);
  }
});

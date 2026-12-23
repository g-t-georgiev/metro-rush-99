import { describe, expect, test } from 'bun:test';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { isTrafficNode, markTrafficDirections, patrolWays, trafficWays } from '@metro/sim/game/oneWay';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { getLevel } from '@metro/sim/game/content/levels';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { Simulation } from '@metro/sim/sim/Simulation';
import { KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, TrafficBrainComponent, ActiveComponent } from '@metro/sim/ecs/components';

/** A network of `n` nodes from [a, b, oneWay] roads. */
function network(n: number, roads: Array<[number, number, boolean]>): { nodes: CityRoadNode[]; edges: CityRoadEdge[] } {
  const nodes: CityRoadNode[] = Array.from({ length: n }, (_, id) => ({ id, x: id * 50, z: 0, neighbors: [] }));
  const edges = roads.map(([a, b, oneWay]) => {
    nodes[a].neighbors.push(b);
    nodes[b].neighbors.push(a);
    return { a, b, halfWidth: 5, oneWay } as CityRoadEdge;
  });
  return { nodes, edges };
}

describe('one-way roads', () => {
  test('traffic goes round a one-way block only forwards', () => {
    const { nodes, edges } = network(3, [[0, 1, true], [1, 2, true], [2, 0, true]]);
    markTrafficDirections(nodes, edges, []);
    expect(nodes.map((n) => [...trafficWays(n)])).toEqual([[1], [2], [0]]);
    expect(patrolWays(nodes[0])).toEqual([1]);
  });

  test('nobody drives into a one-way road that leads nowhere', () => {
    // A two-way street 0-1-2 with a one-way spur 1 -> 3.
    const { nodes, edges } = network(4, [[0, 1, false], [1, 2, false], [1, 3, true]]);
    markTrafficDirections(nodes, edges, []);
    expect([...trafficWays(nodes[1])].sort()).toEqual([0, 2]);
    expect(isTrafficNode(nodes[3])).toBe(false);
  });

  test('traffic may leave town by a one-way road, patrols may not', () => {
    // 3 is an exit reached one way, 4 an entrance.
    const { nodes, edges } = network(5, [[0, 1, false], [1, 2, false], [1, 3, true], [4, 0, true]]);
    markTrafficDirections(nodes, edges, [3, 4]);
    expect(trafficWays(nodes[1])).toContain(3);
    expect(trafficWays(nodes[4])).toEqual([0]);
    expect(patrolWays(nodes[1])).not.toContain(3);
  });

  test('a network with no one-way roads is left alone', () => {
    const { nodes, edges } = network(2, [[0, 1, false]]);
    markTrafficDirections(nodes, edges, []);
    expect(nodes[0].trafficOut).toBeUndefined();
    expect(trafficWays(nodes[0])).toEqual([1]);
  });

  test('in downtown LA, traffic never sets off the wrong way down a one-way road', () => {
    const sim = new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const oneWay = new Set(sim.city.roadGraph.edges!.filter((e) => e.oneWay).map((e) => `${e.b}:${e.a}`));
    expect(oneWay.size).toBeGreaterThan(100);
    const cars = [...sim.ecs.query(TrafficBrainComponent), ...sim.ecs.query(PoliceBrainComponent)];
    let wrong = 0;
    for (let i = 0; i < 60 * 20; i++) {
      sim.step(1 / 60);
      if (i % 30 !== 0) continue;
      for (const id of cars) {
        if (!sim.ecs.requireComponent(id, ActiveComponent).active || sim.ecs.getComponent(id, PoliceBrainComponent)?.chasing) continue;
        const route = sim.ecs.requireComponent(id, RouteFollowerComponent);
        if (oneWay.has(`${route.currentNodeId}:${route.targetNodeId}`)) wrong++;
      }
    }
    expect(wrong).toBe(0);
    // They are driving, not all stopped.
    const moving = cars.filter((id) => {
      const { velocity } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
      return Math.hypot(velocity.x, velocity.z) > 2;
    });
    expect(moving.length).toBeGreaterThan(5);
  }, 30_000);
});

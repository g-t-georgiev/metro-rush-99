import { describe, expect, test } from 'bun:test';
import type { Level } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { bakeLevel, CityRoadNode, surfaceAt } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CROSSWALK_OFFSET_M, crosswalkSpan, junctionLegs } from '@metro/sim/game/crosswalks';
import { addRoadPaths, CityRoadEdge, edgesFromNodes, junctionAxis } from '@metro/sim/game/roadNetwork';
import { travelAxis } from '@metro/sim/game/trafficRules';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

/*
 * Roads at any angle (LA-style Midtown rebuild, step 1): level `roads.paths`
 * are laid over the grid with junctions wherever they cross or end on a road.
 */

/** A 100 m square of road: corners 0 (0,0), 1 (100,0), 2 (100,100), 3 (0,100). */
function square(): { nodes: CityRoadNode[]; edges: CityRoadEdge[] } {
  const at = (id: number, x: number, z: number, neighbors: number[]): CityRoadNode => ({ id, x, z, neighbors });
  const nodes = [at(0, 0, 0, [1, 3]), at(1, 100, 0, [0, 2]), at(2, 100, 100, [1, 3]), at(3, 0, 100, [0, 2])];
  return { nodes, edges: edgesFromNodes(nodes, 10) };
}

function connected(nodes: readonly CityRoadNode[]): boolean {
  const seen = new Set([0]);
  const todo = [0];
  while (todo.length) for (const n of nodes[todo.pop()!].neighbors) if (!seen.has(n)) seen.add(n), todo.push(n);
  return seen.size === nodes.length;
}

describe('road network', () => {
  test('a path across two roads splits each at a new junction and joins it', () => {
    const { nodes, edges } = square();
    addRoadPaths(nodes, edges, [{ points: [[-20, 50], [120, 50]], widthM: 16 }]);
    const west = nodes.find((n) => n.x === 0 && n.z === 50)!;
    const east = nodes.find((n) => Math.abs(n.x - 100) < 1e-9 && Math.abs(n.z - 50) < 1e-9)!;
    expect(west).toBeDefined();
    expect(east).toBeDefined();
    // The old side roads now run through the new junctions...
    expect(nodes[0].neighbors).not.toContain(3);
    expect(west.neighbors).toEqual(expect.arrayContaining([0, 3, east.id]));
    expect(west.neighbors.length).toBe(4);
    // ...and the path's own stretches are path edges, the split side roads are not.
    expect(edges.some((e) => e.path && [e.a, e.b].includes(west.id) && [e.a, e.b].includes(east.id))).toBe(true);
    expect(edges.filter((e) => !e.path).length).toBe(6);
    expect(connected(nodes)).toBe(true);
  });

  test('a path ending near a junction, or passing just by one, joins it instead of stopping short', () => {
    const { nodes, edges } = square();
    const before = nodes.length;
    // From near corner 0 to near corner 2, ending 2.8 m away from it.
    addRoadPaths(nodes, edges, [{ points: [[1, 1], [98, 98]], widthM: 16 }]);
    expect(nodes.length).toBe(before);
    expect(nodes[0].neighbors).toContain(2);
    // A road brushing past a junction within the snap distance goes through it.
    addRoadPaths(nodes, edges, [{ points: [[-40, 103], [40, 97]], widthM: 16 }]);
    expect(nodes[3].neighbors.length).toBe(4);
  });

  test('junction frames fold to ±45°: right-angle roads share one, slanted ones get their own', () => {
    expect(junctionAxis(0, -1)).toBeCloseTo(0);
    expect(junctionAxis(1, 0)).toBeCloseTo(0);
    const a = junctionAxis(Math.sin(0.5), Math.cos(0.5));
    expect(Math.abs(a)).toBeCloseTo(0.5);
    // The cross road of a 0.5 rad road shares its frame.
    expect(junctionAxis(Math.cos(0.5), -Math.sin(0.5))).toBeCloseTo(a);
  });

  test('signals and crosswalks turn with a slanted junction', () => {
    const axis = 0.4;
    // Roads along the node's frame: heading `axis`, and across it.
    const along = { x: -Math.sin(axis), z: -Math.cos(axis) };
    const across = { x: -Math.cos(axis), z: Math.sin(axis) };
    expect(travelAxis(along.x, along.z, axis)).toBe('ns');
    expect(travelAxis(across.x, across.z, axis)).toBe('ew');

    const nodes: CityRoadNode[] = [
      { id: 0, x: 10, z: 20, neighbors: [1, 2], axisRad: axis },
      { id: 1, x: 10 + along.x * 80, z: 20 + along.z * 80, neighbors: [0] },
      { id: 2, x: 10 + across.x * 80, z: 20 + across.z * 80, neighbors: [0] },
    ];
    expect(junctionLegs(nodes[0], nodes)).toEqual(['n', 'w']);
    const span = crosswalkSpan(nodes[0], 'n');
    const mid = { x: (span.a.x + span.b.x) / 2 - 10, z: (span.a.z + span.b.z) / 2 - 20 };
    // The band sits out along the leg's road and runs straight across it.
    expect(mid.x * along.x + mid.z * along.z).toBeCloseTo(CROSSWALK_OFFSET_M);
    expect((span.b.x - span.a.x) * along.x + (span.b.z - span.a.z) * along.z).toBeCloseTo(0);
  });
});

/** Midtown's grid with no buildings, and two slanted boulevards across it. */
function boulevardLevel(): Level {
  return {
    ...MIDTOWN_LEVEL,
    roads: {
      grid: MIDTOWN_LEVEL.roads.grid,
      paths: [
        // 45° through grid junctions, then a bend.
        { points: [[-210, -210], [-30, -30], [-30, 60]], widthM: 20 },
        // A shallower road crossing streets and avenues between junctions.
        { points: [[-210, 150], [60, -60]], widthM: 16 },
      ],
    },
    entities: MIDTOWN_LEVEL.entities.filter((e) => ['marker', 'river', 'ground', 'bridge', 'drawbridge'].includes(e.kind)),
  } as Level;
}

describe('a level with slanted roads', () => {
  test('bakes to one network: paths are paved, junctions take the crossed road frame', () => {
    const bake = bakeLevel(boulevardLevel(), GAME_CONTENT);
    const { nodes } = bake.roadGraph;
    expect(connected(nodes)).toBe(true);
    expect(bake.pathEdges.length).toBeGreaterThan(4);
    // Halfway along the shallow road, between junctions: asphalt.
    expect(surfaceAt(bake, -75, 45, 0)).toBe('asphalt');
    expect(bake.mapLayout.pathRoads.length).toBe(bake.pathEdges.length);
    // Where the shallow road crosses the avenue at x = -120 a 4-way junction was made.
    const cross = nodes.find((n) => Math.abs(n.x + 120) < 0.01 && n.z > 60 && n.z < 150)!;
    expect(cross).toBeDefined();
    expect(cross.neighbors.length).toBe(4);
    expect(cross.axisRad).toBeCloseTo(0);
  });

  test('traffic drives the slanted roads and stays on the asphalt', () => {
    const sim = new Simulation({ level: boulevardLevel(), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { ecs } = sim;
    const isPathEdge = (a: number, b: number) =>
      sim.city.bake.pathEdges.some((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));
    let samples = 0;
    let offRoad = 0;
    let onPath = 0;
    for (let i = 0; i < 60 * 60; i++) {
      sim.step(1 / 60);
      for (const id of ecs.query(TrafficBrainComponent, KinematicBodyComponent, ActiveComponent)) {
        if (!ecs.requireComponent(id, ActiveComponent).active) continue;
        const b = ecs.requireComponent(id, KinematicBodyComponent).body;
        samples++;
        const route = ecs.getComponent(id, RouteFollowerComponent);
        if (!route || !isPathEdge(route.currentNodeId, route.targetNodeId)) continue;
        onPath++;
        if (sim.city.getSurfaceAt(b.position.x, b.position.z) !== 'asphalt') offRoad++;
      }
    }
    expect(samples).toBeGreaterThan(0);
    expect(onPath / samples).toBeGreaterThan(0.02);
    // Cars on the slanted roads keep to them (the grid's own share is checked in aiDriver.test.ts).
    expect(offRoad / onPath).toBeLessThan(0.02);
  }, 30_000);
});

describe('side streets and fast lookups', () => {
  test('a side street crossing an arterial gives way (no lights); two arterials crossing get them', async () => {
    const { markFreewayJunctions, addRoadPaths: lay } = await import('@metro/sim/game/roadNetwork');
    const { isSignalized } = await import('@metro/sim/game/trafficRules');
    const nodes: CityRoadNode[] = [];
    const edges: CityRoadEdge[] = [];
    lay(nodes, edges, [
      { points: [[-100, 0], [100, 0]], widthM: 20 },
      { points: [[0, -100], [0, 100]], widthM: 12, kind: 'local' },
      { points: [[60, -100], [60, 100]], widthM: 20 },
    ]);
    markFreewayJunctions(nodes, edges);
    const at = (x: number, z: number) => nodes.find((n) => Math.hypot(n.x - x, n.z - z) < 0.01)!;
    expect(isSignalized(at(0, 0))).toBe(false);
    expect(isSignalized(at(60, 0))).toBe(true);
  });

  test('the road lookup grid finds exactly the stretches that cover a point', async () => {
    const { edgesNear, distanceToEdge } = await import('@metro/sim/game/roadNetwork');
    const { nodes, edges } = square();
    addRoadPaths(nodes, edges, [{ points: [[-20, 37], [130, 81]], widthM: 16 }]);
    for (let x = -30; x <= 130; x += 3.7) {
      for (let z = -30; z <= 130; z += 3.7) {
        const covering = edges.filter((e) => distanceToEdge(nodes, e, x, z) <= e.halfWidth);
        const near = edgesNear(nodes, edges, x, z);
        for (const e of covering) expect(near).toContain(e);
      }
    }
  });
});

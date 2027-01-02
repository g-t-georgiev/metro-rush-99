import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, PoliceBrainComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import type { StaticCollider } from '@metro/sim/engine/physics';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import type { CitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { laneToJoin } from '@metro/sim/game/lanes';
import { patrolWays } from '@metro/sim/game/oneWay';
import { distanceToEdge } from '@metro/sim/game/roadNetwork';
import { planRoadRoute } from '@metro/sim/game/roadRoute';
import { isSpotVisibleToPlayer } from '@metro/sim/game/trafficBubble';
import { peopleSpeedLimit } from '@metro/sim/game/trafficRules';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

for (const id of ['midtown', 'chicago']) {
  describe(`traffic in ${id}`, () => {
    test('cars and cops start in their lane, facing down their road, clear of each other', () => {
      const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      const { nodes, edges } = sim.city.roadGraph;
      for (const brain of [TrafficBrainComponent, PoliceBrainComponent]) {
        const at: Array<{ x: number; z: number }> = [];
        for (const car of sim.ecs.query(brain, KinematicBodyComponent, RouteFollowerComponent)) {
          if (sim.ecs.hasComponent(car, ParkedCarComponent)) continue;
          const { body } = sim.ecs.requireComponent(car, KinematicBodyComponent);
          const route = sim.ecs.requireComponent(car, RouteFollowerComponent);
          const a = nodes[route.currentNodeId];
          const b = nodes[route.targetNodeId];
          const len = Math.hypot(b.x - a.x, b.z - a.z);
          const facing = (-Math.sin(body.headingRad) * (b.x - a.x) - Math.cos(body.headingRad) * (b.z - a.z)) / len;
          expect(facing).toBeGreaterThan(0.99);
          const road = edges!.find((e) => (e.a === a.id && e.b === b.id) || (e.a === b.id && e.b === a.id))!;
          expect(distanceToEdge(nodes, road, body.position.x, body.position.z)).toBeLessThan(road.halfWidth);
          for (const p of at) expect(Math.hypot(p.x - body.position.x, p.z - body.position.z)).toBeGreaterThan(13.9);
          at.push({ x: body.position.x, z: body.position.z });
        }
        expect(at.length).toBeGreaterThan(0);
      }
    }, 20_000);

    test('no car circles beside its road for long', () => {
      const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      const { nodes, edges } = sim.city.roadGraph;
      const road = new Map(edges!.flatMap((e) => [[`${e.a}:${e.b}`, e], [`${e.b}:${e.a}`, e]] as const));
      sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
      const cars = sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent, RouteFollowerComponent, ActiveComponent);
      const off = new Map<number, number>();
      let longest = 0;
      for (let i = 0; i < 40 / DT; i++) {
        sim.step(DT);
        if (i % 6 !== 0) continue;
        for (const car of cars) {
          const { body } = sim.ecs.requireComponent(car, KinematicBodyComponent);
          const route = sim.ecs.requireComponent(car, RouteFollowerComponent);
          const edge = road.get(`${route.currentNodeId}:${route.targetNodeId}`);
          const lost = sim.ecs.requireComponent(car, ActiveComponent).active && edge && distanceToEdge(nodes, edge, body.position.x, body.position.z) > edge.halfWidth + 1.5;
          const sec = lost ? (off.get(car) ?? 0) + 6 * DT : 0;
          off.set(car, sec);
          longest = Math.max(longest, sec);
        }
      }
      // One car in each city used to stay off its road from the first seconds on.
      expect(longest).toBeLessThan(12);
    }, 20_000);
  });
}

/** A street along x at z 0, and a deck above it. */
const GRAPH = {
  nodes: [
    { id: 0, x: 0, z: 0, neighbors: [1] },
    { id: 1, x: 100, z: 0, neighbors: [0, 2] },
    { id: 2, x: 200, z: 0, neighbors: [1] },
    { id: 3, x: -60, z: 2, y: 8, neighbors: [4] },
    { id: 4, x: 260, z: 2, y: 8, neighbors: [3] },
  ],
  edges: [
    { a: 0, b: 1, halfWidth: 8 },
    { a: 1, b: 2, halfWidth: 8 },
    { a: 3, b: 4, halfWidth: 8 },
  ],
} as unknown as CityRoadGraph;

describe('finding back to a road', () => {
  test('a lost car joins the road on its own level, the way it faces', () => {
    expect(laneToJoin(GRAPH, 50, 0, 14, -Math.PI / 2)).toEqual({ from: 0, to: 1 });
    expect(laneToJoin(GRAPH, 50, 0, 14, Math.PI / 2)).toEqual({ from: 1, to: 0 });
    expect(laneToJoin(GRAPH, 50, 8, 14, -Math.PI / 2)).toEqual({ from: 3, to: 4 });
  });

  test('a road that leads nowhere is joined only when no other is near', () => {
    const nodes = (ways: number[]) => [
      { id: 0, x: 0, z: 0, neighbors: [1], patrolOut: [1] },
      { id: 1, x: 100, z: 0, neighbors: [0], patrolOut: [0] },
      { id: 2, x: 0, z: 8, neighbors: [3], patrolOut: ways },
      { id: 3, x: 100, z: 8, neighbors: [2], patrolOut: ways.map(() => 2) },
    ];
    const edges = [{ a: 0, b: 1, halfWidth: 4 }, { a: 2, b: 3, halfWidth: 4 }];
    const join = (ways: number[], on = edges) => laneToJoin({ nodes: nodes(ways), edges: on } as unknown as CityRoadGraph, 50, 0, 7, -Math.PI / 2, patrolWays);
    expect(join([3])).toEqual({ from: 2, to: 3 });
    expect(join([])).toEqual({ from: 0, to: 1 });
    expect(join([], edges.slice(1))).toEqual({ from: 2, to: 3 });
  });

  test('a route starts at the nearest corner unless the car is on the road already', () => {
    expect(planRoadRoute(GRAPH, 20, 3, 190, 0)[0]).toEqual({ x: 100, z: 0 });
    expect(planRoadRoute(GRAPH, 20, 40, 190, 0)[0]).toEqual({ x: 0, z: 0 });
  });
});

describe('giving way to people', () => {
  const car = { x: 0, z: 0, headingRad: -Math.PI / 2 };
  const limit = (people: Array<{ x: number; z: number; vx: number; vz: number }>, via = { x: 12, z: 0 }, dirX = 1, dirZ = 0) =>
    peopleSpeedLimit(car, via, dirX, dirZ, people, 14, 0.9, 2.2);

  test('a driver slows for someone in the way or about to be, and stops short of them', () => {
    expect(limit([{ x: 15, z: 0, vx: 0, vz: 2.4 }])).toBeLessThan(10);
    expect(limit([{ x: 15, z: -4, vx: 0, vz: 2.4 }])).toBeLessThan(10);
    expect(limit([{ x: 5, z: 0, vx: 0, vz: 0 }])).toBe(0);
  });

  test('but not for someone who is past, behind or far off', () => {
    expect(limit([{ x: 15, z: 4, vx: 0, vz: 2.4 }])).toBe(14);
    expect(limit([{ x: -5, z: 0, vx: 0, vz: 0 }])).toBe(14);
    expect(limit([{ x: 60, z: 0, vx: 0, vz: 0 }])).toBe(14);
  });

  test('and sees them round the corner it is about to turn', () => {
    expect(limit([{ x: 12, z: 10, vx: 0, vz: 0 }], { x: 12, z: 0 }, 0, 1)).toBeLessThan(12.5);
  });
});

describe('moving cars out of sight', () => {
  const seen = (box: { minY: number; maxY: number; minZ: number; maxZ: number }) => {
    const wall = { kind: 'box', min: { x: 40, y: box.minY, z: box.minZ }, max: { x: 50, y: box.maxY, z: box.maxZ } } as unknown as StaticCollider;
    const city = { spatialGrid: { near: () => [wall] } } as unknown as Pick<CitySim, 'spatialGrid'>;
    return isSpotVisibleToPlayer(city, null, 0, 0, 100, 0, []);
  };

  test('a building hides a car, a raised road does not', () => {
    expect(seen({ minY: 0, maxY: 20, minZ: -10, maxZ: 10 })).toBe(false);
    expect(seen({ minY: 6, maxY: 8, minZ: -10, maxZ: 10 })).toBe(true);
  });

  test('a car that sticks out past the corner is in sight', () => {
    expect(seen({ minY: 0, maxY: 20, minZ: -10, maxZ: 0.8 })).toBe(true);
  });
});

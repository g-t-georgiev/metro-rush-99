import { looksOf } from '@metro/sim/game/cityBake';
import { describe, expect, test } from 'bun:test';
import type { Level } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { restRideHeight, RaycastVehicle, SpatialHashGrid, vehicleConfigFromSpec } from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import { bakeLevel, CityRoadNode, groundHeightAt, surfaceAt } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { bakeRoadDecks } from '@metro/sim/game/roadDecks';
import { addRoadPaths, CityRoadEdge, expandPath, nodeY } from '@metro/sim/game/roadNetwork';
import { isSignalized } from '@metro/sim/game/trafficRules';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

/*
 * Curves and raised freeways (LA-style Midtown rebuild, step 2): paths bend
 * in arcs and rise onto decks; roads at different heights pass over one
 * another, and ramps join them where they meet.
 */

describe('curved roads', () => {
  test('a bend becomes an arc of the given radius, tangent to both legs', () => {
    const pts = expandPath([[0, 0], [0, -100], [100, -100]], 30);
    // Centre of the 30 m arc for a right-angle turn at (0, -100): (30, -70).
    const arc = pts.slice(1, -1);
    expect(arc.length).toBeGreaterThan(8);
    for (const [x, z] of arc) expect(Math.hypot(x - 30, z + 70)).toBeCloseTo(30, 6);
    expect(arc[0][0]).toBeCloseTo(0);
    expect(arc[0][1]).toBeCloseTo(-70);
    expect(arc[arc.length - 1][0]).toBeCloseTo(30);
    expect(arc[arc.length - 1][1]).toBeCloseTo(-100);
    // It turns the other way just as well.
    const left = expandPath([[0, 0], [0, -100], [-100, -100]], 30).slice(1, -1);
    for (const [x, z] of left) expect(Math.hypot(x + 30, z + 70)).toBeCloseTo(30, 6);
  });

  test('heights blend along a curve, and a bend tighter than its legs allow still fits', () => {
    const pts = expandPath([[0, 0, 0], [0, -100, 10], [100, -100, 10]], 30);
    for (let i = 1; i < pts.length; i++) expect(pts[i][2]).toBeGreaterThanOrEqual(pts[i - 1][2] - 1e-9);
    expect(pts[1][2]).toBeCloseTo(7);
    const tight = expandPath([[0, 0], [0, -10], [10, -10]], 100);
    expect(tight[1][1]).toBeCloseTo(-5);
    expect(tight[tight.length - 2][0]).toBeCloseTo(5);
  });
});

/** A street along x at z = 0, from -200 to 200. */
function street(): { nodes: CityRoadNode[]; edges: CityRoadEdge[] } {
  const nodes: CityRoadNode[] = [
    { id: 0, x: -200, z: 0, neighbors: [1] },
    { id: 1, x: 200, z: 0, neighbors: [0] },
  ];
  return { nodes, edges: [{ a: 0, b: 1, halfWidth: 10, path: false, freeway: false }] };
}

describe('raised roads', () => {
  test('a freeway passes over a street; its ramp comes down and joins it', () => {
    const { nodes, edges } = street();
    addRoadPaths(nodes, edges, [
      { points: [[0, 150, 8], [0, -150, 8]], widthM: 24, kind: 'freeway' },
      // Off-ramp: leaves the freeway at (0, 100) and lands on the street at (100, 0).
      { points: [[0, 100, 8], [100, 0, 0]], widthM: 10, kind: 'freeway' },
    ]);
    // Nothing joined at the overpass: no junction where the freeway crosses the street.
    expect(nodes.some((n) => Math.hypot(n.x, n.z) < 5)).toBe(false);
    const fork = nodes.find((n) => n.x === 0 && n.z === 100)!;
    expect(nodeY(fork)).toBe(8);
    expect(fork.neighbors.length).toBe(3);
    const landing = nodes.find((n) => n.x === 100 && n.z === 0)!;
    expect(landing.neighbors).toEqual(expect.arrayContaining([0, 1, fork.id]));
  });

  test('junctions up on decks and freeway merges have no lights; a ramp landing on a street does', () => {
    const bake = bakeLevel(freewayLevel(), GAME_CONTENT);
    const { nodes } = bake.roadGraph;
    const raised = nodes.filter((n) => nodeY(n) > 0.3 && n.neighbors.length >= 3);
    expect(raised.length).toBeGreaterThan(0);
    for (const n of raised) expect(isSignalized(n)).toBe(false);
    const landing = nodes.find((n) => Math.hypot(n.x + 120, n.z + 30) < 1)!;
    expect(isSignalized(landing)).toBe(true);
    // Still one network, and pillars stand clear of the streets.
    expect(bake.deckEdges.length).toBeGreaterThan(5);
    expect(looksOf(bake).deckPillars.length).toBeGreaterThan(3);
    for (const p of looksOf(bake).deckPillars) expect(surfaceAt(bake, p.x, p.z, 0)).not.toBe('water');
  });

  test('a car on a deck reads the deck; the street under it reads the street', () => {
    const bake = bakeLevel(freewayLevel(), GAME_CONTENT);
    // Over the middle of the freeway's straight run.
    const e = bake.deckEdges.find((d) => nodeY(bake.roadGraph.nodes[d.a]) === 8 && nodeY(bake.roadGraph.nodes[d.b]) === 8)!;
    const A = bake.roadGraph.nodes[e.a];
    const B = bake.roadGraph.nodes[e.b];
    const x = (A.x + B.x) / 2;
    const z = (A.z + B.z) / 2;
    expect(groundHeightAt(bake, x, z)).toBe(0);
    expect(groundHeightAt(bake, x, z, 1)).toBe(0);
    expect(groundHeightAt(bake, x, z, 8.6)).toBeCloseTo(8);
  });
});

const KESTREL = getVehicleArchetype('kestrel_gt');

/** Steps a car on the given decks alone, holding `throttle` and `steer`. */
function drive(car: RaycastVehicle, grid: SpatialHashGrid, seconds: number, steer: (car: RaycastVehicle) => number): void {
  const props = new PropGrid([]);
  for (let i = 0; i < seconds * 60; i++) {
    car.step({ throttle: 0.7, brake: 0, steer: steer(car), handbrake: false }, grid, props, 600, 1 / 60);
  }
}

describe('driving on decks', () => {
  // A 100 m ramp up to 8 m, then 200 m of flat deck, all along -z.
  const nodes: CityRoadNode[] = [
    { id: 0, x: 0, z: 0, neighbors: [1] },
    { id: 1, x: 0, z: -100, neighbors: [0, 2], y: 8 },
    { id: 2, x: 0, z: -300, neighbors: [1], y: 8 },
  ];
  const edges: CityRoadEdge[] = [
    { a: 0, b: 1, halfWidth: 8, path: true, freeway: true },
    { a: 1, b: 2, halfWidth: 8, path: true, freeway: true },
  ];
  const grid = new SpatialHashGrid(36);
  grid.build(bakeRoadDecks(nodes, edges).colliders);
  const ride = restRideHeight(KESTREL);

  test('a car drives up the ramp and along the deck', () => {
    const car = new RaycastVehicle(0, ride, 20, 0, vehicleConfigFromSpec(KESTREL));
    drive(car, grid, 9, (c) => Math.max(-1, Math.min(1, c.position.x * 0.2)));
    expect(car.position.z).toBeLessThan(-140);
    expect(car.position.z).toBeGreaterThan(-300);
    expect(car.position.y).toBeGreaterThan(8);
    expect(car.position.y).toBeLessThan(8 + ride + 0.6);
  });

  test('the crash barrier keeps a car that steers into it on the deck', () => {
    const car = new RaycastVehicle(0, 8 + ride, -120, 0, vehicleConfigFromSpec(KESTREL));
    let lowest = Infinity;
    let widest = 0;
    const props = new PropGrid([]);
    for (let i = 0; i < 60 * 6; i++) {
      // Hard right into the barrier, then hold it there.
      car.step({ throttle: 0.8, brake: 0, steer: -1, handbrake: false }, grid, props, 600, 1 / 60);
      if (car.position.z < -110 && car.position.z > -290) {
        lowest = Math.min(lowest, car.position.y);
        widest = Math.max(widest, Math.abs(car.position.x));
      }
    }
    expect(lowest).toBeGreaterThan(7.5);
    expect(widest).toBeLessThan(8);
  });
});

/** Midtown's grid with no buildings, and a curved raised freeway with an on-ramp. */
function freewayLevel(): Level {
  return {
    ...MIDTOWN_LEVEL,
    roads: {
      grid: MIDTOWN_LEVEL.roads.grid,
      paths: [
        {
          // Up from the street at (-210, 150), over the grid, back down onto (60, -120).
          points: [[-210, 150, 0], [-150, 95, 8], [-60, 50, 8], [0, -30, 8], [60, -120, 0]],
          widthM: 24,
          curveRadiusM: 80,
          kind: 'freeway',
        },
        // On-ramp from the junction at (-120, -30) up onto the freeway.
        { points: [[-120, -30, 0], [-105, 74, 8]], widthM: 10, kind: 'freeway' },
      ],
    },
    entities: MIDTOWN_LEVEL.entities.filter((e) => ['marker', 'river', 'ground', 'bridge', 'drawbridge'].includes(e.kind)),
  } as Level;
}

describe('traffic on a freeway', () => {
  test('cars use the freeway and its ramps without falling off', () => {
    const sim = new Simulation({ level: freewayLevel(), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { ecs } = sim;
    const { nodes } = sim.city.bake.roadGraph;
    const decks = sim.city.bake.deckEdges;
    const onDeck = (a: number, b: number) => decks.find((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));
    let samples = 0;
    let deckSamples = 0;
    let fell = 0;
    for (let i = 0; i < 60 * 90; i++) {
      sim.step(1 / 60);
      for (const id of ecs.query(TrafficBrainComponent, KinematicBodyComponent, ActiveComponent)) {
        if (!ecs.requireComponent(id, ActiveComponent).active) continue;
        samples++;
        const route = ecs.getComponent(id, RouteFollowerComponent);
        const e = route && onDeck(route.currentNodeId, route.targetNodeId);
        if (!e) continue;
        const b = ecs.requireComponent(id, KinematicBodyComponent).body;
        // Well along a raised stretch (not at its ends, where a car may still be turning onto it).
        const A = nodes[e.a];
        const B = nodes[e.b];
        if (Math.min(nodeY(A), nodeY(B)) < 7) continue;
        deckSamples++;
        if (b.position.y < 6) fell++;
      }
    }
    expect(samples).toBeGreaterThan(0);
    expect(deckSamples).toBeGreaterThan(100);
    expect(fell / deckSamples).toBeLessThan(0.01);
  }, 30_000);
});

describe('multi-level decks and continuous ramps', () => {
  test('pillars above a lower deck are suppressed and continuous straight ramps need no junction pads', async () => {
    const { needsDeckJunctionPad } = await import('@metro/sim/game/roadDecks');
    const nodes: CityRoadNode[] = [
      // Lower 7m deck along X
      { id: 0, x: -120, z: 0, y: 7, neighbors: [1] },
      { id: 1, x: 120, z: 0, y: 7, neighbors: [0] },
      // Upper 14m deck along Z crossing directly over the lower deck at (0, 0)
      { id: 2, x: 0, z: -120, y: 14, neighbors: [3] },
      { id: 3, x: 0, z: 120, y: 14, neighbors: [2] },
      // Straight ramp 0 -> 4 -> 8
      { id: 4, x: 50, z: -100, y: 0, neighbors: [5] },
      { id: 5, x: 50, z: 0, y: 4, neighbors: [4, 6] },
      { id: 6, x: 50, z: 100, y: 8, neighbors: [5] },
    ];
    const edges: CityRoadEdge[] = [
      { a: 0, b: 1, halfWidth: 10, path: true, freeway: true },
      { a: 2, b: 3, halfWidth: 10, path: true, freeway: true },
      { a: 4, b: 5, halfWidth: 8, path: true, freeway: true },
      { a: 5, b: 6, halfWidth: 8, path: true, freeway: true },
    ];
    const { pillars } = bakeRoadDecks(nodes, edges);
    // Upper deck pillars (~14m) must not drop onto the 7m deck band (|z| <= 12)
    const collidingPillars = pillars.filter((p) => p.top > 9 && Math.abs(p.z) < 12 && Math.abs(p.x) < 12);
    expect(collidingPillars).toEqual([]);
    // Node 5 is straight & constant slope, so it needs no horizontal pad/cap
    expect(needsDeckJunctionPad(nodes, nodes[5])).toBe(false);
    // Dead-end elevated node 6 needs a cap
    expect(needsDeckJunctionPad(nodes, nodes[6])).toBe(true);
  });
});

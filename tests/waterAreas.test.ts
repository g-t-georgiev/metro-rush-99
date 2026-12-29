import { describe, expect, test } from 'bun:test';
import type { Level } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { restRideHeight, RaycastVehicle, SpatialHashGrid, StaticCollider, vehicleConfigFromSpec } from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import { createFlatMesh } from '../src/engine/mesh';
import { entityOutlines, pickEntity } from '../src/editor/entityPick';
import { moveEntityTo } from '../src/editor/levelEdits';
import { AreaIndex, areaPolygon, channelPolygons, insidePolygon, triangulate } from '@metro/sim/game/areas';
import { bakeLevel, surfaceAt, waterRespawn } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

/*
 * Water of any shape (real-city support, step 2): seas, lakes and winding
 * rivers as outlines or centre lines, with a bridge wherever a road runs
 * over them, at any angle.
 */

const L: Array<[number, number]> = [
  [0, 0],
  [100, 0],
  [100, 40],
  [40, 40],
  [40, 100],
  [0, 100],
];

describe('areas of any shape', () => {
  test('inside an L-shaped outline, and not in its notch', () => {
    expect(insidePolygon(L, 20, 80)).toBe(true);
    expect(insidePolygon(L, 80, 20)).toBe(true);
    expect(insidePolygon(L, 80, 80)).toBe(false);
    expect(insidePolygon(L, -1, 50)).toBe(false);
  });

  test('triangulates either winding into n-2 triangles that cover the same area', () => {
    const area = (pts: ReadonlyArray<readonly [number, number]>, tri: number[]) => {
      let a = 0;
      for (let t = 0; t < tri.length; t += 3) {
        const [p, q, r] = [pts[tri[t]], pts[tri[t + 1]], pts[tri[t + 2]]];
        a += Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / 2;
      }
      return a;
    };
    for (const poly of [L, [...L].reverse()]) {
      const tri = triangulate(poly);
      expect(tri.length).toBe((poly.length - 2) * 3);
      expect(area(poly, tri)).toBeCloseTo(100 * 40 + 40 * 60);
    }
  });

  test('a flat mesh faces up whichever way its outline winds', () => {
    for (const poly of [L, [...L].reverse()]) {
      const m = createFlatMesh(poly, triangulate(poly), 10);
      for (let t = 0; t < m.indices.length; t += 3) {
        const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]].map((i) => [m.positions[i * 3], m.positions[i * 3 + 2]]);
        // Upward normal: (b - a) × (c - a) has a positive y.
        expect((b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])).toBeGreaterThan(0);
      }
    }
  });

  test('a winding channel covers its centre line and its width, round the bends too', () => {
    const line: Array<[number, number]> = [[0, 0], [0, 100], [80, 160]];
    const index = new AreaIndex(channelPolygons(line, 30).map(areaPolygon));
    expect(index.covers(0, 50)).toBe(true);
    expect(index.covers(14, 50)).toBe(true);
    expect(index.covers(16, 50)).toBe(false);
    // Outside of the bend, where the two stretches' quads leave a gap.
    expect(index.covers(-10, 108)).toBe(true);
    expect(index.covers(40, 130)).toBe(true);
    expect(index.covers(100, 100)).toBe(false);
  });

  test('the stretches of a line over water, merged where they touch', () => {
    const index = new AreaIndex([areaPolygon([[10, -5], [30, -5], [30, 5], [10, 5]]), areaPolygon([[30, -5], [50, -5], [50, 5], [30, 5]]), areaPolygon([[70, -5], [80, -5], [80, 5], [70, 5]])]);
    const spans = index.spansAlong(0, 0, 100, 0);
    expect(spans.length).toBe(2);
    expect(spans[0][0]).toBeCloseTo(0.1);
    expect(spans[0][1]).toBeCloseTo(0.5);
    expect(spans[1][0]).toBeCloseTo(0.7);
    expect(spans[1][1]).toBeCloseTo(0.8);
  });
});

/** The winding river's centre line: between the avenues at x = -120 and x = -30. */
const RIVER_LINE: Array<[number, number]> = [[-75, -330], [-60, -100], [-90, 100], [-75, 330]];
/** A lake in the block between x -210..-120 and z -210..-120, clear of its roads. */
const LAKE: Array<[number, number]> = [[-180, -185], [-150, -188], [-140, -150], [-175, -145]];

/** Midtown's grid with no buildings, a winding river, a lake, and a slanted road across the river. */
function waterLevel(): Level {
  return {
    ...MIDTOWN_LEVEL,
    roads: {
      grid: MIDTOWN_LEVEL.roads.grid,
      paths: [{ points: [[-210, 150], [60, -60]], widthM: 16 }],
    },
    entities: [
      ...MIDTOWN_LEVEL.entities.filter((e) => ['marker', 'river', 'ground', 'bridge', 'drawbridge'].includes(e.kind)),
      { kind: 'water', id: 'winding-river', line: RIVER_LINE, widthM: 30 },
      { kind: 'water', id: 'lake', points: LAKE },
      { kind: 'ground', surface: 'grass', points: [[-200, -200], [-130, -200], [-130, -130], [-200, -130]] },
    ],
  } as Level;
}

describe('a level with water of any shape', () => {
  const bake = bakeLevel(waterLevel(), GAME_CONTENT);
  const diagonal = bake.pathEdges.find((e) => {
    const A = bake.roadGraph.nodes[e.a];
    const B = bake.roadGraph.nodes[e.b];
    return Math.min(A.x, B.x) < -75 && Math.max(A.x, B.x) > -75;
  })!;

  test('water where it lies, road where a road crosses it, grass round the lake', () => {
    expect(surfaceAt(bake, -66, -60, 0)).toBe('water');
    expect(surfaceAt(bake, -160, -165, 0)).toBe('water');
    expect(surfaceAt(bake, -190, -190, 0)).toBe('grass');
    // The grid's street at z = -30 runs over the river on a bridge.
    expect(surfaceAt(bake, -70, -30, 0)).toBe('asphalt');
    // So does the slanted road, wherever it crosses.
    const A = bake.roadGraph.nodes[diagonal.a];
    const B = bake.roadGraph.nodes[diagonal.b];
    const t = (-75 - A.x) / (B.x - A.x);
    expect(surfaceAt(bake, -75, A.z + (B.z - A.z) * t, 0)).toBe('asphalt');
    // The harbour river still works as it did.
    expect(surfaceAt(bake, 192, 0, 0)).toBe('water');
  });

  test('a bridge for every road over the river, turned as its road runs', () => {
    // Six streets and the slanted road; the slanted road meets the street at z = 60 on
    // the river, so both run over it in two stretches, one bridge each.
    expect(bake.waterBridges.length).toBe(9);
    expect(bake.mapLayout.bridgeRoads.length).toBe(9);
    const slanted = bake.waterBridges.find((b) => Math.abs(Math.sin(b.yawRad)) < 0.99)!;
    const A = bake.roadGraph.nodes[diagonal.a];
    const B = bake.roadGraph.nodes[diagonal.b];
    // Along the road: its heading is parallel to the road's.
    expect(Math.abs(-Math.sin(slanted.yawRad) * (B.z - A.z) + Math.cos(slanted.yawRad) * (B.x - A.x))).toBeCloseTo(0, 3);
    for (const b of bake.waterBridges) expect(surfaceAt(bake, b.x, b.z, 0)).toBe('asphalt');
    // The minimap gets the river's pieces, the lake and the park.
    expect(bake.mapLayout.areas.filter((a) => a.kind === 'water').length).toBeGreaterThan(4);
    expect(bake.mapLayout.areas.some((a) => a.kind === 'park')).toBe(true);
  });

  test('the bridge barriers keep a car that steers off the slanted bridge out of the water', () => {
    const slanted = bake.waterBridges.find((b) => Math.abs(Math.sin(b.yawRad)) < 0.99)!;
    const colliders: StaticCollider[] = bake.baseColliders.filter((c) => c.kind === 'ramp' && c.rails);
    const grid = new SpatialHashGrid(36);
    grid.build(colliders);
    const spec = getVehicleArchetype('kestrel_gt');
    // At the near end of the bridge, facing along it (a ramp's yaw faces its car's way).
    const back = slanted.lengthM * 0.4;
    const fx = -Math.sin(slanted.yawRad);
    const fz = -Math.cos(slanted.yawRad);
    const car = new RaycastVehicle(slanted.x - fx * back, restRideHeight(spec), slanted.z - fz * back, slanted.yawRad, vehicleConfigFromSpec(spec));
    const props = new PropGrid([]);
    let wet = 0;
    for (let i = 0; i < 60 * 3; i++) {
      car.step({ throttle: 0.7, brake: 0, steer: 1, handbrake: false }, grid, props, 600, 1 / 60, (x, z) => surfaceAt(bake, x, z, 0));
      if (car.currentSurface === 'water') wet++;
    }
    expect(wet).toBe(0);
  });

  test('a car that goes in is put back on the nearest dry junction, heading away from the water', () => {
    const pose = waterRespawn(bake, -66, -60);
    expect(surfaceAt(bake, pose.x, pose.z, 0)).toBe('asphalt');
    expect(Math.hypot(pose.x + 66, pose.z + 60)).toBeLessThan(80);
    const lake = waterRespawn(bake, -160, -165);
    expect(bake.roadGraph.nodes.some((n) => n.x === lake.x && n.z === lake.z)).toBe(true);
    // The harbour river still sends a car to its bank road.
    expect(waterRespawn(bake, 180, 60)).toEqual({ x: 148, z: 60, yawRad: -Math.PI * 0.5 });
  });

  test('the player splashes into the lake and is towed back to a road', () => {
    const sim = new Simulation({ level: waterLevel(), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.vehicle.reset(-160, 1.2, -165, 0);
    let splashed = false;
    let back = false;
    for (let i = 0; i < 60 * 4 && !back; i++) {
      const ev = sim.step(1 / 60);
      splashed ||= ev.splashed;
      back ||= ev.backOnBank;
    }
    expect(splashed).toBe(true);
    expect(back).toBe(true);
    expect(sim.city.getSurfaceAt(sim.vehicle.position.x, sim.vehicle.position.z)).toBe('asphalt');
  });

  test('traffic crosses the water on its bridges and never ends up in it', () => {
    const sim = new Simulation({ level: waterLevel(), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { ecs } = sim;
    let wet = 0;
    let overWater = 0;
    for (let i = 0; i < 60 * 60; i++) {
      sim.step(1 / 60);
      for (const id of ecs.query(TrafficBrainComponent, KinematicBodyComponent, ActiveComponent)) {
        if (!ecs.requireComponent(id, ActiveComponent).active) continue;
        const p = ecs.requireComponent(id, KinematicBodyComponent).body.position;
        if (bake.water.covers(p.x, p.z)) overWater++;
        if (sim.city.getSurfaceAt(p.x, p.z) === 'water') wet++;
      }
    }
    expect(overWater).toBeGreaterThan(0);
    expect(wet).toBe(0);
  }, 30_000);
});

describe('the editor and water of any shape', () => {
  const doc = waterLevel();
  const outlines = entityOutlines(doc, GAME_CONTENT);
  const lakeIndex = doc.entities.findIndex((e) => e.id === 'lake');
  const riverIndex = doc.entities.findIndex((e) => e.id === 'winding-river');

  test('picks the lake inside its outline, the river along its bends', () => {
    expect(pickEntity(outlines, -160, -165, 1)).toBe(lakeIndex);
    expect(pickEntity(outlines, -66, -60, 1)).toBe(riverIndex);
    expect(pickEntity(outlines, -100, -60, 1)).not.toBe(riverIndex);
  });

  test('moving an outline moves every point', () => {
    const r = moveEntityTo(doc, lakeIndex, LAKE[0][0] + 10, LAKE[0][1]);
    expect(r.ok).toBe(true);
    const moved = r.ok ? r.doc.entities![lakeIndex] : null;
    expect(moved && 'points' in moved ? moved.points : null).toEqual(LAKE.map(([x, z]) => [x + 10, z]));
  });
});

describe('level warnings and water', () => {
  test('a building out on the water, and a mission that starts in it, are flagged', async () => {
    const { levelWarnings } = await import('../src/editor/levelWarnings');
    const level = waterLevel();
    const startId = level.missions[0].start;
    const doc = {
      ...level,
      entities: [
        ...level.entities.map((e) => (e.kind === 'marker' && e.id === startId ? { ...e, at: [-160, 0, -165] as [number, number, number] } : e)),
        { kind: 'building', prefab: 'brick_block', at: [-66, 0, -75], size: [10, 20, 10], yawRad: 0 },
      ],
    } as Level;
    const bake = bakeLevel(doc, GAME_CONTENT);
    const messages = levelWarnings(doc, GAME_CONTENT, bake).map((w) => w.message);
    expect(messages.some((m) => m.endsWith('stands in the water'))).toBe(true);
    expect(messages).toContain(`mission "${level.missions[0].id}" starts in the water`);
  });
});

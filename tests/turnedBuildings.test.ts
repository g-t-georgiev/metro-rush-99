import { describe, expect, test } from 'bun:test';
import { LevelDoc } from '../src/editor/levelEdits';
import { bundledLevelFile, openLevelData } from '../src/editor/levelSource';
import { levelWarnings } from '../src/editor/levelWarnings';
import { vec3 } from '@metro/sim/engine/math';
import {
  AgentPhysicsBody,
  createBoxCollider,
  raycastWorld,
  RaycastVehicle,
  resolveAgentStaticCollision,
  restRideHeight,
  SpatialHashGrid,
  StaticCollider,
  vehicleConfigFromSpec,
} from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import { CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { closeBlockedRoadNodes, lineOfSightClear } from '@metro/sim/game/roadRoute';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';

/*
 * Buildings at any angle (real-city support, step 1): a building turned with
 * its mesh is solid where it stands, for cars, AI bodies, sightlines, the
 * road graph, the minimap and the editor's warnings alike.
 */

const YAW = Math.PI / 6; // 30°

/** A 40 x 20 box at the origin, turned 30°: its long side runs along (cos 30°, -sin 30°). */
const turned = () => createBoxCollider(0, 0, 0, 40, 20, 20, YAW);

describe('turned box colliders', () => {
  test('a whole number of quarter turns stays a plain box (a quarter turn swaps its sides)', () => {
    expect(createBoxCollider(5, 0, 5, 40, 10, 20, 0).turn).toBeUndefined();
    const q = createBoxCollider(5, 0, 5, 40, 10, 20, Math.PI / 2);
    expect(q.turn).toBeUndefined();
    expect(q.max.x - q.min.x).toBeCloseTo(20);
    expect(q.max.z - q.min.z).toBeCloseTo(40);
    expect(turned().turn?.yaw).toBeCloseTo(YAW);
  });

  test('a ray hits the turned face at the right distance, with its normal', () => {
    // Along the box's short axis (local +z is world (sin 30°, cos 30°)), from 30 m out.
    const dir = { x: -Math.sin(YAW), y: 0, z: -Math.cos(YAW) };
    const origin = { x: Math.sin(YAW) * 30, y: 5, z: Math.cos(YAW) * 30 };
    const hit = raycastWorld(origin, dir, 100, [turned()])!;
    expect(hit.distance).toBeCloseTo(20);
    expect(hit.normal.x).toBeCloseTo(Math.sin(YAW));
    expect(hit.normal.z).toBeCloseTo(Math.cos(YAW));
    // A ray through the corner of its axis-aligned bounds, but clear of the box itself, misses.
    const len = Math.hypot(2, 4);
    expect(raycastWorld({ x: 20, y: 5, z: 16 }, { x: 2 / len, y: 0, z: -4 / len }, len, [turned()])).toBeNull();
  });

  test('an AI body is pushed out through the nearest turned face', () => {
    const body: AgentPhysicsBody = { position: vec3.create(Math.sin(YAW) * 10.5, 0.6, Math.cos(YAW) * 10.5), velocity: vec3.create(-Math.sin(YAW) * 5, 0, -Math.cos(YAW) * 5), mass: 1200, radius: 1.6, stunTimer: 0, headingRad: 0 };
    expect(resolveAgentStaticCollision(body, [turned()])).toBe(true);
    const out = body.position.x * Math.sin(YAW) + body.position.z * Math.cos(YAW);
    expect(out).toBeCloseTo(11.6, 3);
    // No speed left into the wall.
    expect(body.velocity.x * Math.sin(YAW) + body.velocity.z * Math.cos(YAW)).toBeCloseTo(0, 6);
  });

  test('sightlines and junctions see the turned footprint, not its bounds', () => {
    const cols: StaticCollider[] = [turned()];
    expect(lineOfSightClear(cols, -30, 0, 30, 0)).toBe(false);
    // Through the corner of the bounds only.
    expect(lineOfSightClear(cols, 20, 16, 22, 12)).toBe(true);
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, neighbors: [1] },
      { id: 1, x: 22, z: 14, neighbors: [0] },
    ];
    expect(closeBlockedRoadNodes(nodes, cols)).toEqual([0]);
  });
});

describe('a car against a turned building', () => {
  test('drives into the wall and stops there, instead of through it', () => {
    const spec = getVehicleArchetype('kestrel_gt');
    const grid = new SpatialHashGrid(36);
    grid.build([turned()]);
    // Heading straight at the long face from 40 m out (heading `YAW` faces (-sin, -cos)).
    const car = new RaycastVehicle(Math.sin(YAW) * 40, restRideHeight(spec), Math.cos(YAW) * 40, YAW, vehicleConfigFromSpec(spec));
    let closest = Infinity;
    for (let i = 0; i < 60 * 5; i++) {
      car.step({ throttle: 1, brake: 0, steer: 0, handbrake: false }, grid, new PropGrid([]), 600, 1 / 60);
      closest = Math.min(closest, car.position.x * Math.sin(YAW) + car.position.z * Math.cos(YAW));
    }
    // The face is 10 m out; the car's nose stops at it.
    expect(closest).toBeGreaterThan(10);
    expect(car.health).toBeLessThan(100);
  });
});

describe('editor warnings at any angle', () => {
  const midtown = () => bundledLevelFile('midtown-classic')!.data as LevelDoc;
  const warnings = (d: LevelDoc) => levelWarnings(d, GAME_CONTENT, openLevelData(d, 'edited.json').bake!);

  test('a turned building across a slanted road is flagged; one beside it is not', () => {
    const doc = midtown();
    const base = {
      ...doc,
      roads: { ...doc.roads, paths: [{ points: [[-75, -75], [-75, 15]] as [number, number][], widthM: 16 }] },
      entities: (doc.entities ?? []).filter((e) => e.kind !== 'building'),
    } as LevelDoc;
    const on = { ...base, entities: [...(base.entities ?? []), { kind: 'building', prefab: 'brick_block', at: [-75, 0, -60], size: [20, 12, 8], yawRad: 0.5 }] } as LevelDoc;
    expect(warnings(on).map((w) => w.message)).toContainEqual(expect.stringMatching(/stands on the road from/));
    const beside = { ...base, entities: [...(base.entities ?? []), { kind: 'building', prefab: 'brick_block', at: [-55, 0, -60], size: [14, 12, 8], yawRad: 0.5 }] } as LevelDoc;
    expect(warnings(beside).filter((w) => /stands on/.test(w.message))).toEqual([]);
  });
});

describe('baking a turned building', () => {
  test('its collider and its minimap footprint turn with it', () => {
    const doc = bundledLevelFile('midtown-classic')!.data as LevelDoc;
    const level = {
      ...doc,
      entities: [...(doc.entities ?? []), { kind: 'building', prefab: 'glass_tower', id: 'leaning', at: [-75, 0, -75], size: [20, 40, 10], yawRad: 0.4 }],
    } as LevelDoc;
    const bake = openLevelData(level, 'turned.json').bake!;
    const box = bake.baseColliders.find((c) => c.kind === 'box' && c.turn && Math.abs(c.turn.cx + 75) < 1e-9 && Math.abs(c.turn.cz + 75) < 1e-9);
    expect(box).toBeDefined();
    expect(box!.kind === 'box' && box!.turn!.yaw).toBeCloseTo(0.4);
    const block = bake.mapLayout.blocks.find((b) => b.kind === 'building' && b.x === -75 && b.z === -75)!;
    expect(block.yawRad).toBeCloseTo(0.4);
  });
});

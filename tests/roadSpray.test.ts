import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent } from '@metro/sim/ecs/components';
import type { AgentPhysicsBody, SurfaceType } from '@metro/sim/engine/physics';
import { MIST_FLOATS, MistPuffs } from '../src/engine/mist';
import { ROAD_SPRAY } from '../src/game/content/roadSpray';
import { RoadSpray } from '../src/game/roadSpray';

const DT = 1 / 60;

function setUp(speedMs: number, { raining = true, surface = 'asphalt' as SurfaceType, x = 0, walker = false } = {}) {
  const world = new ECSWorld();
  const body: AgentPhysicsBody = {
    position: { x, y: 0.6, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    mass: 1200,
    radius: 1.6,
    stunTimer: 0,
    headingRad: 0,
    rideHeight: 0.6,
    ...(walker ? {} : { halfWidth: 0.95, halfLength: 2.2 }),
  };
  const id = world.createEntity();
  world.addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body));
  world.addComponent(id, ActiveComponent, new ActiveComponent());
  const spray = new RoadSpray(ROAD_SPRAY, () => 0.5);
  const place = { eye: { x: 0, z: 0 }, raining, surfaceAt: () => surface };
  /** Drives toward -z for so long; below 0 the same way back. */
  const drive = (sec: number) => {
    for (let i = 0; i < Math.round(Math.abs(sec) * 60); i++) {
      body.position.z -= speedMs * DT * Math.sign(sec);
      spray.step(world, DT * Math.sign(sec), place);
    }
    return spray.puffs.count;
  };
  const zs = () => Array.from({ length: spray.puffs.count }, (_, i) => spray.puffs.data[i * MIST_FLOATS + 2]);
  return { world, body, id, spray, drive, zs, place };
}

describe('spray on wet roads', () => {
  test('a car throws it up in the rain or in water, and more of it when faster', () => {
    const slow = setUp(ROAD_SPRAY.fromMs + 4).drive(1);
    const fast = setUp(ROAD_SPRAY.fullMs).drive(1);
    expect(slow).toBeGreaterThan(0);
    expect(fast).toBeGreaterThan(slow);
    expect(setUp(20, { raining: false, surface: 'water' }).drive(1)).toBeGreaterThan(0);
  });

  test('there is none on a dry road, on grass, at a walk, behind walkers or far from the camera', () => {
    expect(setUp(30, { raining: false }).drive(1)).toBe(0);
    expect(setUp(30, { surface: 'grass' }).drive(1)).toBe(0);
    expect(setUp(ROAD_SPRAY.fromMs - 1).drive(1)).toBe(0);
    expect(setUp(9, { walker: true }).drive(1)).toBe(0);
    expect(setUp(30, { x: ROAD_SPRAY.rangeM + 5 }).drive(1)).toBe(0);
  });

  test('it trails behind the car, and does so while time runs back', () => {
    const { drive, zs, body } = setUp(25);
    drive(1.5);
    const behind = () => zs().every((z) => z > body.position.z);
    expect(behind()).toBe(true);
    drive(-1);
    expect(zs().length).toBeGreaterThan(10);
    expect(behind()).toBe(true);
  });

  test('a car put elsewhere leaves none on the way, and a standing replay keeps what there is', () => {
    const { drive, body, spray, world, place, zs } = setUp(25);
    drive(1);
    const before = zs();
    spray.step(world, 0, place);
    expect(zs()).toEqual(before);
    body.position.z -= 40;
    spray.step(world, DT, place);
    expect(zs().every((z) => z > body.position.z + 30)).toBe(true);
  });

  test('puffs come softly, open up and fade, the same way back', () => {
    const puffs = new MistPuffs({ lifeSec: 1, sizeM: [0.5, 2], opacity: 0.5 }, 4);
    puffs.add(0, 0, 0, 1, 1, 0, 1, 0.3);
    const seen: number[][] = [];
    for (let i = 0; i < 9; i++) {
      puffs.step(0.1);
      seen.push([...puffs.data.slice(0, MIST_FLOATS)]);
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i][3]).toBeGreaterThan(seen[i - 1][3]);
    expect(seen[8][4]).toBeLessThan(0.05);
    for (let i = 7; i >= 0; i--) {
      puffs.step(-0.1);
      for (let k = 0; k < MIST_FLOATS; k++) expect(puffs.data[k]).toBeCloseTo(seen[i][k], 4);
    }
    // The lower edge stays at the road.
    expect(seen[0][1] - seen[0][3] / 2).toBeGreaterThan(-0.05);
    puffs.clear();
    expect(puffs.count).toBe(0);
  });
});

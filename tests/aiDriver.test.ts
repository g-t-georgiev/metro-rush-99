import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem, AgentStaticCollisionSystem } from '@metro/sim/ecs/agentSystems';
import { crossesWater } from '@metro/sim/ecs/aiSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from '@metro/sim/ecs/components';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import {
  AgentPhysicsBody,
  RaycastVehicle,
  restRideHeight,
  SpatialHashGrid,
  StaticBoxCollider,
  vehicleConfigFromSpec,
} from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import type { CityWorld } from '../src/game/cityBuilder';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { angleDiff, cornerSpeed, vehicleHeading } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

/*
 * Play-test (Dec 5): AI cars turned like toy cars, cops rammed unnaturally
 * and drove over the river. AI cars now drive the player's car physics with
 * throttle, brake and steering (src/sim/aiDriver.ts).
 */

const DT = 1 / 60;

function flatCity(colliders: StaticBoxCollider[] = []): CityWorld {
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(colliders);
  return {
    spatialGrid,
    propGrid: new PropGrid([]),
    halfExtent: 600,
    roadGraph: { nodes: [] },
    getSurfaceAt: () => 'asphalt',
    groundHeightAt: () => 0,
    river: undefined,
  } as unknown as CityWorld;
}

function carWorld(colliders: StaticBoxCollider[] = []): ECSWorld {
  const world = new ECSWorld();
  world.setResource(CityResource, new CityResource(flatCity(colliders)));
  world.addFixedSystem(new AgentLocomotionSystem()).addFixedSystem(new AgentStaticCollisionSystem());
  return world;
}

function addCar(world: ECSWorld, x: number, z: number, headingRad = 0): { id: number; kin: KinematicBodyComponent; steer: SteeringComponent } {
  const spec = getVehicleArchetype('kestrel_gt');
  const y = restRideHeight(spec);
  const b: AgentPhysicsBody = { position: vec3.create(x, y, z), velocity: vec3.create(), mass: spec.mass, radius: 1.6, stunTimer: 0, headingRad, rideHeight: y };
  const kin = new KinematicBodyComponent(b, new RaycastVehicle(x, y, z, headingRad, vehicleConfigFromSpec(spec)));
  const steer = new SteeringComponent();
  const id = world.createEntity();
  world.addComponent(id, KinematicBodyComponent, kin).addComponent(id, SteeringComponent, steer).addComponent(id, ActiveComponent, new ActiveComponent(true));
  return { id, kin, steer };
}

describe('aiDriver helpers', () => {
  test('vehicleHeading reads back the yaw a car was put down with', () => {
    for (const yaw of [0, 0.7, -1.2, 2.9, -3]) {
      const car = new RaycastVehicle(0, 0.6, 0, yaw);
      expect(Math.abs(angleDiff(vehicleHeading(car), yaw))).toBeLessThan(1e-6);
    }
  });

  test('sharper corners are taken slower, and a straight needs no slowing', () => {
    expect(cornerSpeed(0.02, 6)).toBe(Infinity);
    expect(cornerSpeed(Math.PI / 2, 6)).toBeLessThan(cornerSpeed(Math.PI / 4, 6));
    expect(cornerSpeed(Math.PI / 2, 10)).toBeGreaterThan(cornerSpeed(Math.PI / 2, 6));
  });

  test('a line across the river is over water; one along the bank is not', () => {
    const river = { getSurfaceAt: (x: number) => (Math.abs(x) < 10 ? ('water' as const) : ('asphalt' as const)) };
    expect(crossesWater(river, -30, 0, 30, 0)).toBe(true);
    expect(crossesWater(river, -30, -50, -30, 50)).toBe(false);
  });
});

describe('AI cars drive the player car physics', () => {
  test('a car accelerates like a car: no speed out of nowhere', () => {
    const world = carWorld();
    const { kin, steer } = addCar(world, 0, 0);
    steer.seek(0, -500, 30, 2.8);
    world.stepFixed(DT, 0);
    // One step after asking for 30 m/s it is barely rolling (the old bodies were at 3 m/s already).
    expect(Math.hypot(kin.body.velocity.x, kin.body.velocity.z)).toBeLessThan(0.5);
    for (let i = 1; i < 60 * 6; i++) world.stepFixed(DT, i * DT);
    expect(-kin.body.velocity.z).toBeGreaterThan(20);
  });

  test('a turn onto a cross street is a smooth arc, braked for in time', () => {
    const world = carWorld();
    const { kin, steer } = addCar(world, 0, 120);
    let maxYawRate = 0;
    let speedAtCorner = Infinity;
    let prevHeading = kin.body.headingRad;
    let reachedCorner = false;
    for (let i = 0; i < 60 * 20; i++) {
      // Up the street to the junction at (0, 0), then left along the cross street (-x).
      const p = kin.body.position;
      if (!reachedCorner && Math.hypot(p.x, p.z) < 10) {
        reachedCorner = true;
        speedAtCorner = Math.hypot(kin.body.velocity.x, kin.body.velocity.z);
      }
      if (reachedCorner) steer.seek(-200, 0, 16, 2.8);
      else {
        steer.seek(0, 0, 16, 2.8);
        steer.then(-20, 0);
      }
      world.stepFixed(DT, i * DT);
      const rate = Math.abs(angleDiff(prevHeading, kin.body.headingRad)) / DT;
      maxYawRate = Math.max(maxYawRate, rate);
      prevHeading = kin.body.headingRad;
    }
    expect(reachedCorner).toBe(true);
    // Slowed from 16 m/s to corner speed before turning in.
    expect(speedAtCorner).toBeLessThan(cornerSpeed(Math.PI / 2, 6.5) + 2);
    // A car's yaw rate, not an instant pivot (the old bodies snapped round at up to 11 rad/s).
    expect(maxYawRate).toBeLessThan(2.5);
    // And it ended up heading down the cross street, near its line.
    expect(Math.abs(angleDiff(kin.body.headingRad, Math.PI / 2))).toBeLessThan(0.15);
    expect(Math.abs(kin.body.position.z)).toBeLessThan(4);
  });

  test('a car nose-first against a wall backs out on reverse gear, at a sane speed', () => {
    // Wall across the way, the target behind it: nothing to do but back off and try another line.
    const world = carWorld([{ kind: 'box', min: { x: -12, y: 0, z: -24 }, max: { x: 12, y: 20, z: -20 } }]);
    const { kin, steer } = addCar(world, 0, -17.6, 0);
    let fastestBack = 0;
    let furthest = 0;
    for (let i = 0; i < 60 * 4; i++) {
      steer.seek(3, -60, 12, 2.8);
      world.stepFixed(DT, i * DT);
      fastestBack = Math.max(fastestBack, -kin.vehicle!.forwardSpeedMs);
      furthest = Math.max(furthest, kin.body.position.z + 17.6);
    }
    // It went into reverse like the player's car does (brake held at a stop), and backed well off.
    expect(fastestBack).toBeGreaterThan(2);
    expect(fastestBack).toBeLessThan(7);
    expect(furthest).toBeGreaterThan(4);
  });

  test('a body moved on purpose (respawn, roadblock, grid) takes its car with it', () => {
    const world = carWorld();
    const { kin, steer } = addCar(world, 0, 0);
    steer.seek(0, -100, 10, 2.8);
    for (let i = 0; i < 30; i++) world.stepFixed(DT, i * DT);
    kin.body.position.x = 50;
    kin.body.position.z = 50;
    kin.body.headingRad = 1.2;
    vec3.set(kin.body.velocity, 0, 0, 0);
    steer.stop();
    world.stepFixed(DT, 1);
    expect(Math.hypot(kin.vehicle!.position.x - 50, kin.vehicle!.position.z - 50)).toBeLessThan(0.2);
    expect(Math.abs(angleDiff(kin.body.headingRad, 1.2))).toBeLessThan(0.02);
  });
});

describe('AI cars in Midtown', () => {
  test('traffic keeps to the road and turns like cars; cops never end up in the river', () => {
    const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { ecs } = sim;
    const prev = new Map<number, { x: number; z: number; h: number }>();
    let trafficSamples = 0;
    let offRoad = 0;
    let water = 0;
    let maxSideways = 0;
    for (let i = 0; i < 60 * 60; i++) {
      sim.step(DT);
      for (const id of ecs.query(KinematicBodyComponent, ActiveComponent)) {
        if (!ecs.requireComponent(id, ActiveComponent).active) continue;
        const isTraffic = ecs.hasComponent(id, TrafficBrainComponent);
        if (!isTraffic && !ecs.hasComponent(id, PoliceBrainComponent) && !ecs.hasComponent(id, RivalBrainComponent)) continue;
        const b = ecs.requireComponent(id, KinematicBodyComponent).body;
        const surface = sim.city.getSurfaceAt(b.position.x, b.position.z);
        if (surface === 'water' && b.position.y < 0.9) water++;
        const p = prev.get(id);
        prev.set(id, { x: b.position.x, z: b.position.z, h: b.headingRad });
        if (!isTraffic) continue;
        trafficSamples++;
        if (surface !== 'asphalt') offRoad++;
        const speed = Math.hypot(b.velocity.x, b.velocity.z);
        if (p && speed > 8 && Math.hypot(b.position.x - p.x, b.position.z - p.z) < 3) {
          maxSideways = Math.max(maxSideways, (Math.abs(angleDiff(p.h, b.headingRad)) / DT) * speed);
        }
      }
    }
    expect(trafficSamples).toBeGreaterThan(0);
    expect(offRoad / trafficSamples).toBeLessThan(0.04);
    expect(water).toBe(0);
    // Cornering force a car can make (the old bodies reached 48 m/s², about 5 g).
    expect(maxSideways).toBeLessThan(20);
  }, 30_000);
});

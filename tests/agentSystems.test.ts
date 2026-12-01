import { describe, expect, test } from 'bun:test';
import { ECSWorld, System } from '@metro/shared';
import {
  AgentLocomotionSystem,
  AgentPlayerCollisionSystem,
  AgentStaticCollisionSystem,
} from '../src/ecs/agentSystems';
import { PolicePursuitSystem } from '../src/ecs/aiSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
} from '../src/ecs/components';
import { AgentImpactEvent } from '../src/ecs/events';
import { CityResource } from '../src/ecs/resources';
import { vec3 } from '../src/engine/math';
import {
  AgentPhysicsBody,
  RaycastVehicle,
  resolveAgentStaticCollision,
  SpatialHashGrid,
  StaticBoxCollider,
} from '../src/engine/physics';
import type { CityWorld } from '../src/game/cityBuilder';
import { getVehicleArchetype } from '../src/game/vehicles';

const DT = 1 / 60;

function body(x: number, z: number, radius = 1.7): AgentPhysicsBody {
  return { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius, stunTimer: 0, headingRad: 0 };
}

function box(minX: number, minZ: number, maxX: number, maxZ: number, height = 20): StaticBoxCollider {
  return { kind: 'box', min: { x: minX, y: 0, z: minZ }, max: { x: maxX, y: height, z: maxZ } };
}

function fakeCity(colliders: StaticBoxCollider[]): CityWorld {
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(colliders);
  return { spatialGrid, halfExtent: 400, roadGraph: { nodes: [], loopWaypoints: [] } } as unknown as CityWorld;
}

function addPlayer(world: ECSWorld, x: number, z: number): RaycastVehicle {
  const car = new RaycastVehicle(x, 0.85, z, 0);
  car.applyArchetype(getVehicleArchetype('kestrel_gt'));
  const stub = {} as never;
  const id = world.createEntity();
  world.addComponent(
    id,
    PlayerVehicleComponent,
    new PlayerVehicleComponent(car, stub, [stub, stub, stub, stub], stub, [stub, stub, stub, stub], stub, stub, stub),
  );
  return car;
}

function addAgent(world: ECSWorld, b: AgentPhysicsBody): number {
  const id = world.createEntity();
  world
    .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(b))
    .addComponent(id, SteeringComponent, new SteeringComponent())
    .addComponent(id, ActiveComponent, new ActiveComponent(true));
  return id;
}

describe('resolveAgentStaticCollision', () => {
  test('pushes a body out of a building and stops it driving into the wall', () => {
    const b = body(-0.5, 5); // overlapping the west face of the box
    b.velocity.x = 10;
    expect(resolveAgentStaticCollision(b, [box(0, 0, 10, 10)])).toBe(true);
    expect(b.position.x).toBeCloseTo(-1.7, 5);
    expect(b.velocity.x).toBeCloseTo(0, 5);
  });

  test('a body whose centre ended up inside leaves through the nearest face', () => {
    const b = body(9, 5);
    resolveAgentStaticCollision(b, [box(0, 0, 10, 10)]);
    expect(b.position.x).toBeCloseTo(11.7, 5);
  });

  test('low boxes such as curbs and the bridge deck do not block', () => {
    const b = body(5, 5);
    expect(resolveAgentStaticCollision(b, [box(0, 0, 10, 10, 0.6)])).toBe(false);
    expect(b.position.x).toBe(5);
  });
});

describe('agent locomotion + collision phase', () => {
  test('an agent told to drive through a building never ends up inside it (audit: AI drives through buildings)', () => {
    const building = box(-10, -40, 10, -20);
    const world = new ECSWorld();
    world.setResource(CityResource, new CityResource(fakeCity([building])));
    world.addFixedSystem(new AgentLocomotionSystem()).addFixedSystem(new AgentStaticCollisionSystem());

    const b = body(0, 0);
    const id = addAgent(world, b);
    // Target straight through the middle of the block, at rival speed.
    world.requireComponent(id, SteeringComponent).seek(0, -80, 40, 3.6);

    for (let i = 0; i < 600; i++) {
      world.stepFixed(DT, i * DT);
      const centreInside =
        b.position.x > building.min.x && b.position.x < building.max.x && b.position.z > building.min.z && b.position.z < building.max.z;
      expect(centreInside).toBe(false);
    }
  });

  test('a body with no target coasts to a stop', () => {
    const world = new ECSWorld();
    world.addFixedSystem(new AgentLocomotionSystem());
    const b = body(0, 0);
    b.velocity.x = 20;
    addAgent(world, b);
    for (let i = 0; i < 180; i++) world.stepFixed(DT, i * DT);
    expect(Math.abs(b.velocity.x)).toBeLessThan(0.2);
  });

  test('inactive agents are left alone', () => {
    const world = new ECSWorld();
    world.addFixedSystem(new AgentLocomotionSystem());
    const b = body(0, 0);
    const id = addAgent(world, b);
    world.requireComponent(id, ActiveComponent).active = false;
    world.requireComponent(id, SteeringComponent).seek(0, -50, 20, 3);
    for (let i = 0; i < 60; i++) world.stepFixed(DT, i * DT);
    expect(b.position.z).toBe(0);
  });
});

describe('player impacts', () => {
  test('a hit on an AI body sends AgentImpactEvent for that entity', () => {
    const world = new ECSWorld();
    const player = addPlayer(world, 0, 0);
    player.velocity.z = -15;
    const b = body(0, -2.5);
    const id = addAgent(world, b);
    const seen: AgentImpactEvent[] = [];
    world.addFixedSystem(new AgentPlayerCollisionSystem());
    world.addFixedSystem(
      new (class extends System {
        public readonly name = 'ImpactProbe';
        public override readonly phase = 'gameplay';
        public update(w: ECSWorld): void {
          seen.push(...w.events.read(AgentImpactEvent));
        }
      })(),
    );
    world.stepFixed(DT, 0);
    expect(seen).toHaveLength(1);
    expect(seen[0].entity).toBe(id);
    expect(seen[0].impactSpeed).toBeGreaterThan(10);
  });

  test('a cop that was rammed last step starts chasing', () => {
    const world = new ECSWorld();
    world.setResource(CityResource, new CityResource(fakeCity([])));
    addPlayer(world, 100, 100);
    const id = addAgent(world, body(0, 0));
    world
      .addComponent(id, PoliceBrainComponent, new PoliceBrainComponent())
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 0));
    world.addFixedSystem(new PolicePursuitSystem());

    world.events.send(AgentImpactEvent, new AgentImpactEvent(id, 8));
    world.events.swap(); // the impact happened in the previous step
    world.stepFixed(DT, 0);
    expect(world.requireComponent(id, PoliceBrainComponent).chasing).toBe(true);
  });
});

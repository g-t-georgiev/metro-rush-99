import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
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
import { AgentPhysicsBody, RaycastVehicle, SpatialHashGrid } from '../src/engine/physics';
import {
  buildRoadNodes,
  CityWorld,
  MIDTOWN_AVENUES_X,
  MIDTOWN_STREETS_Z,
} from '../src/game/cityBuilder';
import { distancePastRoadblock, pickRoadblockSite, roadblockSlots } from '../src/game/policeTactics';
import { getVehicleArchetype } from '../src/game/vehicles';

const DT = 1 / 60;
const nodes = buildRoadNodes(MIDTOWN_AVENUES_X, MIDTOWN_STREETS_Z);

describe('roadblock placement', () => {
  test('goes up just short of the next junction ahead on the same street', () => {
    // Heading east along z=-120 from x=-200: junctions at -120 (80 m, too close) and -30 (170 m).
    const site = pickRoadblockSite(nodes, -200, -120, 30, 0.5);
    expect(site).not.toBeNull();
    expect(site!.z).toBe(-120);
    expect(site!.x).toBe(-30 - 18);
    expect([site!.dirX, site!.dirZ]).toEqual([1, 0]);
  });

  test('none when the player is off the street grid or nothing lies ahead', () => {
    expect(pickRoadblockSite(nodes, -165, -75, 30, 0)).toBeNull(); // mid-block
    expect(pickRoadblockSite(nodes, 250, -120, 30, 0)).toBeNull(); // heading off the map
    expect(pickRoadblockSite(nodes, 0, -120, 0, 0)).toBeNull(); // standing still
  });

  test('two cars park broadside across the road, either side of the centre line', () => {
    const site = { x: 0, z: 0, dirX: 1, dirZ: 0 };
    const [a, b] = roadblockSlots(site, 2);
    expect(a.x).toBeCloseTo(0);
    expect(b.x).toBeCloseTo(0);
    expect(Math.abs(a.z - b.z)).toBeCloseTo(9.2);
    // Facing across the street: forward (-sin h, -cos h) is perpendicular to travel.
    expect(-Math.sin(a.headingRad) * site.dirX + -Math.cos(a.headingRad) * site.dirZ).toBeCloseTo(0);
  });

  test('distance past a roadblock', () => {
    const site = { x: 100, z: 0, dirX: 1, dirZ: 0 };
    expect(distancePastRoadblock(site, 60, 3)).toBe(-40);
    expect(distancePastRoadblock(site, 150, -2)).toBe(50);
  });
});

function setup() {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build([]);
  world.setResource(
    CityResource,
    new CityResource({ spatialGrid, roadGraph: { nodes, loopWaypoints: [] } } as unknown as CityWorld),
  );
  const player = new RaycastVehicle(-200, 0.85, -120, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  const stub = {} as never;
  world.addComponent(
    world.createEntity(),
    PlayerVehicleComponent,
    new PlayerVehicleComponent(player, stub, [stub, stub, stub, stub], stub, [stub, stub, stub, stub], stub, stub, stub),
  );
  const police = new PolicePursuitSystem();
  police.density = 1;
  world.addFixedSystem(police);
  const addCop = (x: number, z: number): number => {
    const b: AgentPhysicsBody = { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
    const id = world.createEntity();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(b))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, PoliceBrainComponent, new PoliceBrainComponent());
    return id;
  };
  return { world, player, police, addCop };
}

const chase = (world: ECSWorld, id: number) => {
  const brain = world.requireComponent(id, PoliceBrainComponent);
  brain.chasing = true;
  brain.heatTimer = 10;
};

describe('ramming', () => {
  test('a chasing cop close behind lunges at the player faster than it chases', () => {
    const { world, addCop } = setup();
    const far = addCop(-200, -40); // 80 m away
    const near = addCop(-200, -108); // 12 m away
    chase(world, far);
    chase(world, near);
    world.stepFixed(DT, 0);
    const farSteer = world.requireComponent(far, SteeringComponent);
    const nearSteer = world.requireComponent(near, SteeringComponent);
    expect(nearSteer.targetSpeed).toBeGreaterThan(farSteer.targetSpeed);
    expect(nearSteer.turnRate).toBeGreaterThan(farSteer.turnRate);
  });

  test('after a ram it backs off for a moment, then comes again', () => {
    const { world, addCop } = setup();
    const id = addCop(-200, -108);
    chase(world, id);
    world.stepFixed(DT, 0);
    const lunge = world.requireComponent(id, SteeringComponent).targetSpeed;

    world.events.send(AgentImpactEvent, new AgentImpactEvent(id, 9));
    world.events.swap();
    world.stepFixed(DT, DT);
    expect(world.requireComponent(id, SteeringComponent).targetSpeed).toBeLessThan(lunge * 0.6);

    for (let i = 0; i < 90; i++) world.stepFixed(DT, DT * (i + 2));
    expect(world.requireComponent(id, SteeringComponent).targetSpeed).toBe(lunge);
  });
});

describe('roadblocks during a chase', () => {
  test('two out-of-sight patrol cars block the street ahead, then stand down once passed', () => {
    const { world, player, police, addCop } = setup();
    const chaser = addCop(-215, -120);
    const patrolA = addCop(150, 240); // far away: can be called in
    const patrolB = addCop(-210, 240);
    const nearby = addCop(-190, -100); // too close to the player to vanish
    chase(world, chaser);
    vec3.set(player.velocity, 30, 0, 0); // fleeing east at 108 km/h

    // The first step sees the chase; the roadblock follows once the warm-up cooldown passes.
    for (let i = 0; i < 60 * 5; i++) world.stepFixed(DT, i * DT);
    const block = police.roadblock;
    expect(block).not.toBeNull();
    expect(block!.cops.sort()).toEqual([patrolA, patrolB].sort());
    expect(world.requireComponent(nearby, PoliceBrainComponent).roadblock).toBe(false);
    for (const id of block!.cops) {
      const b = world.requireComponent(id, KinematicBodyComponent).body;
      expect(b.position.z).toBeCloseTo(-120 + (b.position.z > -120 ? 4.6 : -4.6));
      expect(world.requireComponent(id, SteeringComponent).hasTarget).toBe(false);
    }

    // Player blasts through and keeps going.
    vec3.set(player.position, block!.site.x + 60, 0.85, -120);
    world.stepFixed(DT, 10);
    expect(police.roadblock).toBeNull();
    expect(world.requireComponent(patrolA, PoliceBrainComponent).roadblock).toBe(false);
  });

  test('ramming a roadblock car puts it on the chase', () => {
    const { world, player, police, addCop } = setup();
    const chaser = addCop(-215, -120);
    const a = addCop(150, 240);
    addCop(-210, 240);
    chase(world, chaser);
    vec3.set(player.velocity, 30, 0, 0);
    for (let i = 0; i < 60 * 5; i++) world.stepFixed(DT, i * DT);
    expect(police.roadblock).not.toBeNull();

    world.events.send(AgentImpactEvent, new AgentImpactEvent(a, 12));
    world.events.swap();
    world.stepFixed(DT, 6);
    const brain = world.requireComponent(a, PoliceBrainComponent);
    expect(brain.roadblock).toBe(false);
    expect(brain.chasing).toBe(true);
  });
});

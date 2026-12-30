import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem, AgentStaticCollisionSystem } from '@metro/sim/ecs/agentSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PoliceBrainComponent,
  SteeringComponent,
} from '@metro/sim/ecs/components';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, SpatialHashGrid, StaticBoxCollider } from '@metro/sim/engine/physics';
import type { CityWorld } from '../src/game/cityBuilder';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { lineOfSightClear } from '@metro/sim/game/roadRoute';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';
import { CHASING } from './policeJobs';

/* Bug report: "The police cars tend to get stuck into buildings." */

const DT = 1 / 60;

function box(minX: number, minZ: number, maxX: number, maxZ: number, height = 20): StaticBoxCollider {
  return { kind: 'box', min: { x: minX, y: 0, z: minZ }, max: { x: maxX, y: height, z: maxZ } };
}

function body(x: number, z: number, headingRad = 0): AgentPhysicsBody {
  return { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad };
}

function wallWorld(colliders: StaticBoxCollider[], halfExtent = 400): ECSWorld {
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(colliders);
  const city = { spatialGrid, halfExtent, roadGraph: { nodes: [] } } as unknown as CityWorld;
  const world = new ECSWorld();
  world.setResource(CityResource, new CityResource(city));
  world.addFixedSystem(new AgentLocomotionSystem()).addFixedSystem(new AgentStaticCollisionSystem());
  return world;
}

function addAgent(world: ECSWorld, b: AgentPhysicsBody): number {
  const id = world.createEntity();
  world
    .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(b))
    .addComponent(id, SteeringComponent, new SteeringComponent())
    .addComponent(id, ActiveComponent, new ActiveComponent(true));
  return id;
}

describe('lineOfSightClear', () => {
  const block = box(-10, -10, 10, 10);
  test('a building on the line blocks it; one beside it does not', () => {
    expect(lineOfSightClear([block], -30, 0, 30, 0)).toBe(false);
    expect(lineOfSightClear([block], -30, 15, 30, 15)).toBe(true);
    expect(lineOfSightClear([block], -30, -30, 30, 30)).toBe(false);
    expect(lineOfSightClear([block], -30, 0, -15, 0)).toBe(true);
  });
  test('curbs and other low boxes do not block it', () => {
    expect(lineOfSightClear([box(-10, -10, 10, 10, 0.3)], -30, 0, 30, 0)).toBe(true);
  });
});

describe('AI bodies do not stay pinned against walls', () => {
  test('the wall whisker turns the nose off a wall, not square into it', () => {
    // Wall across the road ahead; the target is beyond it, slightly to one side.
    const world = wallWorld([box(-40, -24, 40, -20)]);
    const b = body(0, -10, 0.2);
    const id = addAgent(world, b);
    world.requireComponent(id, SteeringComponent).seek(-3, -80, 16, 2.6);
    for (let i = 0; i < 45; i++) world.stepFixed(DT, i * DT);
    // Before the fix the whisker swung it back to head-on (heading 0).
    expect(Math.abs(b.headingRad)).toBeGreaterThan(0.5);
  });

  test('a car pinned nose-first against a building backs out and gets moving again', () => {
    // Target straight behind a wide building: the whisker alone cannot help.
    const world = wallWorld([box(-60, -24, 60, -20)]);
    const b = body(0, -18.2, 0);
    const id = addAgent(world, b);
    world.requireComponent(id, SteeringComponent).seek(0, -80, 16, 2.6);
    const kin = world.requireComponent(id, KinematicBodyComponent);
    let reversed = false;
    let furthest = 0;
    for (let i = 0; i < 180; i++) {
      world.stepFixed(DT, i * DT);
      if (kin.reverseSec > 0) reversed = true;
      furthest = Math.max(furthest, Math.hypot(b.position.x, b.position.z + 18.2));
    }
    expect(reversed).toBe(true);
    // It backed well off the wall rather than idling against it.
    expect(furthest).toBeGreaterThan(5);
  });

  test('pressing on the city edge counts as pinned too', () => {
    const world = wallWorld([], 100);
    const b = body(0, -90, 0);
    const id = addAgent(world, b);
    world.requireComponent(id, SteeringComponent).seek(0, -400, 16, 2.6);
    for (let i = 0; i < 60; i++) world.stepFixed(DT, i * DT);
    expect(Math.hypot(b.velocity.x, b.velocity.z)).toBeLessThan(1.5);
    let reversed = false;
    for (let i = 0; i < 90; i++) {
      world.stepFixed(DT, i * DT);
      if (world.requireComponent(id, KinematicBodyComponent).reverseSec > 0) reversed = true;
    }
    expect(reversed).toBe(true);
  });

  test('a car waiting with no speed asked of it never reverses', () => {
    const world = wallWorld([box(-60, -24, 60, -20)]);
    const b = body(0, -18.2, 0);
    const id = addAgent(world, b);
    world.requireComponent(id, SteeringComponent).seek(0, -80, 0, 2.6);
    for (let i = 0; i < 180; i++) {
      world.stepFixed(DT, i * DT);
      expect(world.requireComponent(id, KinematicBodyComponent).reverseSec).toBe(0);
    }
  });
});

describe('police chase in Midtown', () => {
  /** A minute of chase from the `start`th junction: how long cops were after the player, and how much of that they stood still far off. */
  const chase = (start: number) => {
    const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const graph = sim.city.roadGraph;
    const open = graph.nodes.filter((n) => n.neighbors.length > 0);
    // The player drives a fixed loop of streets at 24 m/s (held on the road, so the test only measures the cops).
    let from = open[start % open.length];
    let to = graph.nodes[from.neighbors[0]];
    let t = 0;
    let turn = 0;
    let copSteps = 0;
    let pinnedSteps = 0;
    const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
    for (let i = 0; i < 60 / DT; i++) {
      t += (24 * DT) / (Math.hypot(to.x - from.x, to.z - from.z) || 1);
      if (t >= 1) {
        const prev = from;
        from = to;
        const options = from.neighbors.filter((n) => n !== prev.id);
        to = graph.nodes[options.length > 0 ? options[turn++ % options.length] : from.neighbors[0]];
        t = 0;
      }
      const x = from.x + (to.x - from.x) * t;
      const z = from.z + (to.z - from.z) * t;
      sim.holdAt({ x, y: 0.6, z, yawRad: Math.atan2(-(to.x - from.x), -(to.z - from.z)) });
      // Held in place it reads as parked, and cops wait round a parked car: it is driving.
      const len = Math.hypot(to.x - from.x, to.z - from.z) || 1;
      Object.assign(sim.vehicle.velocity, { x: ((to.x - from.x) / len) * 24, y: 0, z: ((to.z - from.z) / len) * 24 });
      for (const id of cops) {
        const brain = sim.ecs.requireComponent(id, PoliceBrainComponent);
        // Only cops in chase range: past 175 m the game calls a chase off, and forcing it
        // back on every step left those cops circling their nearest junction.
        const cop = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
        if (!brain.roadblock && Math.hypot(cop.x - x, cop.z - z) < 170) {
          Object.assign(brain, CHASING);
          brain.heatTimer = 10;
        }
      }
      sim.step(DT);
      if (i < 120) continue;
      for (const id of cops) {
        if (!sim.ecs.requireComponent(id, ActiveComponent).active) continue;
        const brain = sim.ecs.requireComponent(id, PoliceBrainComponent);
        // Patrolling cops wait at red lights and queue in traffic; only the chase is measured.
        if (brain.roadblock || !brain.chasing) continue;
        const b = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
        copSteps++;
        const far = Math.hypot(b.position.x - x, b.position.z - z) > 25;
        if (far && b.stunTimer <= 0 && Math.hypot(b.velocity.x, b.velocity.z) < 3) pinnedSteps++;
      }
    }
    return { copSteps, pinnedSteps };
  };

  test('chasing cops follow the roads instead of parking against buildings', () => {
    let copSteps = 0;
    let pinnedSteps = 0;
    // From many places, counted together: in a few chases the odd cop that is rammed and has to turn round would
    // decide it. One place alone gives anything from 0.4 to 7.5%, and five of them 2.5 to 5.3%.
    for (const start of [0, 7, 14, 21, 28, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13]) {
      const run = chase(start);
      expect(run.copSteps).toBeGreaterThan(0);
      copSteps += run.copSteps;
      pinnedSteps += run.pinnedSteps;
    }
    // Before the fix cops spent 60-80% of a chase like this stopped against a wall.
    expect(pinnedSteps / copSteps).toBeLessThan(0.05);
  }, 120_000);
});

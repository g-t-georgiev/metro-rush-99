import { describe, expect, test } from 'bun:test';
import { ContentFormat } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import { TrafficAISystem } from '@metro/sim/ecs/aiSystems';
import { PolicePursuitSystem } from '@metro/sim/ecs/police/policePursuitSystem';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from '@metro/sim/ecs/components';
import { HonkEvent } from '@metro/sim/ecs/events';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, createBoxCollider, RaycastVehicle, SpatialHashGrid, StaticCollider } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import {
  assignPursuitRoles,
  computeHeatLevel,
  flankInterceptPoint,
  pickSpacedPatrolNode,
} from '@metro/sim/game/policeTactics';
import {
  IntersectionReservationTable,
  RESERVATION_TTL_SEC,
  turnSignalForAngle,
} from '@metro/sim/game/trafficRules';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { openBundledLevel } from '../src/editor/levelSource';
import { auditLevelGeometry } from '../src/editor/levelWarnings';
import { AgentVisualSyncSystem } from '../src/ecs/agentVisualSystems';
import { RenderableComponent } from '../src/ecs/presentationComponents';
import type { RenderItem } from '../src/engine/renderer';
import { CHASING, ON_PATROL } from './policeJobs';

function makeWorld(nodes: CityRoadNode[], colliders: StaticCollider[] = [], vehicleId: 'kestrel_gt' | 'interceptor_gt' = 'kestrel_gt') {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(colliders);
  world.setResource(
    CityResource,
    new CityResource({
      spatialGrid,
      staticColliders: colliders,
      roadGraph: { nodes },
      halfExtent: 900,
    } as unknown as CityWorld),
  );
  const player = new RaycastVehicle(0, 0.7, 0, 0);
  player.applyArchetype(getVehicleArchetype(vehicleId));
  world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));
  return { world, player };
}

function addCop(world: ECSWorld, x: number, z: number, cur = 0, tgt = 1) {
  const body: AgentPhysicsBody = {
    position: vec3.create(x, 0.7, z),
    velocity: vec3.create(),
    mass: 1650,
    radius: 1.8,
    stunTimer: 0,
    headingRad: 0,
  };
  const id = world.createEntity();
  const brain = new PoliceBrainComponent();
  world
    .addComponent(id, PoliceBrainComponent, brain)
    .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(cur, tgt))
    .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body))
    .addComponent(id, SteeringComponent, new SteeringComponent())
    .addComponent(id, ActiveComponent, new ActiveComponent(true));
  return { id, brain, body, steer: world.requireComponent(id, SteeringComponent) };
}

describe('Step 3 — perimeter ring roads & highway loop exits', () => {
  for (const id of ['midtown', 'chicago'] as const) {
    test(`${id}: expanded perimeter ring has 4 exits, zero steep grades, zero low clearances, zero missing rails`, () => {
      const opened = openBundledLevel(id);
      expect(opened.bake).toBeDefined();
      const bake = opened.bake!;
      const sides = new Set(bake.edgeExits.map((e) => e.side));
      expect(sides).toEqual(new Set(['north', 'south', 'east', 'west']));

      const audit = auditLevelGeometry(bake, bake.halfExtent);
      expect(audit.steepEdges.length).toBe(0);
      expect(audit.clearanceConflicts.length).toBe(0);
      expect(audit.missingRailColliders).toBe(0);
    }, 15_000);
  }
});

describe('Step 4 — turn-signal blinkers & per-lane intersection reservations', () => {
  test('turnSignalForAngle returns right (1), left (-1), and straight (0)', () => {
    const cur = { x: 0, z: 50 };
    const tgt = { x: 0, z: 0 };
    expect(turnSignalForAngle(cur, tgt, { x: 50, z: 0 })).toBe(1);
    expect(turnSignalForAngle(cur, tgt, { x: -50, z: 0 })).toBe(-1);
    expect(turnSignalForAngle(cur, tgt, { x: 0, z: -50 })).toBe(0);
  });

  test('IntersectionReservationTable allows same axis, blocks conflicting axis, and expires by TTL', () => {
    const table = new IntersectionReservationTable();
    expect(table.reserve(7, 10, 'ns', 42, 1.0)).toBe(true);
    // Same axis shares intersection.
    expect(table.reserve(7, 11, 'ns', -42, 1.2)).toBe(true);
    // Conflicting perpendicular axis is held.
    expect(table.reserve(7, 20, 'ew', 42, 1.3)).toBe(false);
    // Releasing owner 10 alone keeps 11 active so EW still waits.
    table.release(10, 7);
    expect(table.canEnter(7, 20, 'ew', 1.4)).toBe(false);
    // After TTL expires, EW enters cleanly (anti-deadlock).
    table.prune(1.2 + RESERVATION_TTL_SEC + 0.1);
    expect(table.reserve(7, 20, 'ew', 42, 1.2 + RESERVATION_TTL_SEC + 0.1)).toBe(true);
  });

  test('TrafficAISystem drives signalDir and AgentVisualSyncSystem flashes signalState', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 120, y: 0, neighbors: [1] },
      { id: 1, x: 0, z: -120, y: 0, neighbors: [0] },
    ];
    const { world, player } = makeWorld(nodes);
    const traffic = new TrafficAISystem();
    traffic.density = 1;
    world.addFixedSystem(traffic);

    const body: AgentPhysicsBody = {
      position: vec3.create(4.2, 0.7, 10),
      velocity: vec3.create(),
      mass: 1400,
      radius: 1.7,
      stunTimer: 0,
      headingRad: 0,
    };
    const id = world.createEntity();
    const brain = new TrafficBrainComponent('buggy98', 15);
    const fakeItem = {
      worldMatrix: new Float32Array(16),
      boundingCenter: vec3.create(),
      tint: [1, 1, 1, 1],
    } as unknown as RenderItem;
    world
      .addComponent(id, TrafficBrainComponent, brain)
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1, 4.2))
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RenderableComponent, new RenderableComponent([fakeItem]));

    vec3.set(player.position, 4.2, 0.7, 24);
    world.events.send(HonkEvent, new HonkEvent(-1, 4.2, 24, 1.12, 0.7));
    world.stepFixed(1 / 60, 0);
    expect(brain.signalDir).toBe(1); // pulling right onto clear shoulder/apron

    const vis = new AgentVisualSyncSystem();
    vis.update(world, { dt: 1 / 60, alpha: 1, elapsedTime: 0.0 }); // blink ON
    expect(fakeItem.signalState).toBe(1);
    vis.update(world, { dt: 1 / 60, alpha: 1, elapsedTime: 0.25 }); // blink OFF
    expect(fakeItem.signalState).toBe(0);

    // When both curb and shoulder are blocked, hazards (2) turn on.
    const barrier = createBoxCollider(6.8, 0, 10, 1.4, 1.2, 20);
    const blocked = makeWorld(nodes, [barrier]);
    const t2 = new TrafficAISystem();
    t2.density = 1;
    blocked.world.addFixedSystem(t2);
    const b2 = new TrafficBrainComponent('buggy98', 15);
    const e2 = blocked.world.createEntity();
    blocked.world
      .addComponent(e2, TrafficBrainComponent, b2)
      .addComponent(e2, RouteFollowerComponent, new RouteFollowerComponent(0, 1, 4.2))
      .addComponent(e2, KinematicBodyComponent, new KinematicBodyComponent({ ...body, position: vec3.create(4.2, 0.7, 10), velocity: vec3.create() }))
      .addComponent(e2, SteeringComponent, new SteeringComponent())
      .addComponent(e2, ActiveComponent, new ActiveComponent(true));
    vec3.set(blocked.player.position, 4.2, 0.7, 24);
    blocked.world.events.send(HonkEvent, new HonkEvent(-1, 4.2, 24, 1.12, 0.7));
    blocked.world.stepFixed(1 / 60, 0);
    expect(b2.signalDir).toBe(2);
  });
});

describe('Step 5 — Police AI heat, tactical roles, flanking, search sweeps & patrol spacing', () => {
  test('computeHeatLevel escalates 0 -> 1 -> 2 -> 3 accurately', () => {
    const steps = { afterSec: [8, 18], hitAfterSec: [0, 10], cops: [2, 3], fastMs: 34 };
    expect(computeHeatLevel(0, 0, 40, true, steps)).toBe(0);
    expect(computeHeatLevel(1, 2, 20, false, steps)).toBe(1);
    expect(computeHeatLevel(2, 3, 25, false, steps)).toBe(2);
    expect(computeHeatLevel(1, 9, 25, false, steps)).toBe(2);
    expect(computeHeatLevel(1, 2, 36, false, steps)).toBe(2);
    expect(computeHeatLevel(3, 5, 25, false, steps)).toBe(3);
    expect(computeHeatLevel(1, 20, 20, false, steps)).toBe(3);
    expect(computeHeatLevel(1, 11, 20, true, steps)).toBe(3);
  });

  test('assignPursuitRoles assigns primary, flanker, and blocker by distance', () => {
    const roles = assignPursuitRoles([
      { id: 3, dist: 240, inSight: false },
      { id: 1, dist: 35, inSight: true },
      { id: 2, dist: 95, inSight: true },
      { id: 4, dist: 130, inSight: true },
    ]);
    expect(roles.get(1)).toBe('primary');
    expect(roles.get(2)).toBe('flanker');
    expect(roles.get(4)).toBe('flanker');
    expect(roles.get(3)).toBe('blocker');
  });

  test('flankInterceptPoint places opposite flankers on left and right sides ahead of player', () => {
    const left = flankInterceptPoint(0, 0, 0, -25, -1, 2);
    const right = flankInterceptPoint(0, 0, 0, -25, 1, 2);
    expect(left.z).toBeLessThan(0);
    expect(right.z).toBeLessThan(0);
    expect(left.x).toBeLessThan(-4);
    expect(right.x).toBeGreaterThan(4);
  });

  test('pickSpacedPatrolNode avoids clustering near existing cops', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 250, z: 0, y: 0, neighbors: [1] },
      { id: 1, x: -250, z: 0, y: 0, neighbors: [0] },
      { id: 2, x: 0, z: 250, y: 0, neighbors: [0] },
    ];
    const picked = pickSpacedPatrolNode(nodes, 0, 0, 190, 380, [{ x: 245, z: 0 }, { x: 0, z: 245 }], 120, 0);
    expect(picked).not.toBeNull();
    expect(picked!.id).toBe(1);
  });

  test('PolicePursuitSystem assigns roles, escalates heat, runs search sweep on LOS loss, and respects interceptor_gt', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, y: 0, neighbors: [1, 2] },
      { id: 1, x: 0, z: -200, y: 0, neighbors: [0] },
      { id: 2, x: 200, z: 0, y: 0, neighbors: [0] },
    ];
    const { world, player } = makeWorld(nodes);
    const police = new PolicePursuitSystem();
    police.density = 1;
    // Four cops are heat 3 at once.
    police.difficulty = 'hard';
    world.addFixedSystem(police);

    const c1 = addCop(world, 0, 30);
    const c2 = addCop(world, 25, 75);
    const c3 = addCop(world, -25, 115);
    const c4 = addCop(world, 0, 155);
    for (const { brain } of [c1, c2, c3, c4]) Object.assign(brain, CHASING);
    c1.brain.heatTimer = c2.brain.heatTimer = c3.brain.heatTimer = c4.brain.heatTimer = 5;
    player.velocity.z = -20;

    world.stepFixed(1 / 60, 0);
    expect(police.heatLevel).toBe(3);
    expect(c1.brain.role).toBe('primary');
    expect(c2.brain.role).toBe('flanker');
    expect(c3.brain.role).toBe('flanker');
    expect(c4.brain.role).toBe('blocker');

    // Sightline-loss search sweep: once heatTimer expires, cop sweeps toward last known position.
    Object.assign(c1.brain, ON_PATROL);
    c1.brain.heatTimer = 0;
    c1.brain.lastKnownX = 120;
    c1.brain.lastKnownZ = -80;
    c1.brain.searchTimer = 6.0;
    c1.brain.playerInSight = false;
    for (const { brain } of [c2, c3, c4]) Object.assign(brain, ON_PATROL);
    c2.brain.heatTimer = c3.brain.heatTimer = c4.brain.heatTimer = 0;
    c2.brain.searchTimer = c3.brain.searchTimer = c4.brain.searchTimer = 0;
    world.stepFixed(1 / 60, 1);
    expect(c1.brain.searchTimer).toBeLessThan(6.0);
    expect(c1.steer.hasTarget).toBe(true);

    // interceptor_gt remains immune outside escape missions.
    const imm = makeWorld(nodes, [], 'interceptor_gt');
    const pImm = new PolicePursuitSystem();
    pImm.density = 1;
    imm.world.addFixedSystem(pImm);
    const copImm = addCop(imm.world, 0, 20);
    imm.player.velocity.z = -45;
    imm.world.stepFixed(1 / 60, 0);
    expect(pImm.heatLevel).toBe(0);
    expect(copImm.brain.chasing).toBe(false);
    expect(copImm.brain.role).toBe('patrol');
  });
});

// Sanity reference ensuring ContentFormat import is exercised cleanly.
void (GAME_CONTENT.get(ContentFormat.Level, 'midtown') && bakeLevel);

import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem } from '@metro/sim/ecs/agentSystems';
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
import {
  AgentPhysicsBody,
  createBoxCollider,
  RaycastVehicle,
  resolveAgentAgentCollision,
  resolveVehicleAgentCollision,
  SpatialHashGrid,
  vehicleConfigFromSpec,
} from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';
import { findElevatedEdgeExits } from '@metro/sim/game/edgeExits';
import { createHonkState, HONK_DELAY_SEC, stepHonk } from '@metro/sim/game/honkRules';
import { computeDeckSideRails } from '@metro/sim/game/roadDecks';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import {
  detectOncomingThreat,
  intersectionClearanceSpeedLimit,
  STOP_LINE_M,
} from '@metro/sim/game/trafficRules';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const KESTREL = getVehicleArchetype('kestrel_gt');

describe('OBB tight vehicle hitboxes', () => {
  test('player slips cleanly through a narrow side gap without ghost circular hits', () => {
    const player = new RaycastVehicle(0, 0.85, 0, 0, vehicleConfigFromSpec(KESTREL));
    // Narrow sports car is ~0.95m halfWidth, ~2.25m halfLength: placing an adjacent car 2.35m laterally leaves a ~0.45m visual gap.
    const parked: AgentPhysicsBody = {
      position: vec3.create(2.35, 0.85, 0),
      velocity: vec3.create(),
      mass: 1400,
      radius: 2.3,
      halfWidth: 0.92,
      halfLength: 2.2,
      stunTimer: 0,
      headingRad: 0,
    };
    const hit = resolveVehicleAgentCollision(player, parked);
    expect(hit.collided).toBe(false);
  });

  test('clipping an AI corner applies off-center yaw torque and separates OBBs', () => {
    const player = new RaycastVehicle(0, 0.85, 1.5, 0, vehicleConfigFromSpec(KESTREL));
    vec3.set(player.velocity, 0, 0, -18);
    const other: AgentPhysicsBody = {
      position: vec3.create(1.35, 0.85, -2.5),
      velocity: vec3.create(),
      mass: 1400,
      radius: 2.2,
      halfWidth: 0.95,
      halfLength: 2.2,
      stunTimer: 0,
      headingRad: 0,
    };
    const hit = resolveVehicleAgentCollision(player, other);
    expect(hit.collided).toBe(true);
    expect(Math.abs(player.angularVelocity.y)).toBeGreaterThan(0.05);
  });

  test('resolveAgentAgentCollision respects narrow OBB clearance side-by-side', () => {
    const a: AgentPhysicsBody = {
      position: vec3.create(0, 0.7, 0),
      velocity: vec3.create(0, 0, -5),
      mass: 1400,
      radius: 2.2,
      halfWidth: 0.9,
      halfLength: 2.1,
      stunTimer: 0,
      headingRad: 0,
    };
    const b: AgentPhysicsBody = {
      position: vec3.create(2.1, 0.7, 0),
      velocity: vec3.create(0, 0, -5),
      mass: 1400,
      radius: 2.2,
      halfWidth: 0.9,
      halfLength: 2.1,
      stunTimer: 0,
      headingRad: 0,
    };
    expect(resolveAgentAgentCollision(a, b)).toBe(0);
    expect(a.position.x).toBe(0);
    expect(b.position.x).toBe(2.1);
  });
});

describe('crossroads clearance & lane keeping', () => {
  const junction: CityRoadNode = { id: 1, x: 0, z: 0, neighbors: [0, 2, 3, 4] };

  test('holds on green when cross traffic is still clearing the intersection box', () => {
    const self = { x: 4.2, z: STOP_LINE_M + 4, headingRad: 0, speedMs: 8 };
    const crosser = { x: -2, z: 1, headingRad: -Math.PI / 2, speedMs: 9 };
    const limit = intersectionClearanceSpeedLimit(self, junction, 0, -100, STOP_LINE_M + 4, [self, crosser], 15);
    expect(limit).toBeLessThan(3);
  });

  test('holds behind stop line when downstream exit lane is backed up', () => {
    const self = { x: 4.2, z: STOP_LINE_M + 3, headingRad: 0, speedMs: 6 };
    const stalledAhead = { x: 4.2, z: -20, headingRad: 0, speedMs: 0.4 };
    const limit = intersectionClearanceSpeedLimit(self, junction, 0, -100, STOP_LINE_M + 3, [self, stalledAhead], 15);
    expect(limit).toBeLessThan(2.5);
  });

  test('unobstructed TrafficAISystem car stays centered in right-hand lane along curved/angled road', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 160, neighbors: [1] },
      { id: 1, x: 0, z: 0, neighbors: [0, 2] },
      { id: 2, x: 160, z: 0, neighbors: [1] },
    ];
    const world = new ECSWorld();
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([]);
    world.setResource(CityResource, new CityResource({ spatialGrid, roadGraph: { nodes } } as unknown as CityWorld));
    const player = new RaycastVehicle(300, 0.85, 300, 0);
    player.applyArchetype(KESTREL);
    world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));
    const traffic = new TrafficAISystem();
    traffic.density = 1;
    world.addFixedSystem(traffic).addFixedSystem(new AgentLocomotionSystem());

    const car: AgentPhysicsBody = {
      position: vec3.create(4.2, 0.7, 130),
      velocity: vec3.create(),
      mass: 1400,
      radius: 1.7,
      halfWidth: 0.9,
      halfLength: 2.1,
      stunTimer: 0,
      headingRad: 0,
    };
    const id = world.createEntity();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(car))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, TrafficBrainComponent, new TrafficBrainComponent('buggy98', 14));

    let maxLateralOffFirstLeg = 0;
    for (let i = 0; i < 60 * 16; i++) {
      world.stepFixed(DT, i * DT);
      if (car.position.z > 25) {
        maxLateralOffFirstLeg = Math.max(maxLateralOffFirstLeg, Math.abs(car.position.x - 4.2));
      }
    }
    expect(maxLateralOffFirstLeg).toBeLessThan(0.9);
    // Completed right turn onto eastbound road and stayed inside its right-hand lane (z ≈ +4.2)
    expect(car.position.x).toBeGreaterThan(35);
    expect(Math.abs(car.position.z - 4.2)).toBeLessThan(2.5);
  });
});

describe('smart honking & startled oncoming threat', () => {
  test('detectOncomingThreat fires when player speeds head-on at an AI car', () => {
    const ai = { x: 4.2, z: 40, headingRad: 0, y: 0 };
    const hit = detectOncomingThreat(
      ai,
      { x: 4.2, y: 0.85, z: 15 },
      { x: 0, z: 22 },
      { x: 0, z: 1 },
    );
    expect(hit).toBe(true);

    // Same direction / stationary player does not trigger oncoming warning.
    expect(
      detectOncomingThreat(ai, { x: 4.2, y: 0.85, z: 15 }, { x: 0, z: -22 }, { x: 0, z: -1 }),
    ).toBe(false);
  });

  test('green-light jam honks stagger across cars and rear cars grow impatient sooner', () => {
    const front = createHonkState();
    const rear = createHonkState();
    let frontFirstSec = Infinity;
    let rearFirstSec = Infinity;
    for (let step = 0; step < 60 * 12; step++) {
      const t = step * DT;
      if (stepHonk(front, 'traffic', false, DT, 0, 11) && frontFirstSec === Infinity) frontFirstSec = t;
      if (stepHonk(rear, 'traffic', false, DT, 3, 29) && rearFirstSec === Infinity) rearFirstSec = t;
    }
    expect(rearFirstSec).toBeLessThan(frontFirstSec);
    expect(frontFirstSec).toBeGreaterThan(HONK_DELAY_SEC.traffic);
  });

  test('TrafficAISystem emits HonkEvent almost immediately when player drives directly at AI car', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 150, neighbors: [1] },
      { id: 1, x: 0, z: -150, neighbors: [0] },
    ];
    const world = new ECSWorld();
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([]);
    world.setResource(CityResource, new CityResource({ spatialGrid, roadGraph: { nodes } } as unknown as CityWorld));

    const player = new RaycastVehicle(4.2, 0.85, -10, Math.PI);
    player.applyArchetype(KESTREL);
    vec3.set(player.velocity, 0, 0, 20); // barrelling south toward AI northbound car in its lane
    world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));

    const traffic = new TrafficAISystem();
    traffic.density = 1;
    world.addFixedSystem(traffic);

    const ai: AgentPhysicsBody = {
      position: vec3.create(4.2, 0.7, 18),
      velocity: vec3.create(0, 0, -10),
      mass: 1400,
      radius: 1.7,
      stunTimer: 0,
      headingRad: 0,
    };
    const id = world.createEntity();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(ai))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, TrafficBrainComponent, new TrafficBrainComponent('buggy98', 14));

    let honks = 0;
    for (let i = 0; i < 30; i++) {
      world.stepFixed(DT, i * DT);
      honks += world.events.read(HonkEvent).length;
    }
    expect(honks).toBeGreaterThanOrEqual(1);
  });
});

describe('police shortcuts & elevated deck helpers', () => {
  test('chasing police cut diagonally across open plaza/park when corridor is clear of walls', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: -100, z: 100, neighbors: [1] },
      { id: 1, x: 100, z: 100, neighbors: [0, 2] },
      { id: 2, x: 100, z: -100, neighbors: [1] },
    ];
    const world = new ECSWorld();
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([]);
    world.setResource(CityResource, new CityResource({ spatialGrid, roadGraph: { nodes } } as unknown as CityWorld));

    // Player in open plaza at (60, -40); cop at (-40, 60) should cut diagonally northeast instead of driving around via (100, 100).
    const player = new RaycastVehicle(60, 0.85, -40, 0);
    player.applyArchetype(KESTREL);
    world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));

    const police = new PolicePursuitSystem();
    police.density = 1;
    world.addFixedSystem(police);

    const cop: AgentPhysicsBody = {
      position: vec3.create(-40, 0.7, 60),
      velocity: vec3.create(),
      mass: 1550,
      radius: 1.75,
      stunTimer: 0,
      headingRad: 0,
    };
    const id = world.createEntity();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(cop))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, PoliceBrainComponent, new PoliceBrainComponent());
    const brain = world.requireComponent(id, PoliceBrainComponent);
    Object.assign(brain, CHASING);
    brain.heatTimer = 10;

    world.stepFixed(DT, 0);
    const steer = world.requireComponent(id, SteeringComponent);
    expect(steer.hasTarget).toBe(true);
    // Target is directly on/toward player instead of node 1 at (100, 100)
    expect(steer.targetZ).toBeLessThan(0);

    // Now place a building blocking the direct corridor; step past sight-check interval so cop routes around instead.
    spatialGrid.build([createBoxCollider(10, 0, 10, 40, 20, 40)]);
    for (let i = 1; i <= 35; i++) world.stepFixed(DT, i * DT);
    const blockedSteer = world.requireComponent(id, SteeringComponent);
    expect(blockedSteer.targetZ).toBeGreaterThan(20);
  });

  test('computeDeckSideRails opens barrier on merge side & findElevatedEdgeExits finds border ramps', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, y: 8, neighbors: [1, 2] },
      { id: 1, x: 0, z: -100, y: 8, neighbors: [0] },
      // Adjacent merging ramp just touching right side of edge 0-1 near midpoint
      { id: 2, x: 14, z: -90, y: 8, neighbors: [0] },
      // Elevated dead-end reaching map border at +400
      { id: 3, x: 320, z: 0, y: 8, neighbors: [4] },
      { id: 4, x: 392, z: 0, y: 8, neighbors: [3] },
    ];
    const edges: CityRoadEdge[] = [
      { a: 0, b: 1, halfWidth: 10, path: true, freeway: true },
      { a: 0, b: 2, halfWidth: 7, path: true, freeway: true },
      { a: 3, b: 4, halfWidth: 10, path: true, freeway: true },
    ];
    const spans = computeDeckSideRails(nodes, edges, edges[0]);
    expect(spans.some((s) => !s.right || !s.left)).toBe(true);

    const elevExits = findElevatedEdgeExits(nodes, edges, 400);
    expect(elevExits.map((e) => [e.node, e.side, e.y])).toEqual([[4, 'east', 8]]);
  });
});

describe('N2O nitro boost & thermal simulation', () => {
  test('nitro boosts speed and consumes reserve unless nitroLocked', () => {
    const grid = new SpatialHashGrid(32);
    grid.build([]);
    const props = new PropGrid([]);

    const baseCar = new RaycastVehicle(0, 0.85, 0, 0, vehicleConfigFromSpec(KESTREL));
    const nitroCar = new RaycastVehicle(0, 0.85, 0, 0, vehicleConfigFromSpec(KESTREL));
    for (let i = 0; i < 180; i++) {
      baseCar.step({ throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false }, grid, props, 400, DT);
      nitroCar.step({ throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: true }, grid, props, 400, DT);
    }
    expect(nitroCar.forwardSpeedMs).toBeGreaterThan(baseCar.forwardSpeedMs);
    expect(nitroCar.nitro).toBeLessThan(1.0);
    expect(nitroCar.engineTempC).toBeGreaterThanOrEqual(65);
    expect(nitroCar.engineTempC).toBeLessThanOrEqual(135);

    const lockedCar = new RaycastVehicle(0, 0.85, 0, 0, vehicleConfigFromSpec(KESTREL));
    lockedCar.nitroLocked = true;
    for (let i = 0; i < 60; i++) {
      lockedCar.step({ throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: true }, grid, props, 400, DT);
    }
    expect(lockedCar.isNitroActive).toBe(false);
    expect(lockedCar.nitro).toBe(1.0);
  });
});

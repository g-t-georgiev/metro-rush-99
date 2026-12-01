import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem } from '../src/ecs/agentSystems';
import { TrafficAISystem } from '../src/ecs/aiSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from '../src/ecs/components';
import { CityResource } from '../src/ecs/resources';
import { vec3 } from '../src/engine/math';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';
import {
  AGENT_STEP_HEIGHT,
  AgentPhysicsBody,
  createRampCollider,
  RaycastVehicle,
  SpatialHashGrid,
  StaticCollider,
} from '../src/engine/physics';
import {
  createDrawbridgeWalls,
  DRAWBRIDGE_BLOCKING_RATIO,
  DRAWBRIDGE_CYCLE_SEC,
  DRAWBRIDGE_WARNING_SEC,
  DrawbridgeColliders,
  drawbridgeGateClosed,
  drawbridgeOpenRatio,
  isDrawbridgeBlocking,
  poseDrawbridgeColliders,
} from '../src/game/drawbridge';
import { quayWalls, riverRespawn, RiverLayout } from '../src/game/river';
import { barrierSpeedLimit } from '../src/game/trafficRules';
import { getVehicleArchetype } from '../src/game/vehicles';

const DT = 1 / 60;
const RIVER_X = 0;
const LEAF = 26;
const WIDTH = 20;

function bridge(): DrawbridgeColliders {
  return {
    westRamp: createRampCollider(RIVER_X - 13, 0.25, 0, WIDTH, 0.25, LEAF, -Math.PI * 0.5),
    eastRamp: createRampCollider(RIVER_X + 13, 0.25, 0, WIDTH, 0.25, LEAF, Math.PI * 0.5),
    ...createDrawbridgeWalls(RIVER_X, LEAF, 0, WIDTH),
  };
}

/** A car driving east at the bridge from 60 m out, at full throttle. Returns its furthest x. */
function driveAt(openRatio: number): number {
  const cols = bridge();
  poseDrawbridgeColliders(cols, openRatio, RIVER_X, LEAF);
  const list: StaticCollider[] = [cols.westRamp, cols.eastRamp, cols.westWall, cols.eastWall];
  const car = new RaycastVehicle(RIVER_X - LEAF - 60, 0.85, 0, -Math.PI * 0.5);
  car.applyArchetype(getVehicleArchetype('kestrel_gt'));
  const input = { throttle: 1, brake: 0, steer: 0, handbrake: false };
  let maxX = -Infinity;
  for (let i = 0; i < 8 * 60; i++) {
    car.step(input, list, [], 400, DT);
    maxX = Math.max(maxX, car.position.x);
  }
  return maxX;
}

describe('drawbridge cycle', () => {
  test('closed, rising, fully raised, lowering', () => {
    expect(drawbridgeOpenRatio(0)).toBe(0);
    expect(drawbridgeOpenRatio(DRAWBRIDGE_CYCLE_SEC * 0.49)).toBeGreaterThan(0);
    expect(drawbridgeOpenRatio(DRAWBRIDGE_CYCLE_SEC * 0.49)).toBeLessThan(1);
    expect(drawbridgeOpenRatio(DRAWBRIDGE_CYCLE_SEC * 0.7)).toBe(1);
    expect(drawbridgeOpenRatio(DRAWBRIDGE_CYCLE_SEC * 0.93)).toBeLessThan(1);
    expect(drawbridgeOpenRatio(DRAWBRIDGE_CYCLE_SEC * 1.1)).toBe(0);
  });

  test('blocking only once the leaves are well up', () => {
    expect(isDrawbridgeBlocking(0.2)).toBe(false);
    expect(isDrawbridgeBlocking(DRAWBRIDGE_BLOCKING_RATIO)).toBe(true);
    expect(isDrawbridgeBlocking(1)).toBe(true);
  });

  test('the gate closes before the leaves move and stays closed until they are down', () => {
    for (let t = 0; t < DRAWBRIDGE_CYCLE_SEC; t += 0.1) {
      if (drawbridgeOpenRatio(t) > 0) expect(drawbridgeGateClosed(t)).toBe(true);
      if (drawbridgeOpenRatio(t + DRAWBRIDGE_WARNING_SEC - 0.2) > 0) expect(drawbridgeGateClosed(t)).toBe(true);
    }
    expect(drawbridgeGateClosed(0)).toBe(false);
  });
});

describe('crossing the drawbridge', () => {
  test('a car drives straight across a closed bridge', () => {
    expect(driveAt(0)).toBeGreaterThan(RIVER_X + LEAF + 10);
  });

  test('a fully raised bridge is an impassable gap: the car stops at the bank', () => {
    expect(driveAt(1)).toBeLessThan(RIVER_X - LEAF + 1);
  });

  test('the walls are out of the way while the bridge is closed', () => {
    const cols = bridge();
    poseDrawbridgeColliders(cols, 0, RIVER_X, LEAF);
    expect(cols.westWall.max.y).toBeLessThan(0);
    poseDrawbridgeColliders(cols, 1, RIVER_X, LEAF);
    expect(cols.westWall.max.y).toBeGreaterThan(10);
    expect(cols.westRamp.center.y).toBeLessThan(0);
  });
});

describe('traffic at a closed barrier', () => {
  test('brakes to a stop short of it and ignores it once past', () => {
    expect(barrierSpeedLimit(60, 15)).toBe(15);
    expect(barrierSpeedLimit(3, 15)).toBe(0);
    expect(barrierSpeedLimit(15, 15)).toBeGreaterThan(0);
    expect(barrierSpeedLimit(15, 15)).toBeLessThan(15);
    expect(barrierSpeedLimit(-5, 15)).toBe(15);
  });
});

describe('the river', () => {
  const river: RiverLayout = {
    x: 192,
    width: 52,
    crossings: [
      { z0: -130, z1: -110 },
      { z0: 50, z1: 70 },
    ],
    halfLength: 320,
    westRoadX: 148,
    eastRoadX: 260,
  };

  test('quay walls line both banks and leave the bridges open', () => {
    const walls = quayWalls(river);
    expect(walls).toHaveLength(6); // three stretches per bank
    const covers = (x: number, z: number) =>
      walls.some((w) => x >= w.min.x && x <= w.max.x && z >= w.min.z && z <= w.max.z);
    expect(covers(166, 0)).toBe(true);
    expect(covers(218, 200)).toBe(true);
    expect(covers(166, 60)).toBe(false); // drawbridge
    expect(covers(218, -120)).toBe(false); // fixed bridge
    for (const w of walls) expect(w.max.y).toBeGreaterThan(AGENT_STEP_HEIGHT);
  });

  test('a car driving at the bank is stopped by the wall', () => {
    const car = new RaycastVehicle(130, 0.85, 0, -Math.PI * 0.5);
    car.applyArchetype(getVehicleArchetype('kestrel_gt'));
    const input = { throttle: 1, brake: 0, steer: 0, handbrake: false };
    let maxX = 0;
    for (let i = 0; i < 6 * 60; i++) {
      car.step(input, quayWalls(river), [], 400, DT);
      maxX = Math.max(maxX, car.position.x);
    }
    expect(maxX).toBeLessThan(166);
  });

  test('a car in the water goes back to the bank road it fell nearer, facing the river', () => {
    expect(riverRespawn(river, 180, 60)).toEqual({ x: 148, z: 60, yawRad: -Math.PI * 0.5 });
    expect(riverRespawn(river, 210, 62)).toEqual({ x: 260, z: 62, yawRad: Math.PI * 0.5 });
    expect(riverRespawn(river, 180, 999).z).toBeLessThan(320);
  });
});

describe('traffic at the drawbridge', () => {
  /** One eastbound car on a straight road over a bridge at x=0, run for 12 s with the clock frozen at `t`. */
  function runCar(t: number): AgentPhysicsBody {
    const nodes: CityRoadNode[] = [
      { id: 0, x: -150, z: 0, neighbors: [1] },
      { id: 1, x: 150, z: 0, neighbors: [0] },
    ];
    const world = new ECSWorld();
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([]);
    world.setResource(
      CityResource,
      new CityResource({
        spatialGrid,
        roadGraph: { nodes, loopWaypoints: [] },
        drawbridge: { x: 0, z: 0, halfSpan: LEAF, width: WIDTH },
      } as unknown as CityWorld),
    );
    const player = new RaycastVehicle(0, 0.85, 300, 0);
    player.applyArchetype(getVehicleArchetype('kestrel_gt'));
    const stub = {} as never;
    world.addComponent(
      world.createEntity(),
      PlayerVehicleComponent,
      new PlayerVehicleComponent(
        player,
        stub,
        [stub, stub, stub, stub],
        stub,
        [stub, stub, stub, stub],
        stub,
        stub,
        stub,
      ),
    );
    const traffic = new TrafficAISystem();
    traffic.density = 1;
    world.addFixedSystem(traffic).addFixedSystem(new AgentLocomotionSystem());
    const body: AgentPhysicsBody = {
      position: vec3.create(-120, 0.7, 4.2),
      velocity: vec3.create(),
      mass: 1400,
      radius: 1.7,
      stunTimer: 0,
      headingRad: -Math.PI * 0.5,
    };
    const id = world.createEntity();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, TrafficBrainComponent, new TrafficBrainComponent('buggy98', 15));
    for (let i = 0; i < 12 * 60; i++) world.stepFixed(DT, t);
    return body;
  }

  test('cars wait short of the bridge while it is up', () => {
    const raised = DRAWBRIDGE_CYCLE_SEC * 0.7;
    expect(drawbridgeGateClosed(raised)).toBe(true);
    const car = runCar(raised);
    expect(car.position.x).toBeLessThan(-LEAF);
    expect(car.position.x).toBeGreaterThan(-LEAF - 12);
    expect(Math.hypot(car.velocity.x, car.velocity.z)).toBeLessThan(0.5);
  });

  test('and drive straight over when it is down', () => {
    expect(drawbridgeGateClosed(0)).toBe(false);
    expect(runCar(0).position.x).toBeGreaterThan(LEAF);
  });
});

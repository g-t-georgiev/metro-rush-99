import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem } from '@metro/sim/ecs/agentSystems';
import { TrafficAISystem } from '@metro/sim/ecs/aiSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from '@metro/sim/ecs/components';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';
import {
  AGENT_STEP_HEIGHT,
  AgentPhysicsBody,
  createRampCollider,
  RaycastVehicle,
  SpatialHashGrid,
  StaticCollider,
} from '@metro/sim/engine/physics';
import {
  createDrawbridgeRails,
  createDrawbridgeWalls,
  DRAWBRIDGE_BLOCKING_RATIO,
  DRAWBRIDGE_CYCLE_SEC,
  DRAWBRIDGE_MAX_ANGLE_RAD,
  DRAWBRIDGE_WARNING_SEC,
  DrawbridgeColliders,
  drawbridgeGateClosed,
  drawbridgeOpenRatio,
  isDrawbridgeBlocking,
  poseDrawbridgeColliders,
} from '@metro/sim/game/drawbridge';
import { quayWalls, riverRespawn, RiverLayout } from '@metro/sim/game/river';
import { barrierSpeedLimit } from '@metro/sim/game/trafficRules';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { bakeMidtown } from './midtown';

const DT = 1 / 60;
const RIVER_X = 0;
const LEAF = 26;
const WIDTH = 20;

function bridge(): DrawbridgeColliders {
  return {
    westRamp: createRampCollider(RIVER_X - 13, 0.25, 0, WIDTH, 0.25, LEAF, -Math.PI * 0.5),
    eastRamp: createRampCollider(RIVER_X + 13, 0.25, 0, WIDTH, 0.25, LEAF, Math.PI * 0.5),
    ...createDrawbridgeWalls(RIVER_X, LEAF, 0, WIDTH),
    rails: createDrawbridgeRails(RIVER_X, LEAF, 0, WIDTH),
  };
}

/** A car driving east at the bridge from 60 m out, at full throttle. Returns its furthest x. */
function driveAt(openRatio: number): number {
  const cols = bridge();
  poseDrawbridgeColliders(cols, openRatio, RIVER_X, LEAF);
  const list: StaticCollider[] = [cols.westRamp, cols.eastRamp, cols.westWall, cols.eastWall, ...cols.rails.map((r) => r.box)];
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

describe('the side rails of the bridges', () => {
  const push = (z: number, y: number, side: number, angle: number, speed: number, list: StaticCollider[], tipX: number) => {
    const car = new RaycastVehicle(RIVER_X - 14, y, z, 0);
    car.applyArchetype(getVehicleArchetype('kestrel_gt'));
    const [hx, hz] = [Math.cos(angle), side * Math.sin(angle)];
    car.reset(RIVER_X - 14, y, z, Math.atan2(-hx, -hz));
    car.velocity.x = hx * speed;
    car.velocity.z = hz * speed;
    let off = 0;
    for (let i = 0; i < 60; i++) {
      car.step({ throttle: 0.6, brake: 0, steer: 0, handbrake: false }, list, [], 400, DT);
      // Past the tip it is a jump, and may land anywhere.
      if (car.position.x > tipX) break;
      if (car.position.x > RIVER_X - LEAF + 1) off = Math.max(off, Math.abs(car.position.z));
    }
    return off;
  };

  test('a car stays on the leaves, flat or partly up, whichever side it is driven at', () => {
    for (const ratio of [0, 0.15, 0.3]) {
      const cols = bridge();
      poseDrawbridgeColliders(cols, ratio, RIVER_X, LEAF);
      const list: StaticCollider[] = [cols.westRamp, cols.eastRamp, cols.westWall, cols.eastWall, ...cols.rails.map((r) => r.box)];
      const y = 1.2 + 12 * Math.tan(ratio * DRAWBRIDGE_MAX_ANGLE_RAD);
      const tipX = RIVER_X - LEAF + LEAF * Math.cos(ratio * DRAWBRIDGE_MAX_ANGLE_RAD);
      for (const side of [-1, 1]) {
        for (const [speed, angle] of [[3, 1.3], [22, 0.3], [22, 1.1], [32, 0.6], [44, 0.3]]) {
          expect(push(side * 5, y, side, angle, speed, list, tipX)).toBeLessThan(WIDTH / 2);
        }
      }
    }
  });

  test('they rise with the leaf and stop at its tip, so the gap between the leaves stays open', () => {
    const cols = bridge();
    const ratio = 0.4;
    poseDrawbridgeColliders(cols, ratio, RIVER_X, LEAF);
    const reach = LEAF * Math.cos(ratio * DRAWBRIDGE_MAX_ANGLE_RAD);
    const up = cols.rails.filter((r) => r.box.max.y > 0);
    expect(up.length).toBeGreaterThan(40);
    for (const { box, from, dir } of up) {
      const tip = RIVER_X - dir * (LEAF - reach);
      expect(dir > 0 ? box.max.x : -box.min.x).toBeLessThanOrEqual(dir * tip + 1e-9);
      expect(box.min.y).toBeCloseTo(0.2 + from * Math.tan(ratio * DRAWBRIDGE_MAX_ANGLE_RAD), 6);
    }
    poseDrawbridgeColliders(cols, 1, RIVER_X, LEAF);
    expect(cols.rails.every((r) => r.box.max.y < 0)).toBe(true);
    poseDrawbridgeColliders(cols, 0, RIVER_X, LEAF);
    expect(Math.max(...cols.rails.map((r) => (r.dir > 0 ? r.box.max.x : -Infinity)))).toBeCloseTo(RIVER_X, 6);
  });

  test('the fixed bridge of the old city has them too', () => {
    const { baseColliders, bridges } = bakeMidtown();
    const list = baseColliders.filter((c) => c.kind === 'box' && c.barrier && Math.abs((c.min.z + c.max.z) / 2 - bridges[0].z) < bridges[0].widthM);
    expect(list.length).toBe(2);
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
        roadGraph: { nodes },
        drawbridge: { x: 0, z: 0, halfSpan: LEAF, width: WIDTH },
      } as unknown as CityWorld),
    );
    const player = new RaycastVehicle(0, 0.85, 300, 0);
    player.applyArchetype(getVehicleArchetype('kestrel_gt'));
    world.addComponent(
      world.createEntity(),
      PlayerVehicleComponent,
      new PlayerVehicleComponent(player),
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

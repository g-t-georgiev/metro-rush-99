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
import { AgentPhysicsBody, RaycastVehicle, SpatialHashGrid } from '@metro/sim/engine/physics';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';
import {
  followSpeedLimit,
  SIGNAL_CYCLE_SEC,
  signalLight,
  signalSpeedLimit,
  STOP_LINE_M,
  travelAxis,
} from '@metro/sim/game/trafficRules';

const junction: CityRoadNode = { id: 7, x: 0, z: 0, neighbors: [1, 2, 3, 4] };
const bend: CityRoadNode = { id: 0, x: 0, z: 0, neighbors: [1, 2] };
const CRUISE = 15;

describe('traffic signals', () => {
  test('the two axes are never green at the same time', () => {
    for (let t = 0; t < SIGNAL_CYCLE_SEC * 2; t += 0.1) {
      const ns = signalLight(junction, 'ns', t);
      const ew = signalLight(junction, 'ew', t);
      expect(ns !== 'red' && ew !== 'red').toBe(false);
    }
  });

  test('each axis sees green, amber and red in one cycle', () => {
    const seen = new Set<string>();
    for (let t = 0; t < SIGNAL_CYCLE_SEC; t += 0.1) seen.add(signalLight(junction, 'ew', t));
    expect([...seen].sort()).toEqual(['amber', 'green', 'red']);
  });

  test('a plain bend has no lights', () => {
    for (let t = 0; t < SIGNAL_CYCLE_SEC; t += 1) expect(signalLight(bend, 'ns', t)).toBe('green');
  });

  test('travel axis', () => {
    expect(travelAxis(0, -90)).toBe('ns');
    expect(travelAxis(88, 0)).toBe('ew');
  });
});

describe('stopping for lights', () => {
  test('green never slows a car', () => {
    expect(signalSpeedLimit('green', STOP_LINE_M + 5, CRUISE)).toBe(CRUISE);
  });

  test('red brakes to a stop at the stop line, and not before far away', () => {
    expect(signalSpeedLimit('red', STOP_LINE_M, CRUISE)).toBe(0);
    expect(signalSpeedLimit('red', STOP_LINE_M + 10, CRUISE)).toBeGreaterThan(0);
    expect(signalSpeedLimit('red', STOP_LINE_M + 10, CRUISE)).toBeLessThan(CRUISE);
    expect(signalSpeedLimit('red', 80, CRUISE)).toBe(CRUISE);
  });

  test('a car already in the junction clears it on red', () => {
    expect(signalSpeedLimit('red', 5, CRUISE)).toBe(CRUISE);
  });

  test('amber: stop when there is room, go when too close', () => {
    expect(signalSpeedLimit('amber', STOP_LINE_M + 2, CRUISE)).toBe(CRUISE);
    expect(signalSpeedLimit('amber', STOP_LINE_M + 15, CRUISE)).toBeLessThan(CRUISE);
  });
});

describe('car following and yielding', () => {
  // Heading 0 faces -z (north).
  const me = { x: 0, z: 0, headingRad: 0 };

  test('queues behind a car going the same way, stopping when close', () => {
    expect(followSpeedLimit(me, [me, { x: 0, z: -6, headingRad: 0 }], CRUISE)).toBe(0);
    const mid = followSpeedLimit(me, [{ x: 0, z: -15, headingRad: 0 }], CRUISE);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(CRUISE);
  });

  test('ignores cars behind, far ahead, or in the oncoming lane', () => {
    const others = [
      { x: 0, z: 10, headingRad: 0 },
      { x: 0, z: -40, headingRad: 0 },
      { x: -8.4, z: -8, headingRad: Math.PI },
    ];
    expect(followSpeedLimit(me, others, CRUISE)).toBe(CRUISE);
  });

  test('slows for crossing traffic but never stops dead for it', () => {
    const crossing = { x: 0, z: -6, headingRad: Math.PI / 2 };
    const limit = followSpeedLimit(me, [crossing], CRUISE);
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThan(CRUISE);
  });

  test('of two who turn into one lane side by side one goes first, never both and never neither', () => {
    // Each has the other ahead and going its way: places where cars once stood for good.
    const pairs = [
      [{ x: -58.2, z: 534.7, headingRad: -1.94 }, { x: -58.7, z: 536.4, headingRad: 4.5 }],
      [{ x: -11.2, z: -1248.8, headingRad: 3.87 }, { x: -12.8, z: -1247.2, headingRad: -2.02 }],
      [{ x: -1, z: 0, headingRad: -0.3 }, { x: 1, z: 0, headingRad: 0.3 }],
    ];
    for (const [a, b] of pairs) {
      const go = [followSpeedLimit(a, [a, b], CRUISE), followSpeedLimit(b, [a, b], CRUISE)];
      expect(go.sort((x, y) => x - y)).toEqual([0, CRUISE]);
    }
  });
});

describe('TrafficAISystem at a junction', () => {
  const nodes: CityRoadNode[] = [
    { id: 0, x: 0, z: 200, neighbors: [1] },
    { id: 1, x: 0, z: 0, neighbors: [0, 2, 3, 4] },
    { id: 2, x: 0, z: -200, neighbors: [1] },
    { id: 3, x: 200, z: 0, neighbors: [1] },
    { id: 4, x: -200, z: 0, neighbors: [1] },
  ];
  /** A clock time at which northbound traffic at the junction sees `light`. */
  const timeWhen = (light: string): number => {
    for (let t = 0; t < SIGNAL_CYCLE_SEC; t += 0.05) if (signalLight(nodes[1], 'ns', t) === light) return t;
    throw new Error('no such phase');
  };

  /** Northbound cars in the right-hand lane at the given z, heading for the junction at z=0. */
  function setup(startZs: number[]) {
    const world = new ECSWorld();
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([]);
    world.setResource(
      CityResource,
      new CityResource({ spatialGrid, roadGraph: { nodes } } as unknown as CityWorld),
    );
    const player = new RaycastVehicle(300, 0.85, 300, 0);
    player.applyArchetype(getVehicleArchetype('kestrel_gt'));
    world.addComponent(
      world.createEntity(),
      PlayerVehicleComponent,
      new PlayerVehicleComponent(player),
    );
    const traffic = new TrafficAISystem();
    traffic.density = 1;
    world.addFixedSystem(traffic).addFixedSystem(new AgentLocomotionSystem());
    const bodies = startZs.map((z) => {
      const b: AgentPhysicsBody = {
        position: vec3.create(4.2, 0.7, z),
        velocity: vec3.create(),
        mass: 1400,
        radius: 1.7,
        stunTimer: 0,
        headingRad: 0,
      };
      const id = world.createEntity();
      world
        .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(b))
        .addComponent(id, SteeringComponent, new SteeringComponent())
        .addComponent(id, ActiveComponent, new ActiveComponent(true))
        .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
        .addComponent(id, TrafficBrainComponent, new TrafficBrainComponent('buggy98', CRUISE));
      return b;
    });
    return { world, bodies };
  }

  /** Run with the clock frozen at `t` so the light holds. */
  const run = (world: ECSWorld, seconds: number, t: number) => {
    for (let i = 0; i < seconds * 60; i++) world.stepFixed(1 / 60, t);
  };

  test('a car stops at the stop line on red', () => {
    const { world, bodies } = setup([120]);
    run(world, 20, timeWhen('red'));
    const [car] = bodies;
    expect(car.position.z).toBeGreaterThan(STOP_LINE_M - 1.5);
    expect(car.position.z).toBeLessThan(STOP_LINE_M + 3);
    expect(Math.hypot(car.velocity.x, car.velocity.z)).toBeLessThan(0.5);
  });

  test('the same car drives through on green', () => {
    const { world, bodies } = setup([120]);
    run(world, 18, timeWhen('green'));
    // Past the junction: either straight on, or turned off along the cross street.
    expect(Math.hypot(bodies[0].position.x, bodies[0].position.z)).toBeGreaterThan(30);
    expect(bodies[0].position.z).toBeLessThan(STOP_LINE_M);
  });

  test('a second car queues behind the first instead of driving into it', () => {
    const { world, bodies } = setup([60, 110]);
    run(world, 25, timeWhen('red'));
    const [lead, follower] = bodies;
    const gap = follower.position.z - lead.position.z;
    expect(gap).toBeGreaterThan(6);
    expect(gap).toBeLessThan(14);
    expect(Math.hypot(follower.velocity.x, follower.velocity.z)).toBeLessThan(0.5);
  });
});

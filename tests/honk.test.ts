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
import { AgentImpactEvent, HonkEvent } from '../src/ecs/events';
import { CityResource } from '../src/ecs/resources';
import { vec3 } from '../src/engine/math';
import { AgentPhysicsBody, RaycastVehicle, SpatialHashGrid } from '../src/engine/physics';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';
import {
  createHonkState,
  HONK_COOLDOWN_SEC,
  HONK_DELAY_SEC,
  HONK_HEAR_RADIUS_M,
  honkPan,
  honkVolume,
  stepHonk,
} from '../src/game/honkRules';
import { getVehicleArchetype } from '../src/game/vehicles';

const DT = 1 / 60;

function runFor(seconds: number, f: () => boolean): number {
  let n = 0;
  for (let i = 0; i < Math.round(seconds / DT); i++) if (f()) n++;
  return n;
}

describe('honk rules', () => {
  test('the player in the way gets honked at after a short wait, then not again for a while', () => {
    const s = createHonkState();
    const honks = runFor(HONK_DELAY_SEC.player - 0.1, () => stepHonk(s, 'player', false, DT));
    expect(honks).toBe(0);
    expect(runFor(0.2, () => stepHonk(s, 'player', false, DT))).toBe(1);
    expect(runFor(HONK_COOLDOWN_SEC - 0.5, () => stepHonk(s, 'player', false, DT))).toBe(0);
  });

  test('traffic hold-ups take longer to annoy, and a clear road resets the wait', () => {
    const s = createHonkState();
    expect(runFor(HONK_DELAY_SEC.traffic - 0.5, () => stepHonk(s, 'traffic', false, DT))).toBe(0);
    stepHonk(s, null, false, DT);
    expect(runFor(HONK_DELAY_SEC.traffic - 0.5, () => stepHonk(s, 'traffic', false, DT))).toBe(0);
  });

  test('getting rammed honks at once', () => {
    expect(stepHonk(createHonkState(), null, true, DT)).toBe(true);
  });

  test('horns fade with distance and pan to the side they are on', () => {
    expect(honkVolume(0)).toBe(1);
    expect(honkVolume(HONK_HEAR_RADIUS_M / 2)).toBeLessThan(0.5);
    expect(honkVolume(HONK_HEAR_RADIUS_M + 1)).toBe(0);
    // Looking north (-z): +x is to the right.
    expect(honkPan(0, 0, 0, -1, 10, 0)).toBeCloseTo(1, 5);
    expect(honkPan(0, 0, 0, -1, -10, 0)).toBeCloseTo(-1, 5);
    expect(honkPan(0, 0, 0, -1, 0, -10)).toBeCloseTo(0, 5);
  });
});

/**
 * An eastbound car on a straight road (right-hand lane, z = 4.2) with the
 * player parked at `playerX`; optionally a parked car in the oncoming lane.
 * Runs `seconds` with the clock frozen and reports honks and where the car ended up.
 */
function drive(opts: { playerX: number; seconds: number; ram?: boolean; oncomingParkedX?: number }) {
  const nodes: CityRoadNode[] = [
    { id: 0, x: -150, z: 0, neighbors: [1] },
    { id: 1, x: 150, z: 0, neighbors: [0] },
  ];
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build([]);
  world.setResource(
    CityResource,
    new CityResource({ spatialGrid, roadGraph: { nodes, loopWaypoints: [] } } as unknown as CityWorld),
  );
  const player = new RaycastVehicle(opts.playerX, 0.85, 4.2, 0);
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
  const body = (x: number, z: number, heading: number): AgentPhysicsBody => ({
    position: vec3.create(x, 0.7, z),
    velocity: vec3.create(),
    mass: 1400,
    radius: 1.7,
    stunTimer: 0,
    headingRad: heading,
  });
  const car = body(-60, 4.2, -Math.PI * 0.5);
  const id = world.createEntity();
  world
    .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(car))
    .addComponent(id, SteeringComponent, new SteeringComponent())
    .addComponent(id, ActiveComponent, new ActiveComponent(true))
    .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
    .addComponent(id, TrafficBrainComponent, new TrafficBrainComponent('buggy98', 15));
  if (opts.oncomingParkedX !== undefined) {
    // A parked car in the oncoming lane: an obstacle with steering but no brain, so it never moves.
    const parked = world.createEntity();
    world
      .addComponent(
        parked,
        KinematicBodyComponent,
        new KinematicBodyComponent(body(opts.oncomingParkedX, -4.2, Math.PI * 0.5)),
      )
      .addComponent(parked, SteeringComponent, new SteeringComponent())
      .addComponent(parked, ActiveComponent, new ActiveComponent(true));
  }
  let honks = 0;
  let maxLeft = 0;
  for (let i = 0; i < Math.round(opts.seconds / DT); i++) {
    if (opts.ram && i === 10) world.events.send(AgentImpactEvent, new AgentImpactEvent(id, 8));
    world.stepFixed(DT, 0);
    honks += world.events.read(HonkEvent).filter((h) => h.entity === id).length;
    maxLeft = Math.max(maxLeft, 4.2 - car.position.z);
  }
  return { honks, car, maxLeft };
}

describe('traffic honking', () => {
  test('a car held up by the parked player honks', () => {
    expect(drive({ playerX: -40, seconds: 3 }).honks).toBeGreaterThanOrEqual(1);
  });

  test('a car with a clear road never honks', () => {
    expect(drive({ playerX: 500, seconds: 10 }).honks).toBe(0);
  });

  test('a rammed car honks right away', () => {
    expect(drive({ playerX: 500, seconds: 0.5, ram: true }).honks).toBe(1);
  });
});

describe('traffic swerving', () => {
  test('a car pulls out around the parked player and carries on in its lane', () => {
    const { car, maxLeft } = drive({ playerX: -40, seconds: 9 });
    expect(maxLeft).toBeGreaterThan(5); // went over into the next lane
    expect(car.position.x).toBeGreaterThan(-20); // got past the player
    expect(Math.abs(car.position.z - 4.2)).toBeLessThan(1.5); // and back in its own lane
  });

  test('it waits behind instead when the oncoming lane is taken', () => {
    const { car, maxLeft } = drive({ playerX: -40, seconds: 12, oncomingParkedX: -30 });
    expect(maxLeft).toBeLessThan(2);
    expect(car.position.x).toBeLessThan(-40);
  });
});

describe('player horn', () => {
  test('has a default key that no other action uses', async () => {
    const { DEFAULT_KEY_BINDINGS } = await import('../src/engine/input/types');
    const key = DEFAULT_KEY_BINDINGS.horn[0];
    expect(key).toBe('KeyB');
    const users = Object.values(DEFAULT_KEY_BINDINGS).filter((keys) => keys.includes(key));
    expect(users).toHaveLength(1);
  });
});

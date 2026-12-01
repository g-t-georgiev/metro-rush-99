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

describe('traffic honking', () => {
  /** An eastbound car on a straight road with the player parked at `playerX`; counts honks over `seconds`. */
  function honksWithPlayerAt(playerX: number, seconds: number, ram = false): number {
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
    const player = new RaycastVehicle(playerX, 0.85, 4.2, 0);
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
      position: vec3.create(-60, 0.7, 4.2),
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
    let honks = 0;
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      if (ram && i === 10) world.events.send(AgentImpactEvent, new AgentImpactEvent(id, 8));
      world.stepFixed(DT, 0);
      honks += world.events.read(HonkEvent).filter((h) => h.entity === id).length;
    }
    return honks;
  }

  test('a car stuck behind the parked player honks, a few times over half a minute', () => {
    const n = honksWithPlayerAt(-40, 30);
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(Math.ceil(30 / HONK_COOLDOWN_SEC));
  });

  test('a car with a clear road never honks', () => {
    expect(honksWithPlayerAt(500, 10)).toBe(0);
  });

  test('a rammed car honks right away', () => {
    expect(honksWithPlayerAt(500, 0.5, true)).toBe(1);
  });
});

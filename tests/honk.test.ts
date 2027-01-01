import { carsTouch } from '@metro/sim/ecs/traffic/wayPast';
import type { CarFootprint } from '@metro/sim/game/trafficRules';
import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem } from '@metro/sim/ecs/agentSystems';
import { TrafficAISystem } from '@metro/sim/ecs/aiSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PlayerVehicleComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from '@metro/sim/ecs/components';
import { AgentImpactEvent, HonkEvent } from '@metro/sim/ecs/events';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, RaycastVehicle, SpatialHashGrid } from '@metro/sim/engine/physics';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';
import {
  createHonkState,
  HONK_COOLDOWN_SEC,
  HONK_DELAY_SEC,
  HONK_HEAR_RADIUS_M,
  honkPan,
  honkVolume,
  stepHonk,
} from '@metro/sim/game/honkRules';
import { trafficProfile } from '@metro/sim/game/content/trafficProfiles';
import { signalLight, waitsItsTurn } from '@metro/sim/game/trafficRules';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';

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
function drive(opts: { playerX: number; seconds: number; ram?: boolean; person?: { x: number; z: number }; clockRuns?: boolean; oncomingParkedX?: number; acrossTheWay?: boolean; oncomingFromX?: number; junction?: boolean; light?: 'green' | 'red'; startX?: number; playerYaw?: number; onStep?: (car: AgentPhysicsBody, light: string) => void }) {
  const nodes: CityRoadNode[] = [
    { id: 0, x: -150, z: 0, neighbors: [1] },
    { id: 1, x: opts.junction ? 0 : 150, z: 0, neighbors: opts.junction ? [0, 2, 3, 4] : [0] },
  ];
  if (opts.junction) {
    nodes.push({ id: 2, x: 150, z: 0, neighbors: [1] }, { id: 3, x: 0, z: -150, neighbors: [1] }, { id: 4, x: 0, z: 150, neighbors: [1] });
  }
  // The clock stands still, so the light stays as it is.
  let clock = 0;
  if (opts.light) while (signalLight(nodes[1], 'ew', clock) !== opts.light) clock += 0.5;
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build([]);
  world.setResource(
    CityResource,
    new CityResource({ spatialGrid, roadGraph: { nodes } } as unknown as CityWorld),
  );
  const player = new RaycastVehicle(opts.playerX, 0.85, 4.2, opts.playerYaw ?? 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(
    world.createEntity(),
    PlayerVehicleComponent,
    new PlayerVehicleComponent(player),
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
  const car = body(opts.startX ?? -60, 4.2, -Math.PI * 0.5);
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
        new KinematicBodyComponent(opts.acrossTheWay ? body(opts.oncomingParkedX, -1.6, 0) : body(opts.oncomingParkedX, -4.2, Math.PI * 0.5)),
      )
      .addComponent(parked, SteeringComponent, new SteeringComponent())
      .addComponent(parked, ActiveComponent, new ActiveComponent(true));
  }
  // Someone driving up the other lane.
  const other = opts.oncomingFromX === undefined ? null : body(opts.oncomingFromX, -4.2, Math.PI * 0.5);
  if (other) {
    const oid = world.createEntity();
    world
      .addComponent(oid, KinematicBodyComponent, new KinematicBodyComponent(other))
      .addComponent(oid, SteeringComponent, new SteeringComponent())
      .addComponent(oid, ActiveComponent, new ActiveComponent(true));
  }
  if (opts.person) {
    // Someone who stays on the crossing.
    const { x, z } = opts.person;
    const walker = new PedestrianBrainComponent(vec3.create(x, 0, z), vec3.create(x, 0, z + 10), 1);
    Object.assign(walker, { crossing: true, walkT: 0.5, position: vec3.create(x, 0, z), prevPosition: vec3.create(x, 0, z) });
    world.addComponent(world.createEntity(), PedestrianBrainComponent, walker);
  }
  let honks = 0;
  let firstHonk = Infinity;
  let pulledOut = Infinity;
  let maxLeft = 0;
  for (let i = 0; i < Math.round(opts.seconds / DT); i++) {
    if (opts.ram && i === 10) world.events.send(AgentImpactEvent, new AgentImpactEvent(id, 8));
    if (other) {
      other.position.x = opts.oncomingFromX! - 14 * i * DT;
      other.velocity.x = -14;
    }
    world.stepFixed(DT, opts.clockRuns ? clock + i * DT : clock);
    const brain = world.requireComponent(id, TrafficBrainComponent);
    if (brain.swerveTimer > 0) pulledOut = Math.min(pulledOut, i * DT);
    honks += world.events.read(HonkEvent).filter((h) => h.entity === id).length;
    if (honks > 0) firstHonk = Math.min(firstHonk, i * DT);
    opts.onStep?.(car, signalLight(nodes[1], 'ew', opts.clockRuns ? clock + i * DT : clock));
    maxLeft = Math.max(maxLeft, 4.2 - car.position.z);
  }
  return { honks, firstHonk, pulledOut, car, maxLeft };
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

  test('it goes round without touching the player', () => {
    let nearest = Infinity;
    const player = { x: -40, z: 4.2 };
    drive({ playerX: player.x, playerYaw: -Math.PI / 2, seconds: 9, onStep: (car) => (nearest = Math.min(nearest, Math.abs(car.position.x - player.x) < 4 ? Math.abs(car.position.z - player.z) : Infinity)) });
    expect(nearest).toBeGreaterThan(1.9);
  });

  test('it lets someone coming the other way past first', () => {
    // At 50 km/h, still out of the old 32 m look ahead when the wait is over, but there before it is back.
    const { pulledOut } = drive({ playerX: -40, seconds: 12, oncomingFromX: 55 });
    const passedAt = (55 + 40) / 14;
    expect(pulledOut).toBeGreaterThan(passedAt);
    expect(pulledOut).toBeLessThan(Infinity);
  });

  test('it waits behind instead when what stands on the other side leaves no room', () => {
    const { car, maxLeft } = drive({ playerX: -40, seconds: 12, oncomingParkedX: -40, acrossTheWay: true });
    expect(maxLeft).toBeLessThan(2);
    expect(car.position.x).toBeLessThan(-40);
  });

  test('it goes between them when there is room, and touches neither', () => {
    // Both stand still: nobody comes the other way, and there are over five metres between them.
    const boxOf = (x: number, z: number, headingRad: number, halfWidth = 0.95, halfLength = 2): CarFootprint => ({ x, y: 0.7, z, headingRad, halfWidth, halfLength });
    const parked = new RaycastVehicle(0, 0, 0, 0);
    parked.applyArchetype(getVehicleArchetype('kestrel_gt'));
    const { halfWidth, halfLength } = parked.config;
    const others = [boxOf(-40, 4.2, -Math.PI / 2, halfWidth, halfLength), boxOf(-30, -4.2, Math.PI / 2)];
    let touched = false;
    const { car } = drive({
      playerX: -40, playerYaw: -Math.PI / 2, seconds: 14, oncomingParkedX: -30,
      onStep: ({ position: { x, z }, headingRad }) => {
        touched ||= others.some((o) => carsTouch(boxOf(x, z, headingRad), o, 0.1));
      },
    });
    expect(car.position.x).toBeGreaterThan(-20);
    expect(touched).toBe(false);
  });
});

describe('behind the player at a junction', () => {
  // The junction's middle is at x = 0; the player stands some way before it.
  const atLight = (light: 'green' | 'red', playerX: number, seconds: number, more: Partial<Parameters<typeof drive>[0]> = {}) => drive({ playerX, seconds, junction: true, light, startX: playerX - 25, ...more });
  const { fedUpSec } = trafficProfile('default').swerve;

  test('on red a car waits behind them, without a honk or pulling out', () => {
    for (const playerX of [-18, -24]) {
      const { honks, maxLeft, pulledOut, car } = atLight('red', playerX, 20);
      expect(honks).toBe(0);
      expect(pulledOut).toBe(Infinity);
      expect(maxLeft).toBeLessThan(0.5);
      expect(car.position.x).toBeLessThan(playerX - 4);
    }
  });

  test('on green it honks, but stays behind for the first while when it could not be back in its lane before the junction', () => {
    expect(fedUpSec).toBe(10);
    const { honks, pulledOut, maxLeft } = atLight('green', -20, fedUpSec);
    expect(honks).toBeGreaterThanOrEqual(1);
    expect(pulledOut).toBe(Infinity);
    expect(maxLeft).toBeLessThan(0.5);
  });

  test('after that while it goes round, back in its lane in the junction, without touching them', () => {
    let nearest = Infinity;
    const { pulledOut, maxLeft, car } = atLight('green', -20, 20, {
      playerYaw: -Math.PI / 2,
      onStep: (c) => (nearest = Math.min(nearest, Math.abs(c.position.x + 20) < 4 ? Math.abs(c.position.z - 4.2) : Infinity)),
    });
    expect(pulledOut).toBeGreaterThan(fedUpSec);
    expect(maxLeft).toBeGreaterThan(5);
    expect(nearest).toBeGreaterThan(1.9);
    expect(car.position.x).toBeGreaterThan(-8);
  });

  test('but never on red, however long it takes', () => {
    expect(atLight('red', -20, 40).pulledOut).toBe(Infinity);
  });

  test('nor against someone coming the other way, or standing in the way out', () => {
    expect(atLight('green', -20, 40, { oncomingParkedX: -20, acrossTheWay: true }).pulledOut).toBe(Infinity);
    // Comes through the junction just when it would pull out.
    const { pulledOut } = atLight('green', -20, 30, { oncomingFromX: 14 * 13 });
    expect(pulledOut).toBeGreaterThan(13 + 20 / 14);
    expect(pulledOut).toBeLessThan(Infinity);
  });

  test('nor with someone on the crossing', () => {
    for (const z of [4.2, -4.2]) expect(atLight('green', -20, 40, { person: { x: -10, z } }).pulledOut).toBe(Infinity);
  });

  test('nor when the light would change before it is through', () => {
    // The light changes as it does in the game; a green phase is shorter than the wait, so it goes at the next one.
    const over = new Set<string>();
    const { pulledOut, car } = atLight('green', -20, 60, { clockRuns: true, onStep: (c, light) => c.position.x < -8 && c.position.z < 2 && over.add(light) });
    expect(pulledOut).toBeGreaterThan(fedUpSec);
    expect(car.position.x).toBeGreaterThan(-8);
    expect([...over]).toEqual(['green']);
  });

  test('on green further back it honks first, and goes round only after a good while', () => {
    const { firstHonk, pulledOut, car } = atLight('green', -48, 14);
    expect(firstHonk).toBeLessThan(5);
    expect(pulledOut).toBeGreaterThan(firstHonk + 3);
    expect(pulledOut).toBeGreaterThan(trafficProfile('default').swerve.afterGreenSec);
    expect(car.position.x).toBeGreaterThan(-40);
  });

  test('a player queueing behind a standing car waits like everyone else, whatever the light', () => {
    const ahead = [{ x: -26, z: 0, speedMs: 0 }];
    expect(waitsItsTurn(-33, 0, 0, 1, 0, 25, 'green', ahead)).toBe(true);
    expect(waitsItsTurn(-33, 0, 0, 1, 0, 25, 'green', [{ ...ahead[0], speedMs: 8 }])).toBe(false);
    // One that faces the player is no queue: it waits for the very driver who asks.
    expect(waitsItsTurn(-33, 0, 0, 1, 0, 25, 'green', [{ ...ahead[0], headingRad: -Math.PI / 2 }])).toBe(true);
    expect(waitsItsTurn(-33, 0, 0, 1, 0, 25, 'green', [{ ...ahead[0], headingRad: Math.PI / 2 }])).toBe(false);
    expect(waitsItsTurn(-33, 0, 0, 1, 0, 25, 'red', [])).toBe(false); // parked, well short of the line
    expect(waitsItsTurn(-15, 0, 0, 1, 0, 5, 'red', [])).toBe(true);
  });
});

describe('player horn', () => {
  test('has a default key that no other action uses', async () => {
    const { DEFAULT_KEY_BINDINGS } = await import('@metro/sim/engine/input/types');
    const key = DEFAULT_KEY_BINDINGS.horn[0];
    expect(key).toBe('KeyB');
    const users = Object.values(DEFAULT_KEY_BINDINGS).filter((keys) => keys.includes(key));
    expect(users).toHaveLength(1);
  });
});

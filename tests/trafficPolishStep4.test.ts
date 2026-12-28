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
import { HonkEvent } from '@metro/sim/ecs/events';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import {
  AgentPhysicsBody,
  createBoxCollider,
  RaycastVehicle,
  SpatialHashGrid,
  StaticCollider,
} from '@metro/sim/engine/physics';
import { DIFFICULTY_LEVELS, difficultyLevel } from '@metro/sim/game/content/difficulty';
import { holdsUpPlayer, type OnRoad, type PlayerSeen } from '@metro/sim/ecs/traffic/makeWay';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import {
  detectCrossroadYield,
  headOnThreat,
  GRIDLOCK_TIMEOUT_SEC,
  sampleTurnSpline,
  SIGNAL_CYCLE_SEC,
  signalLight,
  signalOffsetSec,
  STOP_LINE_M,
  YIELD_CURB_EXTRA_M,
} from '@metro/sim/game/trafficRules';
import type { CityRoadNode, CityWorld } from '../src/game/cityBuilder';

function createBaseWorld(nodes: CityRoadNode[], colliders: StaticCollider[] = []) {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(colliders);
  const edges = nodes.flatMap((n) =>
    n.neighbors.map((nb) => ({
      from: n.id,
      to: nb,
      halfWidth: 8,
      laneOffsetM: 4.2,
    })),
  );
  world.setResource(
    CityResource,
    new CityResource({ spatialGrid, roadGraph: { nodes, edges } } as unknown as CityWorld),
  );
  const player = new RaycastVehicle(4.2, 0.7, 30, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));
  const traffic = new TrafficAISystem();
  traffic.density = 1;
  world.addFixedSystem(traffic).addFixedSystem(new AgentLocomotionSystem());
  return { world, player };
}

function addTrafficCar(
  world: ECSWorld,
  cur: number,
  tgt: number,
  x: number,
  y: number,
  z: number,
  headingRad = 0,
  laneOffset = 4.2,
) {
  const body: AgentPhysicsBody = {
    position: vec3.create(x, y, z),
    velocity: vec3.create(),
    mass: 1400,
    radius: 1.7,
    stunTimer: 0,
    headingRad,
  };
  const id = world.createEntity();
  const brain = new TrafficBrainComponent('buggy98', 15);
  const route = new RouteFollowerComponent(cur, tgt, laneOffset);
  world
    .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body))
    .addComponent(id, SteeringComponent, new SteeringComponent())
    .addComponent(id, ActiveComponent, new ActiveComponent(true))
    .addComponent(id, RouteFollowerComponent, route)
    .addComponent(id, TrafficBrainComponent, brain);
  return { id, body, brain, route };
}

function addPedestrian(world: ECSWorld, x: number, y: number, z: number) {
  const id = world.createEntity();
  const ped = new PedestrianBrainComponent(
    { x, y, z },
    { x, y, z: z - 20 },
    1.2,
  );
  world.addComponent(id, PedestrianBrainComponent, ped);
  return { id, ped };
}

describe('Step 4 — green-wave signal coordination', () => {
  test('signalOffsetSec progresses smoothly with position mod SIGNAL_CYCLE_SEC', () => {
    const a: CityRoadNode = { id: 1, x: 0, z: 0, neighbors: [2, 3, 4, 5] };
    const b: CityRoadNode = { id: 2, x: 150, z: 0, neighbors: [1, 3, 4, 5] };
    const c: CityRoadNode = { id: 3, x: -150, z: 0, neighbors: [1, 2, 4, 5] };
    const oa = signalOffsetSec(a);
    const ob = signalOffsetSec(b);
    const oc = signalOffsetSec(c);

    expect(oa).toBe(0);
    expect(ob).toBeCloseTo(10 % SIGNAL_CYCLE_SEC, 5);
    expect(oc).toBeGreaterThanOrEqual(0);
    expect(oc).toBeLessThan(SIGNAL_CYCLE_SEC);
    // Negative coordinates wrap cleanly into [0, SIGNAL_CYCLE_SEC).
    expect(oc).toBeCloseTo(((SIGNAL_CYCLE_SEC - 10) % SIGNAL_CYCLE_SEC + SIGNAL_CYCLE_SEC) % SIGNAL_CYCLE_SEC, 5);
  });
});

describe('Step 4 — smooth cubic Bézier lane turn splines', () => {
  test('returns null on straight roads and gentle bends', () => {
    const cur = { x: 0, z: 100 };
    const tgt = { x: 0, z: 0 };
    const straight = { x: 0, z: -100 };
    const gentle = { x: 15, z: -100 };
    expect(sampleTurnSpline(cur, tgt, straight, 4.2, 8, 92, 12)).toBeNull();
    expect(sampleTurnSpline(cur, tgt, gentle, 4.2, 8, 92, 12)).toBeNull();
  });

  test('produces smooth right-hand lane points around a 90° right turn', () => {
    const cur = { x: 0, z: 100 };
    const tgt = { x: 0, z: 0 };
    const nxt = { x: 100, z: 0 }; // eastbound right turn
    const ptStart = sampleTurnSpline(cur, tgt, nxt, 4.2, 8, 86, 10);
    const ptMid = sampleTurnSpline(cur, tgt, nxt, 4.2, 8, 96, 10);
    const ptExit = sampleTurnSpline(cur, tgt, nxt, 4.2, 8, 100, 14);
    expect(ptStart).not.toBeNull();
    expect(ptMid).not.toBeNull();
    expect(ptExit).not.toBeNull();
    // Curves outward into the eastbound right-hand lane (+x, +z), never jumping to opposite lane.
    expect(ptMid!.x).toBeGreaterThan(ptStart!.x);
    expect(ptExit!.x).toBeGreaterThan(ptMid!.x);
    expect(ptExit!.z).toBeGreaterThan(0);
  });
});

/** A driver at `x`, `z` on a road that runs towards -z, and the player at 0, 0 driving that way. */
const NORMAL = difficultyLevel('normal').makeWay;
const onRoad = (x: number, z: number, over: Partial<OnRoad> = {}): OnRoad => ({ self: { x, y: 0.7, z, headingRad: 0, speedMs: 0, halfWidth: 0.9, halfLength: 2.2 }, dirX: 0, dirZ: -1, lane: 4.2, from: 4.2, halfRoad: 8, oneWay: false, toJunction: 100, ...over });
const seen = (over: Partial<PlayerSeen> = {}): PlayerSeen => ({ x: 0, y: 0.7, z: 0, velX: 0, velZ: -20, fwdX: 0, fwdZ: -1, halfWidth: 0.9, halfLength: 2.2, ...over });

describe('Step 4 — player yield & crossroad yield detectors', () => {
  test('only a car in the way of a player who comes up on it, or honks at it, makes way', () => {
    const wants = (at: OnRoad, p = seen(), honked = false) => holdsUpPlayer(at, p, honked, NORMAL);
    expect(wants(onRoad(0, -18))).toBe(true);
    expect(wants(onRoad(1.8, -18))).toBe(true);
    // One coming the other way gets out of the way by the rule for that.
    expect(wants(onRoad(0, -18, { dirZ: 1 }))).toBe(false);
    expect(headOnThreat({ x: 0, y: 0.7, z: -18, headingRad: Math.PI }, { x: 0, y: 0.7, z: 0 }, { x: 0, z: -20 }, { x: 0, z: -1 })).not.toBeNull();
    // A slow player, a far car, the next lane, the deck above, one already beside or passed, one that is as fast.
    const slow = seen({ velZ: -3 });
    expect(wants(onRoad(0, -18), slow)).toBe(false);
    expect(wants(onRoad(0, -70))).toBe(false);
    for (const x of [3.5, -3.5, 10]) for (const honked of [false, true]) expect(wants(onRoad(x, -18), seen(), honked)).toBe(false);
    expect(wants(onRoad(0, -18, { self: { ...onRoad(0, -18).self, y: 7.5 } }), seen(), true)).toBe(false);
    for (const z of [-2, 2, 18]) expect(wants(onRoad(0, z), seen(), true)).toBe(false);
    expect(wants(onRoad(0, -18, { self: { ...onRoad(0, -18).self, speedMs: 19 } }))).toBe(false);
    // The horn works at any speed, on cars ahead and no further than it carries.
    expect(wants(onRoad(0, -18), slow, true)).toBe(true);
    expect(wants(onRoad(0, -18 - NORMAL.honkM), slow, true)).toBe(false);
  });

  test('the harder the level, the later they make way', () => {
    const [easy, normal, hard] = DIFFICULTY_LEVELS.map((l) => l.makeWay);
    for (const [a, b] of [[easy, normal], [normal, hard]]) {
      expect([a.honkM > b.honkM, a.aheadSec > b.aheadSec, a.signalSec < b.signalSec]).toEqual([true, true, true]);
    }
    const at = onRoad(0, -4.4 - 20 * ((normal.aheadSec + hard.aheadSec) / 2));
    expect([easy, normal, hard].map((t) => holdsUpPlayer(at, seen(), false, t))).toEqual([true, true, false]);
  });

  test('detectCrossroadYield brakes before stop line and clears past point of no return', () => {
    const node: CityRoadNode = { id: 1, x: 0, z: 0, neighbors: [0, 2, 3, 4] };
    const self = { x: 4.2, y: 0.7, z: 18, headingRad: 0 };
    const pPos = { x: -24, y: 0.7, z: 0 };
    const pVel = { x: 22, z: 0 }; // fast eastbound player toward junction

    expect(detectCrossroadYield(self, node, STOP_LINE_M + 8, pPos, pVel)).toBe('brake');
    expect(detectCrossroadYield(self, node, STOP_LINE_M - 3, pPos, pVel)).toBe('clear');
    // Same direction or elevated player does not trigger crossroad yield.
    expect(detectCrossroadYield(self, node, STOP_LINE_M + 8, { x: 4.2, y: 0.7, z: 30 }, { x: 0, z: -22 })).toBeNull();
    expect(detectCrossroadYield(self, node, STOP_LINE_M + 8, { x: -24, y: 7.5, z: 0 }, pVel)).toBeNull();
  });
});

describe('Step 4 — TrafficAISystem give-way, ESRB E pedestrian safety & anti-gridlock', () => {
  const groundNodes: CityRoadNode[] = [
    { id: 0, x: 0, z: 120, y: 0, neighbors: [1] },
    { id: 1, x: 0, z: -120, y: 0, neighbors: [0] },
  ];

  test('player honk triggers nearby ground car to pull onto clear curb/sidewalk apron', () => {
    const { world } = createBaseWorld(groundNodes);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 10, 0, 4.2);

    world.events.send(HonkEvent, new HonkEvent(-1, 4.2, 28, 1.12, 0.7));
    world.stepFixed(1 / 60, 0);

    expect(car.brain.yieldTimer).toBeGreaterThan(0);
    // halfWidth (8) + YIELD_CURB_EXTRA_M (1.6) - laneOffset (4.2) = 5.4, clamped to YIELD_MAX_SHIFT_M (3.8)
    expect(car.brain.yieldOffset).toBeGreaterThan(8 - 1.5 - 4.2); // beyond outer asphalt shoulder
    expect(YIELD_CURB_EXTRA_M).toBeGreaterThan(0);
  });

  /** A car at 4.2 (its lane) and the player coming up behind at `playerX`; every step, how far right the car is and what it signals. */
  function comeUpBehind(playerX: number, sec: number, drive?: (t: number, player: RaycastVehicle, car: { x: number; z: number }) => void) {
    const { world, player } = createBaseWorld(groundNodes);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 60);
    car.body.velocity.z = -12;
    vec3.set(player.position, playerX, 0.7, 90);
    vec3.set(player.velocity, 0, 0, -22);
    const log: { t: number; x: number; signal: number; gapM: number }[] = [];
    for (let t = 0; t < sec; t += 1 / 60) {
      drive?.(t, player, car.body.position);
      player.position.x += player.velocity.x / 60;
      player.position.z += player.velocity.z / 60;
      world.stepFixed(1 / 60, t);
      log.push({ t, x: car.body.position.x, signal: car.brain.signalDir, gapM: player.position.z - car.body.position.z });
    }
    return log;
  }

  test('it signals first, then moves over on the side away from the player, and comes back once they are past', () => {
    // Straight behind or a little left: to the curb. A little right: left, within its own side of the road.
    for (const [playerX, side] of [[4.2, 1], [3.2, 1], [5.4, -1]]) {
      const log = comeUpBehind(playerX, 9);
      const signalled = log.findIndex((l) => l.signal === side);
      const moved = log.findIndex((l) => (l.x - 4.2) * side > 0.15);
      expect(signalled).toBeGreaterThanOrEqual(0);
      expect(log[moved].t - log[signalled].t).toBeGreaterThanOrEqual(NORMAL.signalSec);
      expect(log.some((l) => l.signal === -side)).toBe(false);
      expect(Math.min(...log.map((l) => (l.x - 4.2) * side))).toBeGreaterThan(-0.4);
      expect(Math.min(...log.map((l) => l.x))).toBeGreaterThan(0.9);
      const passes = log.find((l) => l.gapM <= 0)!;
      expect((passes.x - 4.2) * side).toBeGreaterThan(1);
      expect(Math.abs(log[log.length - 1].x - 4.2)).toBeLessThan(0.6);
    }
  });

  test('someone in the next lane moves nobody, honking or not', () => {
    const log = comeUpBehind(0.4, 6);
    expect(Math.max(...log.map((l) => Math.abs(l.x - 4.2)))).toBeLessThan(0.2);
    expect(log.every((l) => l.signal === 0)).toBe(true);
  });

  test('a player who comes up on the side it is going to is never pressed: it stops moving that way', () => {
    // Comes up straight behind, then goes for the curb side as the car signals to go there.
    const log = comeUpBehind(4.2, 6, (t, player) => {
      player.velocity.z = -40;
      player.velocity.x = t > 0.3 && player.position.x < 7.4 ? 9 : 0;
    });
    const beside = log.filter((l) => Math.abs(l.gapM) < 4.4);
    expect(beside.length).toBeGreaterThan(5);
    const at = beside[0].x;
    expect(Math.max(...beside.map((l) => l.x))).toBeLessThan(at + 0.5);
    expect(Math.max(...beside.map((l) => l.x))).toBeLessThan(7.4 - 1.8);
  });

  test('refuses curb/sidewalk apron when a pedestrian is near it, falling back to clear shoulder', () => {
    const { world } = createBaseWorld(groundNodes);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 10, 0, 4.2);
    // Pedestrian standing right on the right-side curb/sidewalk apron beside the car.
    addPedestrian(world, 9.2, 0, 10);

    world.events.send(HonkEvent, new HonkEvent(-1, 4.2, 28, 1.12, 0.7));
    world.stepFixed(1 / 60, 0);

    const shoulderMax = 8 - 1.5 - 4.2; // 2.3 m
    expect(car.brain.yieldTimer).toBeGreaterThan(0);
    expect(car.brain.yieldOffset).toBeCloseTo(shoulderMax, 4);
  });

  test('returns 0 shift (brake in lane) when static barriers block both curb and shoulder', () => {
    const barrier = createBoxCollider(6.8, 0, 10, 1.4, 1.2, 20);
    const { world } = createBaseWorld(groundNodes, [barrier]);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 10, 0, 4.2);

    world.events.send(HonkEvent, new HonkEvent(-1, 4.2, 28, 1.12, 0.7));
    world.stepFixed(1 / 60, 0);

    expect(car.brain.yieldTimer).toBeGreaterThan(0);
    expect(car.brain.yieldOffset).toBe(0);
  });

  test('headOnThreat sees a car coming down its lane in time, and leaves cars that keep to theirs alone', () => {
    const self = { x: 3.5, y: 0.7, z: 0, headingRad: 0, speedMs: 14 };
    const fwd = { x: 0, z: 1 };
    const at = (x: number, z: number, speed = 14, y = 0.7) => headOnThreat(self, { x, y, z }, { x: 0, z: speed }, fwd);
    expect(at(3.5, -80)).not.toBeNull();
    expect(at(3.5, -40)).not.toBeNull();
    // Its own lane, wide road and narrow; too far; crawling; on the deck above; already past.
    expect(at(-3.5, -40)).toBeNull();
    expect(at(-1.3, -40)).toBeNull();
    expect(at(3.5, -140)).toBeNull();
    expect(at(3.5, -40, 3)).toBeNull();
    expect(at(3.5, -40, 14, 7.5)).toBeNull();
    expect(at(3.5, 10)).toBeNull();
    // Turned away to dodge, it still minds the car coming down its old lane.
    const turned = { ...self, x: 5.5, headingRad: -0.35 };
    expect(headOnThreat(turned, { x: 3.5, y: 0.7, z: -50 }, { x: 0, z: 14 }, fwd, true)).not.toBeNull();
  });

  /** The player `ahead` metres in front of a car at (4.2, 10) and driving at it: how far right it means to go. */
  function headOnShift(pedAt: number | null, colliders: StaticCollider[] = []): number {
    const { world, player } = createBaseWorld(groundNodes, colliders);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 10, 0, 4.2);
    if (pedAt !== null) addPedestrian(world, pedAt, 0, -5);
    player.position.x = 4.2;
    player.position.z = -40;
    player.velocity.z = 14;
    // Facing +z, at the car.
    player.rotation.x = 0;
    player.rotation.y = 1;
    player.rotation.z = 0;
    player.rotation.w = 0;
    world.stepFixed(1 / 60, 0);
    expect(car.brain.dodging).toBe(true);
    return car.brain.yieldOffset;
  }

  test('a car met head on gets over to the right, but not where someone stands or a wall is', () => {
    expect(headOnShift(null)).toBeCloseTo(3.8, 4);
    // Someone further along, on the pavement: less far, so it passes clear of them.
    const past = headOnShift(9.4);
    expect(past).toBeGreaterThan(0);
    expect(past).toBeLessThan(3.8);
    // Someone on the road beside its lane, or a barrier there: brake in the lane.
    expect(headOnShift(6.2)).toBe(0);
    expect(headOnShift(null, [createBoxCollider(6.8, 0, 0, 1.4, 1.2, 40)])).toBe(0);
  });

  test('elevated deck cars never pull onto curb aprons on honk', () => {
    const deckNodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 120, y: 7, neighbors: [1] },
      { id: 1, x: 0, z: -120, y: 7, neighbors: [0] },
    ];
    const { world } = createBaseWorld(deckNodes);
    const car = addTrafficCar(world, 0, 1, 4.2, 7.7, 10, 0, 4.2);

    world.events.send(HonkEvent, new HonkEvent(-1, 4.2, 28, 1.12, 7.7));
    world.stepFixed(1 / 60, 0);

    expect(car.brain.yieldTimer).toBe(0);
    expect(car.brain.yieldOffset).toBe(0);
  });

  test('anti-gridlock timer triggers junction drain after GRIDLOCK_TIMEOUT_SEC on green', () => {
    const juncNodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 120, y: 0, neighbors: [1] },
      { id: 1, x: 0, z: 0, y: 0, neighbors: [0, 2, 3, 4] },
      { id: 2, x: 0, z: -120, y: 0, neighbors: [1] },
      { id: 3, x: 120, z: 0, y: 0, neighbors: [1] },
      { id: 4, x: -120, z: 0, y: 0, neighbors: [1] },
    ];
    let greenTime = 0;
    for (let t = 0; t < SIGNAL_CYCLE_SEC; t += 0.1) {
      if (signalLight(juncNodes[1], 'ns', t) === 'green') {
        greenTime = t;
        break;
      }
    }
    const { world } = createBaseWorld(juncNodes);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 20, 0, 4.2);
    // Crossing car holding the box right ahead keeps our car dead-stopped on green.
    addTrafficCar(world, 4, 1, 4.2, 0.7, 4, -Math.PI / 2, 0);
    // Advance directly to just under the threshold, then step across it while keeping speed 0.
    car.brain.gridlockSec = GRIDLOCK_TIMEOUT_SEC - 0.01;
    vec3.set(car.body.velocity, 0, 0, 0);
    world.stepFixed(1 / 60, greenTime);
    vec3.set(car.body.velocity, 0, 0, 0);
    world.stepFixed(1 / 60, greenTime);

    expect(car.brain.gridlockClearTimer).toBeGreaterThan(0);
  });

  test('stationary car with sideways target never rotates in place', () => {
    const { world } = createBaseWorld(groundNodes);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 20, 0, 4.2);
    const startHeading = car.body.headingRad;
    // Drive zero speed while aiming directly sideways.
    const steer = world.requireComponent(car.id, SteeringComponent);
    steer.seek(20, 20, 0, 2.8);
    const loco = new AgentLocomotionSystem();
    for (let i = 0; i < 30; i++) {
      vec3.set(car.body.velocity, 0, 0, 0);
      steer.seek(20, 20, 0, 2.8);
      loco.update(world, { dt: 1 / 60, alpha: 1, elapsedTime: i / 60 });
    }
    expect(car.body.headingRad).toBe(startHeading);
  });

  test('pulling out from standstill rolls forward proportionally before turning', () => {
    const { world } = createBaseWorld(groundNodes);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 20, 0, 4.2);
    const loco = new AgentLocomotionSystem();
    const steer = world.requireComponent(car.id, SteeringComponent);
    const startZ = car.body.position.z;
    const dt = 1 / 60;

    // On tick 1 from speed 0, heading cannot change yet.
    steer.seek(18, 8, 8, 2.8);
    loco.update(world, { dt, alpha: 1, elapsedTime: 0 });
    expect(car.body.headingRad).toBe(0);

    // Over subsequent ticks, heading turns smoothly only while traveling forward.
    for (let i = 1; i < 30; i++) {
      const prevHeading = car.body.headingRad;
      const speedBefore = Math.hypot(car.body.velocity.x, car.body.velocity.z);
      steer.seek(18, 8, 8, 2.8);
      loco.update(world, { dt, alpha: 1, elapsedTime: i * dt });
      const dHeading = Math.abs(car.body.headingRad - prevHeading);
      const maxAllowed = (speedBefore / 4.0) * dt + 1e-6;
      expect(dHeading).toBeLessThanOrEqual(maxAllowed);
    }
    expect(car.body.position.z).toBeLessThan(startZ - 0.5);
    expect(Math.abs(car.body.headingRad)).toBeGreaterThan(0.05);
  });

  test('reversing out (backOut) never rotates in place at zero speed', () => {
    const { world } = createBaseWorld(groundNodes);
    const car = addTrafficCar(world, 0, 1, 4.2, 0.7, 20, 0, 4.2);
    const kin = world.requireComponent(car.id, KinematicBodyComponent);
    const steer = world.requireComponent(car.id, SteeringComponent);
    const loco = new AgentLocomotionSystem();
    const dt = 1 / 60;

    kin.reverseSec = 1.0;
    steer.seek(20, 0, 8, 2.8);
    loco.update(world, { dt, alpha: 1, elapsedTime: 0 });
    expect(car.body.headingRad).toBe(0);

    for (let i = 1; i < 25; i++) {
      loco.update(world, { dt, alpha: 1, elapsedTime: i * dt });
    }
    // Moved backward (+z) and turned smoothly while reversing.
    expect(car.body.position.z).toBeGreaterThan(20.5);
    expect(Math.abs(car.body.headingRad)).toBeGreaterThan(0.05);
  });
});

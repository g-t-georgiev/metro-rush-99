import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { PoliceWays } from '@metro/sim/ecs/police/policeWays';
import { vec3 } from '@metro/sim/engine/math';
import { type AgentPhysicsBody, SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import type { CitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import type { TrafficObstacle } from '@metro/sim/game/trafficRules';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

interface Cop { x: number; z: number; ms: number; headingRad?: number; wrecked?: boolean }
interface Scene {
  rules?: Partial<PoliceState['tuning']['ways']>;
  solids?: StaticCollider[];
  traffic?: TrafficObstacle[];
  goal?: [number, number];
  ms?: number;
}

const { vehicle: car } = new Simulation({ level: getLevel('midtown-classic'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
const box = (x0: number, x1: number, z0: number, z1: number): StaticCollider => ({ kind: 'box', min: { x: x0, y: 0, z: z0 }, max: { x: x1, y: 9, z: z1 } });
const post = (x: number, z: number): StaticCollider => box(x - 0.15, x + 0.15, z - 0.15, z + 0.15);

/** Cops on an open square, the player 100 m to the north (-z) and on the move: where the first one, whose car this is, steers after one look. */
function look(cops: Cop[], { rules = {}, solids = [], traffic = [], goal = [0, -100], ms = 40 }: Scene = {}) {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(solids);
  const state = new PoliceState();
  state.tuning = { ...state.tuning, ways: { ...state.tuning.ways, missShare: [0], ...rules } };
  const ids = cops.map(({ x, z, ms: ownMs, headingRad = 0, wrecked = false }, i) => {
    const id = world.createEntity();
    const body = { position: vec3.create(x, 0.6, z), velocity: vec3.create(-Math.sin(headingRad) * ownMs, 0, -Math.cos(headingRad) * ownMs), mass: 1400, radius: 1.7, halfWidth: 1, halfLength: 2.2, stunTimer: 0, headingRad } as AgentPhysicsBody;
    if (i === 0) car.reset(x, 0.6, z, headingRad);
    world.addComponent(id, PoliceBrainComponent, Object.assign(new PoliceBrainComponent(), CHASING, { wrecked }));
    world.addComponent(id, KinematicBodyComponent, i === 0 ? new KinematicBodyComponent(body, car) : new KinematicBodyComponent(body));
    if (i === 0) {
      // Only now: the component puts the car where its body is, standing.
      car.velocity.z = -ownMs;
      car.forwardSpeedMs = ownMs;
    }
    const o = { x, y: 0.6, z, headingRad, speedMs: ownMs, halfLength: 2.2, halfWidth: 1 };
    state.obstacles.push(o);
    state.obstacleOf.set(id, o);
    return id;
  });
  state.obstacles.push(...traffic);
  state.surroundings.begin();
  Object.assign(state, { step: { cops: ids, player: { position: vec3.create(0, 0.6, -100), velocity: vec3.create(0, 0, -30), rotation: { x: 0, y: 0, z: 0, w: 1 }, config: car.config } } });
  const steer = new SteeringComponent();
  steer.seek(goal[0], goal[1], ms, 3);
  const brain = world.requireComponent(ids[0], PoliceBrainComponent);
  new PoliceWays(state).steer(world, { spatialGrid } as unknown as CitySim, ids[0], 0, brain, world.requireComponent(ids[0], KinematicBodyComponent), steer, 1 / 60);
  return { side: brain.waySideM, x: steer.targetX, z: steer.targetZ, speed: steer.targetSpeed, postsClear: steer.postsClear };
}

const me: Cop = { x: 0, z: 0, ms: 20 };
const STRAIGHT_ON = { side: 0, x: 0, z: -100, speed: 40, postsClear: true };

describe('chasing cops look ahead for other cars', () => {
  test('round a cop or a wreck that stands on the way, straight on where nobody is', () => {
    expect(look([me])).toEqual(STRAIGHT_ON);
    for (const wrecked of [false, true]) {
      const way = look([me, { x: 0.4, z: -24, ms: 0, headingRad: 1.5, wrecked }]);
      expect(way.side).not.toBe(0);
      expect(Math.sign(way.x)).toBe(Math.sign(way.side));
      expect(way.speed).toBe(40);
    }
    expect(look([me, { x: 7, z: -24, ms: 0 }]).side).toBe(0);
  });

  test('minds where a car will be, not where it is', () => {
    // From the left, at the crossing by the time the cop is; and one on it now that is gone by then.
    const from = (x: number): TrafficObstacle => ({ x, y: 0.6, z: -22, headingRad: -Math.PI / 2, speedMs: 12, halfLength: 2.2, halfWidth: 1 });
    const meets = look([me], { traffic: [from(-12)] });
    expect(meets.side !== 0 || meets.speed < 40).toBe(true);
    expect(look([me], { traffic: [from(3)] })).toEqual(STRAIGHT_ON);
  });

  test('of two cops the one nearer to the player keeps its way', () => {
    expect(look([me, { x: 0.3, z: -14, ms: 9 }]).side).not.toBe(0);
    // The other way round: the one behind sees to it, even where the two meet.
    expect(look([me, { x: -3, z: 3, headingRad: -0.3, ms: 22 }])).toEqual(STRAIGHT_ON);
  });

  test('takes the side with room, and brakes where neither has any', () => {
    const block: Cop = { x: 0, z: -24, ms: 0, headingRad: Math.PI / 2 };
    const [left, right] = [box(-9, -3, -60, -2), box(3, 9, -60, -2)];
    expect(look([me, block], { solids: [left] }).side).toBeGreaterThan(0);
    // That it then hits neither is driven to the end in `wayChooser.test.ts`.
    expect(look([me, block], { solids: [left, right] }).speed).toBeLessThan(25);
  });

  test('one that misses them drives as before', () => {
    expect(look([me, { x: 0, z: -24, ms: 0 }], { rules: { missShare: [1] } })).toEqual(STRAIGHT_ON);
  });
});

describe('a chasing cop and the posts in its bend', () => {
  /** To the right: the bend leads past (2.2, -8.5), the straight line there does not. */
  const goal: [number, number] = [14, -14];
  const slow: Cop = { x: 0, z: 0, ms: 12 };

  test('no post on its way: it steers where it wanted to', () => {
    expect(look([slow], { goal, ms: 20, solids: [post(-6, -8)] })).toEqual({ side: 0, x: 14, z: -14, speed: 20, postsClear: true });
  });

  test('one that the bend leads into: it steers past it', () => {
    const steer = look([slow], { goal, ms: 20, solids: [post(1.5, -8)] });
    expect(Math.hypot(steer.x - goal[0], steer.z - goal[1])).toBeGreaterThan(1);
    // Still on toward where it was going.
    expect(steer.x * goal[0] + steer.z * goal[1]).toBeGreaterThan(0);
  });

  test('with posts all across it brakes, and its eyes stay on them', () => {
    const steer = look([slow], { goal: [0, -30], ms: 20, solids: Array.from({ length: 15 }, (_, i) => post(i * 1.6 - 11.2, -8)) });
    expect(steer.speed).toBeLessThan(12);
    expect(steer.postsClear).toBe(false);
  });
});

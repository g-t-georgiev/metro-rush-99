import { describe, expect, test } from 'bun:test';
import { policeTierNumbers } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import { KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { CarWatch } from '@metro/sim/ecs/police/carWatch';
import { PoliceDriving } from '@metro/sim/ecs/police/policeDriving';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { PostWatch } from '@metro/sim/ecs/police/postWatch';
import { carsTouch } from '@metro/sim/ecs/traffic/wayPast';
import { vec3 } from '@metro/sim/engine/math';
import { type AgentPhysicsBody, SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import type { CitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING, policeTuningFor } from '@metro/sim/game/content/policeTuning';
import type { TrafficObstacle } from '@metro/sim/game/trafficRules';
import { AiLookAhead, driveToward, vehicleHeading } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
type Use = PoliceState['tuning']['ways']['use'];
interface Scene {
  ms?: number;
  cars?: Partial<TrafficObstacle>[];
  /** (x, z) of lamp posts. */
  posts?: [number, number][];
  /** x from, x to, z from, z to. */
  walls?: [number, number, number, number][];
  /** Where the player is; they stand. */
  player?: [number, number];
  /** Where its goal is from this second on instead. */
  then?: { sec: number; x: number; z: number };
  ways?: Partial<PoliceState['tuning']['ways']>;
  contact?: SteeringComponent['contact'];
  sec?: number;
}

const sim = new Simulation({ level: getLevel('midtown-classic'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
const box = (x0: number, x1: number, z0: number, z1: number): StaticCollider => ({ kind: 'box', min: { x: x0, y: 0, z: z0 }, max: { x: x1, y: 6, z: z1 } });

/** A cop's car on an open square, heading north (-z) for the player: what it touches on its way there, how near it comes and how slow it gets. */
function drive(use: Use, { ms = 20, cars = [], posts = [], walls = [], player = [0, -160], ways = {}, contact = 'ignore', sec = 5, then }: Scene) {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  const solids = [...posts.map(([x, z]) => box(x - 0.15, x + 0.15, z - 0.15, z + 0.15)), ...walls.map((w) => box(...w))];
  spatialGrid.build(solids);
  const city = { spatialGrid } as unknown as CitySim;
  const state = new PoliceState();
  state.tuning = { ...state.tuning, ways: { ...state.tuning.ways, use, ...ways } };
  const car = sim.vehicle;
  car.reset(0, 0.6, 0, 0);
  car.repairAll();
  const body = { position: vec3.create(0, 0.6, 0), velocity: vec3.create(0, 0, -ms), headingRad: 0, mass: 1400, radius: 2, halfWidth: car.config.halfWidth, halfLength: car.config.halfLength, stunTimer: 0 } as AgentPhysicsBody;
  const kin = new KinematicBodyComponent(body, car);
  car.velocity.z = -ms;
  car.forwardSpeedMs = ms;
  const id = world.createEntity();
  const p = Object.assign(new PoliceBrainComponent(), CHASING);
  const steer = new SteeringComponent();
  world.addComponent(id, PoliceBrainComponent, p);
  world.addComponent(id, KinematicBodyComponent, kin);
  world.addComponent(id, SteeringComponent, steer);
  const own = { x: 0, y: 0.6, z: 0, headingRad: 0, speedMs: ms, halfWidth: car.config.halfWidth, halfLength: car.config.halfLength };
  const others = cars.map((c): TrafficObstacle => ({ x: 0, y: 0.6, z: 0, headingRad: 0, speedMs: 0, halfLength: 2.2, halfWidth: 1, ...c }));
  state.obstacles.push(own, ...others);
  state.obstacleOf.set(id, own);
  const [playerX, playerZ] = player;
  Object.assign(state, { step: { cops: [id], player: { position: vec3.create(playerX, 0.6, playerZ), velocity: vec3.create(), rotation: { x: 0, y: 0, z: 0, w: 1 }, config: car.config } } });
  const driving = new PoliceDriving(state);
  const [carWatch, postWatch, eyes] = [new CarWatch(state, driving), new PostWatch(), new AiLookAhead()];
  const inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  const props = new PropGrid([]);
  const touched = { car: false, post: false, wall: false, player: false };
  let [slowest, aside, chosenM, staleM] = [ms, 0, 0, 0];
  for (let i = 0; i < sec * 60; i++) {
    state.surroundings.begin();
    driving.limitMs = Infinity;
    const to = driving.pass(city, p, body, then && i >= then.sec * 60 ? then : { x: playerX, z: playerZ });
    steer.seek(to.x, to.z, Math.min(30, driving.limitMs), 3.2, 13);
    steer.contact = contact;
    if (use === 'chooser') {
      driving.ways.steer(world, city, id, 0, p, kin, steer, DT);
      staleM = Math.max(staleM, Math.hypot(to.x - p.wayGoalX, to.z - p.wayGoalZ));
    } else {
      carWatch.beginStep();
      carWatch.keepClear(world, city, id, 0, p, kin, steer, DT);
      if (playerZ - car.position.z < -45) postWatch.keepClear(city, kin, steer, state.tuning.posts);
    }
    driveToward(car, { x: steer.targetX, z: steer.targetZ, speed: steer.targetSpeed, next: null, cornerAccel: steer.cornerAccel }, inputs);
    eyes.apply(car, spatialGrid, steer.targetX, steer.targetZ, inputs, steer.postsClear, steer.eyesSec);
    const before = car.velocity.z;
    car.step(inputs, spatialGrid, props, 400, DT, undefined, undefined, 3);
    vec3.copy(body.position, car.position);
    vec3.copy(body.velocity, car.velocity);
    body.headingRad = vehicleHeading(car);
    Object.assign(own, { x: car.position.x, z: car.position.z, headingRad: body.headingRad, speedMs: Math.hypot(car.velocity.x, car.velocity.z) });
    for (const o of others) {
      o.x -= Math.sin(o.headingRad) * (o.speedMs ?? 0) * DT;
      o.z -= Math.cos(o.headingRad) * (o.speedMs ?? 0) * DT;
      if (carsTouch({ ...own }, { ...o, y: 0.6, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2 }, 0)) touched.car = true;
    }
    if (carsTouch({ ...own }, { x: playerX, y: 0.6, z: playerZ, headingRad: 0, halfWidth: 1, halfLength: 2.2 }, 0)) touched.player = true;
    if (Math.abs(car.velocity.z - before) > 1.5) {
      if (spatialGrid.postsNear(car.position.x, car.position.z, 1).some((post) => carsTouch({ ...own }, { ...post, y: 0.6 }, 0.5))) touched.post = true;
      else touched.wall = true;
    }
    slowest = Math.min(slowest, own.speedMs);
    chosenM = Math.max(chosenM, Math.abs(p.waySideM));
    if (Math.abs(car.position.x) > Math.abs(aside)) aside = car.position.x;
  }
  return { touched: (Object.keys(touched) as (keyof typeof touched)[]).filter((k) => touched[k]), aheadM: -car.position.z, slowest, aside, chosenM, staleM, clear: p.wayClear };
}

/** A car beside a post, a wall beside a slower car: what the judges, one after another, could not weigh against each other. */
const SCENES: Record<string, Scene> = {
  'nothing at all': {},
  'a car': { cars: [{ x: 0.3, z: -35 }] },
  'a car, a post left of it': { cars: [{ x: 0.3, z: -35 }], posts: [[-2.6, -35]] },
  'a car, a post right of it': { cars: [{ x: 0.3, z: -35 }], posts: [[2.6, -35]] },
  'a car, a post on the way round it': { cars: [{ z: -35 }], posts: [[-3, -28]] },
  'a car, a post on the way back in': { cars: [{ z: -35 }], posts: [[3, -42]] },
  'a car, posts on both sides': { cars: [{ z: -35 }], posts: [[3, -35], [-3, -35]] },
  'a post, a car right of it': { cars: [{ x: 2.8, z: -32 }], posts: [[0.4, -32]] },
  'a post between two cars': { cars: [{ x: 3.6, z: -32 }, { x: -4.2, z: -32 }], posts: [[0.4, -32]] },
  'a slower car, a wall left of it': { cars: [{ x: -0.2, z: -22, speedMs: 6 }], walls: [[-9, -2.6, -200, -5]] },
  'a slower car, a wall right of it': { cars: [{ x: 0.2, z: -22, speedMs: 10 }], walls: [[2.6, 9, -200, -5]] },
  'a slower car between two walls': { cars: [{ z: -22, speedMs: 8 }], walls: [[-9, -3, -200, -5], [3, 9, -200, -5]] },
  'a car that crosses, a post': { cars: [{ x: -14, z: -28, headingRad: -Math.PI / 2, speedMs: 10 }], posts: [[2.5, -20]] },
};

describe('the chooser weighs all that is on the way at once', () => {
  test.each(Object.entries(SCENES))('%s: it touches nothing', (_, scene) => {
    // However often it looks: none of it may be luck.
    for (const everySteps of [1, 2, 3, 4]) {
      const { touched, aheadM } = drive('chooser', { ...scene, ways: { everySteps } });
      expect(touched).toEqual([]);
      // And it got somewhere.
      expect(aheadM).toBeGreaterThan(30);
    }
  });

  test('with nothing on the way it drives as if nobody looked', () => {
    // The player stands, and is nothing to go round here.
    const [chosen, judged] = [drive('chooser', { ways: { gentleMs: 0 } }), drive('judges', {})];
    expect(chosen.clear).toBe(true);
    expect(chosen.aside).toBeCloseTo(0, 3);
    expect(chosen.aheadM).toBeCloseTo(judged.aheadM, 3);
  });

  test('with no way past it stays behind, near but off', () => {
    const shut = drive('chooser', { cars: [{ z: -40 }], walls: [[-9, -2.2, -200, -5], [2.2, 9, -200, -5]] });
    expect(shut.touched).toEqual([]);
    expect(shut.aheadM).toBeGreaterThan(25);
    expect(shut.slowest).toBeLessThan(3);
  });

  test('nose to nose with one that stands it does not wait for good: it goes on, no faster than does little harm', () => {
    const shut = drive('chooser', { cars: [{ z: -40, headingRad: Math.PI }], walls: [[-9, -2.2, -200, -5], [2.2, 9, -200, -5]] });
    expect(shut.touched).toEqual(['car']);
    expect(shut.slowest).toBeGreaterThan(2);
    expect(shut.slowest).toBeLessThan(4.5);
  });
});

describe('the player on the way', () => {
  const player: [number, number] = [0.4, -60];

  test('is hit by one that means to, and by one that takes no notice', () => {
    for (const contact of ['wanted', 'ignore'] as const) expect(drive('chooser', { player, contact, sec: 4, ways: { gentleMs: 0 } }).touched).toContain('player');
  });

  test('one that means to goes round another car first', () => {
    const { touched } = drive('chooser', { player, contact: 'wanted', cars: [{ x: 0.2, z: -32 }], sec: 4 });
    expect(touched).toContain('player');
    expect(touched).not.toContain('car');
  });

  test('is not while they stand, but by one that means to', () => {
    // `gentleMs`: whoever has no order to hit a slow player goes round them.
    expect(drive('chooser', { player, contact: 'ignore', sec: 4 }).touched).not.toContain('player');
  });

  test('is not by one that is to keep off', () => {
    expect(drive('chooser', { player, contact: 'avoid', sec: 4 }).touched).not.toContain('player');
  });
});

describe('the rules decide, not the code', () => {
  test('near the player a post may count for nothing', () => {
    const scene: Scene = { player: [0, -40], posts: [[0.6, -30]], sec: 2 };
    // The driver's eyes still see it; the chooser does not go round it.
    expect(drive('chooser', { ...scene, ways: { gentleMs: 0, nearPostShare: 0 } }).chosenM).toBe(0);
    expect(drive('chooser', { ...scene, ways: { gentleMs: 0, nearPostShare: 1 } }).chosenM).toBeGreaterThan(1);
  });

  test('it looks at once when its goal jumps, however long it would wait', () => {
    const then = { sec: 1.02, x: 60, z: -60 };
    const late: Scene['ways'] = { calmSteps: 12, everySteps: 6 };
    expect(drive('chooser', { then, sec: 2, ways: late }).staleM).toBeLessThanOrEqual(POLICE_TUNING.ways.jumpM);
    expect(drive('chooser', { then, sec: 2, ways: { ...late, jumpM: 1000 } }).staleM).toBeGreaterThan(50);
  });

  test('one that does not look drives into the car ahead', () => {
    const cars = [{ x: 0.3, z: -35 }];
    expect(drive('chooser', { cars, ways: { missShare: [1] } }).touched).toContain('car');
  });

  test('it is on, and every difficulty can have its own numbers', () => {
    for (const tier of ['easy', 'normal', 'hard']) expect(policeTuningFor(tier).ways.use).toBe('chooser');
    const { tiers, ...numbers } = POLICE_TUNING;
    const easy = policeTierNumbers({ ...numbers, tiers: { ...tiers, easy: { ways: { use: 'judges', carCost: 5 } } } }, 'easy');
    expect([easy.ways.use, easy.ways.carCost, easy.ways.lookSec]).toEqual(['judges', 5, POLICE_TUNING.ways.lookSec]);
  });
});

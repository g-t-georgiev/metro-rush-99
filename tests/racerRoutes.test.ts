import { describe, expect, test } from 'bun:test';
import { vec3 } from '@metro/sim/engine/math';
import type { AgentPhysicsBody } from '@metro/sim/engine/physics';
import { CarPasser } from '@metro/sim/ecs/carPasser';
import { ActiveComponent, KinematicBodyComponent, RoamerBrainComponent } from '@metro/sim/ecs/components';
import { putCar } from '@metro/sim/ecs/putCar';
import { oncomingLimit, turnQueueLimit } from '@metro/sim/ecs/rivals/raceManners';
import { type BoxedCar, keepStandoff, letOut, type StandoffDriver } from '@metro/sim/ecs/rivals/standoff';
import { drivingRules } from '@metro/sim/game/content/drivingRules';
import { type RouteDriver, RouteKeeper } from '@metro/sim/ecs/routeKeeper';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { RACER_TUNING } from '@metro/sim/game/content/racerTuning';
import { planOwnRace } from '@metro/sim/game/ownRace';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import type { CitySim } from '@metro/sim/game/citySim';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const RIDE_M = 0.65;

const bodyAt = (x: number, z: number, headingRad: number, y = 0, speedMs = 0): AgentPhysicsBody => ({
  position: vec3.create(x, y + RIDE_M, z),
  velocity: vec3.create(-Math.sin(headingRad) * speedMs, 0, -Math.cos(headingRad) * speedMs),
  mass: 1300,
  radius: 1.8,
  halfWidth: 1,
  halfLength: 2.2,
  rideHeight: RIDE_M,
  stunTimer: 0,
  headingRad,
});

const kinOf = (body: AgentPhysicsBody): KinematicBodyComponent => new KinematicBodyComponent(body);

describe('a racer beside a raised road it cannot get onto from there', () => {
  // Where street racers went back and forth: on the ground, their way up on the ramp beside them.
  const SPOTS = {
    midtown: [
      { x: -238, z: -1023, toX: -234, toZ: -1007 },
      { x: 1420, z: -901, toX: 1409, toZ: -888 },
    ],
    chicago: [
      { x: -1382, z: 886, toX: -1372, toZ: 900 },
      { x: -835, z: 856, toX: -824, toZ: 850 },
      { x: -50, z: 1537, toX: -46, toZ: 1556 },
    ],
  };
  for (const [id, spots] of Object.entries(SPOTS)) {
    test(`drives off by road in ${id}`, () => {
      const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      const { nodes } = sim.city.roadGraph;
      sim.startMission(getLevel(id).missions.find((m) => m.kind === 'cruise')!.id);
      sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
      sim.step(DT);
      const racer = sim.ecs.query(RoamerBrainComponent, KinematicBodyComponent)[0];
      const kin = sim.ecs.requireComponent(racer, KinematicBodyComponent);
      const brain = sim.ecs.requireComponent(racer, RoamerBrainComponent);
      const got: unknown[] = [];
      for (const s of spots) {
        sim.settleAtPose(s.x + 45, s.z + 45, 0, undefined, false);
        sim.ecs.requireComponent(racer, ActiveComponent).active = true;
        putCar(kin, { x: s.x, y: 0, z: s.z, headingRad: Math.atan2(s.x - s.toX, s.z - s.toZ) }, 0);
        const up = nodes.filter((n) => (n.y ?? 0) > 0.5).reduce((a, b) => (Math.hypot(a.x - s.toX, a.z - s.toZ) < Math.hypot(b.x - s.toX, b.z - s.toZ) ? a : b));
        Object.assign(brain, { route: [{ x: up.x, z: up.z, y: up.y ?? 0, node: up.id }], routeIndex: 0, wedges: 0, stuckSec: 0 });
        let reverses = 0;
        let farM = 0;
        let was = 0;
        for (let i = 0; i < 20 / DT; i++) {
          sim.step(DT);
          if (kin.reverseSec > 0 && was <= 0) reverses++;
          was = kin.reverseSec;
          farM = Math.max(farM, Math.hypot(kin.body.position.x - s.x, kin.body.position.z - s.z));
        }
        got.push([s.x, s.z, farM > 40, reverses < 3]);
      }
      expect(got).toEqual(spots.map((s) => [s.x, s.z, true, true]));
    }, 60_000);
  }
});

/** Streets `size` metres apart, `cols` by `rows` junctions, nothing on them; `open` says which streets there are. */
function town(cols: number, rows: number, size: number, open: (a: number, b: number) => boolean = () => true): CityRoadGraph {
  const nodes = Array.from({ length: cols * rows }, (_, id) => ({ id, x: (id % cols) * size, z: Math.floor(id / cols) * size, y: 0, neighbors: [] as number[] }));
  const edges: { a: number; b: number; halfWidth: number }[] = [];
  const join = (a: number, b: number) => {
    if (!open(a, b)) return;
    nodes[a].neighbors.push(b);
    nodes[b].neighbors.push(a);
    edges.push({ a, b, halfWidth: 6 });
  };
  for (const { id } of nodes) {
    if (id % cols < cols - 1) join(id, id + 1);
    if (id + cols < nodes.length) join(id, id + cols);
  }
  return { nodes, edges } as unknown as CityRoadGraph;
}

const emptyCity = (roadGraph: CityRoadGraph): CitySim =>
  ({ roadGraph, spatialGrid: { near: () => [], postsNear: () => [], queryRadius: () => [] }, isWaterAt: () => false, groundHeightAt: () => 0 }) as unknown as CitySim;

const driver = (): RouteDriver => ({ route: [], routeIndex: 0, offWaySec: 0, wedgeX: 0, wedgeZ: 0, wedges: 0, backing: false });

describe('a racer who missed the turn', () => {
  const ways = new RouteKeeper(drivingRules('racer'));
  /** It should have turned at (100, 0) toward `to`, and is past it, going on along +x. */
  function missed(graph: CityRoadGraph, to: { x: number; z: number }) {
    const body = bodyAt(130, 0, -Math.PI / 2, 0, 20);
    const kin = kinOf(body);
    const d = driver();
    d.route = [{ x: 100, z: 0, y: 0, node: 1 }, { x: 100, z: 100, y: 0, node: 5 }];
    d.routeIndex = 1;
    let sec = 0;
    while (!ways.lost(kin, d, DT) && sec < 5) sec += DT;
    ways.plan(emptyCity(graph), body, d, to);
    return { sec, next: d.route[d.routeIndex] };
  }

  test('soon plans again, and drives on where that is the better way', () => {
    const { sec, next } = missed(town(4, 4, 100), { x: 200, z: 300 });
    expect(sec).toBeLessThan(1);
    expect(next.x).toBe(200);
  });

  test('turns back where there is no other', () => {
    // The street it is on ends at (300, 0); only the one at (100, 0) leads away from it.
    const { next } = missed(town(4, 4, 100, (a, b) => b - a === 1 || (a % 4 === 1 && b % 4 === 1)), { x: 100, z: 300 });
    expect(next.x).toBe(100);
  });

  test('after getting stuck twice in one place it takes another way', () => {
    const city = emptyCity(town(4, 4, 100));
    const body = bodyAt(140, 0, -Math.PI / 2);
    const kin = kinOf(body);
    const d = driver();
    ways.plan(city, body, d, { x: 200, z: 300 });
    const first = d.route[d.routeIndex].node;
    for (let n = 0; n < 2; n++) {
      kin.reverseSec = 1;
      expect(ways.lost(kin, d, DT)).toBe(true);
      kin.reverseSec = 0;
      ways.lost(kin, d, DT);
    }
    ways.plan(city, body, d, { x: 200, z: 300 });
    expect(d.route[d.routeIndex].node).not.toBe(first);
  });
});

describe('two cars that ran into each other', () => {
  const mind = (): StandoffDriver => ({ heldUpSec: 0, waitSec: 0, metId: -2, meetings: 0 });
  const boxOf = (id: number, b: AgentPhysicsBody): BoxedCar => ({ id, x: b.position.x, y: b.position.y, z: b.position.z, vx: b.velocity.x, vz: b.velocity.z, headingRad: b.headingRad, radius: b.radius, halfLength: b.halfLength!, halfWidth: b.halfWidth! });

  test('nose to nose one backs off and the other waits, the other way about the next time', () => {
    const cars = [bodyAt(0, 0, 0), bodyAt(0, -4.8, Math.PI)].map((body, i) => ({ id: 10 + i, kin: kinOf(body), d: mind() }));
    const meet = () => {
      const backs = new Set<number>();
      for (const c of cars) c.d.waitSec = c.kin.reverseSec = 0;
      for (let t = 0; t < 0.8 && backs.size === 0; t += DT) {
        const boxes = cars.map((c) => boxOf(c.id, c.kin.body));
        for (const c of cars) if (c.kin.reverseSec === 0) keepStandoff(c.id, c.kin, c.d, boxes, false, DT);
        for (const c of cars) if (c.kin.reverseSec > 0) backs.add(c.id);
      }
      return { backs: [...backs], sec: Math.max(...cars.map((c) => c.kin.reverseSec)), waiting: cars.filter((c) => c.d.waitSec > 0).length };
    };
    const [first, second] = [meet(), meet()];
    expect([first.backs.length, first.waiting, second.backs.length]).toEqual([1, 1, 1]);
    expect(second.backs).not.toEqual(first.backs);
    expect(second.sec).toBeGreaterThan(first.sec);
  });

  test('behind a standing car it waits without pushing, and never backs into the one behind', () => {
    const kin = kinOf(bodyAt(0, 0, 0));
    const others = [boxOf(1, bodyAt(0, -4.8, 0)), boxOf(2, bodyAt(0, 5.5, 0))];
    const d = mind();
    let stood = 0;
    for (let i = 0; i < 40 / DT; i++) {
      if (keepStandoff(5, kin, d, others, false, DT)) stood++;
      expect(kin.reverseSec).toBe(0);
    }
    expect(stood).toBeGreaterThan(39 / DT);
    // With nothing behind it, it tries another way in the end.
    for (let i = 0; i < 40 / DT && kin.reverseSec === 0; i++) keepStandoff(5, kin, d, others.slice(0, 1), false, DT);
    expect(kin.reverseSec).toBeGreaterThan(0);
  });

  test('where a queue keeps one from backing off, its last car makes room first', () => {
    const queue = [0, 5.5, 11].map((z, id) => ({ id, kin: kinOf(bodyAt(0, z, 0)), driver: mind() }));
    const boxes = queue.map((c) => boxOf(c.id, c.kin.body));
    letOut(queue[0], queue, boxes);
    expect(queue.map((c) => c.kin.reverseSec > 0)).toEqual([false, false, true]);
    expect(queue[2].driver.waitSec).toBeGreaterThan(queue[2].kin.reverseSec);
    // One that is on its way already is not asked again.
    const { reverseSec } = queue[2].kin;
    letOut(queue[0], queue, boxes);
    expect(queue[2].kin.reverseSec).toBe(reverseSec);
  });
});

test('a street racer drops back from a car it touches instead of pushing it along', () => {
  const me = bodyAt(0, 0, 0, 0, 20);
  const ahead = (z: number) => [{ x: 0, y: RIDE_M, z, headingRad: 0, speedMs: 20, halfLength: 2.2, halfWidth: 1 }];
  // No room beside it.
  const city = { ...emptyCity(town(2, 2, 100)), isWaterAt: (x: number) => Math.abs(x) > 1.5 } as unknown as CitySim;
  const limit = (z: number) => new CarPasser().past(city, me, { x: 0, z: -100 }, ahead(z), RACER_TUNING.pass, 0).limitMs;
  expect(limit(-4.6)).toBeLessThan(20);
  expect(limit(-12)).toBeGreaterThanOrEqual(20);
});

describe('rivals in a race', () => {
  test('take a turn back one after another', () => {
    const { fromM } = RACER_TUNING.race.turnQueue;
    const inLoop = [{ s: 210, speedMs: 6 }];
    expect(turnQueueLimit({ s: 200 - fromM - 5, speedMs: 30 }, 200, 240, inLoop)).toBe(Infinity);
    const near = turnQueueLimit({ s: 200, speedMs: 20 }, 200, 240, inLoop);
    const far = turnQueueLimit({ s: 180, speedMs: 20 }, 200, 240, inLoop);
    expect(near).toBeLessThan(12);
    expect(far).toBeGreaterThan(near);
    // The one in front is not held up by those behind it.
    expect(turnQueueLimit({ s: 215, speedMs: 6 }, 200, 240, inLoop)).toBe(Infinity);
  });

  test('brake for a car that comes at them or drives across their way, not for one that goes theirs', () => {
    const me = { x: 0, y: RIDE_M, z: 0, speedMs: 30, halfLength: 2.2, halfWidth: 1 };
    const aim = { x: 0, z: -100 };
    const car = (x: number, z: number, headingRad: number, speedMs: number): BoxedCar => {
      const b = bodyAt(x, z, headingRad, 0, speedMs);
      return { id: 2, x, y: RIDE_M, z, vx: b.velocity.x, vz: b.velocity.z, headingRad, radius: 1.8, halfLength: 2.2, halfWidth: 1 };
    };
    expect(oncomingLimit(1, me, aim, [car(0, -50, Math.PI, 20)])).toBeLessThan(me.speedMs);
    expect(oncomingLimit(1, me, aim, [car(8, -30, Math.PI / 2, 8)])).toBeLessThan(me.speedMs);
    expect(oncomingLimit(1, me, aim, [car(0, -30, 0, 15)])).toBe(Infinity);
    expect(oncomingLimit(1, me, aim, [car(5, -50, Math.PI, 20)])).toBe(Infinity);
    expect(oncomingLimit(1, me, aim, [car(0, 30, Math.PI, 20)])).toBe(Infinity);
  });
});

describe('a race drawn on the map', () => {
  /** Out along a street for two blocks and to the junction before: whether it goes back there the way it came. */
  function turnsBack(blockM: number): boolean {
    const stops = [1, 3, 2].map((col) => ({ x: col * blockM, z: blockM }));
    const { mission, fault } = planOwnRace({ title: 't', stops, loop: false, laps: 1 }, town(5, 5, blockM));
    expect(fault).toBeNull();
    const [out, back] = mission!.roads!;
    const before = out[out.length - 2];
    return Math.hypot(back[1].x - before.x, back[1].z - before.z) < 1;
  }

  test('goes on round the block instead of back the way it came, unless that is much further', () => {
    expect(turnsBack(100)).toBe(false);
    expect(turnsBack(200)).toBe(true);
  });
});

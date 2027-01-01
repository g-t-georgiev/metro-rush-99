import { describe, expect, test } from 'bun:test';
import { MAX_PARKED_CARS } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, SteeringComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { clearCurb } from '@metro/sim/ecs/traffic/parkedCarSystem';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { difficultyLevel } from '@metro/sim/game/content/difficulty';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { type CurbSpot, CurbSpots, missionPlaces } from '@metro/sim/game/curbSpots';
import { curbFullness, fullestCurb, movingFullness } from '@metro/sim/game/streetFullness';
import { computeDynamicTrafficQuota, isSpotVisibleToPlayer } from '@metro/sim/game/trafficBubble';
import { closesStreets, noTraffic } from '@metro/sim/game/mission/blocks';
import { followSpeedLimit } from '@metro/sim/game/trafficRules';
import { noteParkedCar, parkedCarAt, type ReplayParkedKey } from '@metro/sim/sim/replayParkedCars';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const RULES = STREET_RULES.parked;
const HOLD = { throttle: 0, brake: 0, steer: 0, handbrake: true };
const LEVELS = ['midtown', 'chicago'] as const;

const sims = new Map<string, Simulation>();
/** One city each for the tests that leave it as they found it. */
function city(id: string): Simulation {
  let sim = sims.get(id);
  if (!sim) sims.set(id, (sim = newCity(id)));
  return sim;
}

function newCity(id: string): Simulation {
  return new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
}

const markers = (id: string) => missionPlaces(getLevel(id), RULES);

function carsOf(sim: Simulation) {
  return sim.ecs.query(ParkedCarComponent, KinematicBodyComponent).map((id) => ({
    id,
    car: sim.ecs.requireComponent(id, ParkedCarComponent),
    kin: sim.ecs.requireComponent(id, KinematicBodyComponent),
    active: sim.ecs.requireComponent(id, ActiveComponent),
    brain: sim.ecs.requireComponent(id, TrafficBrainComponent),
  }));
}

const standing = (sim: Simulation) => carsOf(sim).filter((c) => c.active.active && c.car.parked);

/** The player on the street beside a parked car, `m` behind it. */
function besideOne(sim: Simulation, m: number) {
  const spots = new CurbSpots(sim.city, markers('midtown'), RULES);
  const all = spots.streets.flatMap((e) => spots.along(e));
  const spot = all.find((s) => s.rightM > 0 && all.filter((o) => Math.hypot(o.x - s.x, o.z - s.z) < 60).length === 1)!;
  sim.settleAtPose(spot.x + Math.sin(spot.headingRad) * m, spot.z + Math.cos(spot.headingRad) * m, spot.headingRad);
  sim.setPlayerInput(HOLD);
  sim.step(DT);
  const at = standing(sim).find((c) => Math.hypot(c.car.x - spot.x, c.car.z - spot.z) < 0.1);
  return { spot, at };
}

describe('places at the curb', () => {
  test.each(LEVELS)('%s: leave the lane free, and junctions, roads and the places of missions', (id) => {
    const sim = city(id);
    const { nodes, edges } = sim.city.roadGraph;
    const spots = new CurbSpots(sim.city, markers(id), RULES);
    const taken: CurbSpot[] = spots.streets.flatMap((e) => {
      for (const s of spots.along(e)) {
        // Room for a bus between a parked car and the lane's other side.
        expect(Math.abs(s.rightM) - e.laneOffsetM!).toBeGreaterThanOrEqual(3);
        expect(Math.abs(s.rightM)).toBeLessThan(e.halfWidth);
        for (const n of [nodes[e.a], nodes[e.b]]) if (n.neighbors.length !== 2) expect(Math.hypot(n.x - s.x, n.z - s.z)).toBeGreaterThan(14);
      }
      return [...spots.along(e)];
    });
    expect(taken.length).toBeGreaterThan(300);
    const places = markers(id);
    expect(new Set(places.map((p) => p.clearM))).toEqual(new Set([RULES.startM, RULES.missionM]));
    expect(taken.every((s) => places.every((p) => Math.hypot(p.x - s.x, p.z - s.z) >= p.clearM))).toBe(true);
    expect(edges!.length).toBeGreaterThan(spots.streets.length);
    // The same cars stand there every time.
    const again = new CurbSpots(sim.city, places, RULES);
    expect(again.streets.flatMap((e) => [...again.along(e)])).toEqual(taken);
  });

  test('a driver keeps going past a parked car, but not into one that was pushed into the lane', () => {
    const me = { x: 0, z: 0, headingRad: 0, speedMs: 10, halfLength: 2.2, halfWidth: 1 };
    const car = { x: 2, z: -12, headingRad: 0, speedMs: 0, halfLength: 2.2, halfWidth: 1 };
    expect(followSpeedLimit(me, [me, { ...car, parked: true }], 10)).toBe(10);
    expect(followSpeedLimit(me, [me, car], 10)).toBeLessThan(5);
  });
});

describe('how full the streets are', () => {
  const at = (share: number, cars: number) => {
    const all = <T,>(v: T) => ({ morning: v, noon: v, evening: v, night: v });
    return { ...RULES, share: all(share), cars: all(cars) };
  };

  test('a higher share keeps the places of a lower one and adds more', () => {
    const sim = city('chicago');
    const placesAt = (share: number) => {
      const spots = new CurbSpots(sim.city, markers('chicago'), at(share, 40));
      return new Set(spots.streets.flatMap((e) => spots.along(e).map((s) => `${s.from}>${s.to} ${s.x.toFixed(2)},${s.z.toFixed(2)}`)));
    };
    const [few, more] = [placesAt(0.1), placesAt(0.3)];
    expect(few.size).toBeGreaterThan(100);
    expect(more.size).toBeGreaterThan(few.size * 2);
    for (const place of few) expect(more.has(place)).toBe(true);
    expect(placesAt(0).size).toBe(0);
  });

  test('time of day and difficulty multiply, up to every place taken', () => {
    const { cars } = difficultyLevel('hard');
    const before = cars.parked;
    try {
      cars.parked = 2;
      expect(curbFullness('night', 'hard', at(0.3, 30))).toEqual({ share: 0.6, cars: 60 });
      expect(curbFullness('night', 'hard', at(0.8, 60))).toEqual({ share: 1, cars: MAX_PARKED_CARS });
      expect(curbFullness('night', 'normal', at(0.3, 30))).toEqual({ share: 0.3, cars: 30 });
      expect(fullestCurb(at(0.3, 30))).toEqual({ share: 0.6, cars: 60 });
    } finally {
      cars.parked = before;
    }
  });

  test('with an emptier night cars leave out of sight, and the others stay where they are', () => {
    const { share, cars } = RULES;
    const before = { share: { ...share }, cars: { ...cars } };
    try {
      share.night = 0.08;
      cars.night = 12;
      const sim = newCity('midtown');
      sim.leaveEvent();
      sim.setPlayerInput(HOLD);
      sim.setBubbleView(null, 'noon', 1);
      sim.step(DT);
      const day = new Map(standing(sim).map((c) => [c.id, `${c.car.x},${c.car.z}`]));
      expect(day.size).toBeGreaterThan(20);
      const { position } = sim.vehicle;
      const seen = standing(sim).filter((c) => isSpotVisibleToPlayer(sim.city, null, position.x, position.z, c.car.x, c.car.z, []));
      sim.setBubbleView(null, 'night', 1);
      // Nobody looks at them for the first few steps, so what is gone after one step was one car at most.
      sim.step(DT);
      expect(standing(sim).length).toBeGreaterThanOrEqual(day.size - 1);
      for (let i = 0; i < 5 * 60; i++) sim.step(DT);
      const night = standing(sim);
      expect(night.length).toBeLessThan(day.size);
      for (const c of seen) expect(c.active.active).toBe(true);
      const inSight = new Set(seen.map((c) => c.id));
      for (const c of night) if (!inSight.has(c.id)) expect(c.car.rank).toBeLessThan(0.08);
      // And they come back with the day.
      sim.setBubbleView(null, 'noon', 1);
      for (let i = 0; i < 20 * 60; i++) sim.step(DT);
      expect(standing(sim).length).toBeGreaterThan(night.length);
    } finally {
      Object.assign(share, before.share);
      Object.assign(cars, before.cars);
    }
  }, 30_000);

  test('moving cars keep the numbers they had, and there are fewer at night', () => {
    expect((['morning', 'noon', 'evening', 'night'] as const).map((t) => movingFullness(t, 'normal'))).toEqual([1.1, 1, 1.15, 0.58]);
    const quota = (fullness: number) => computeDynamicTrafficQuota({ poolSize: 40, baseDensity: 0.75, zoneDensityFactor: 1, fullness, frameBudgetScale: 1, raceThinningFactor: 1 });
    expect(quota(movingFullness('night', 'normal'))).toBeLessThan(quota(movingFullness('noon', 'normal')));
    // Never more than there are, whatever the numbers say.
    expect(quota(9)).toBe(40);
  });
});

describe('parked cars', () => {
  test('stand round the player from the start and appear only out of sight', () => {
    const sim = newCity('midtown');
    sim.settleAtPose(300, 300, 0);
    sim.setPlayerInput(HOLD);
    sim.setBubbleView({ camX: 300, camZ: 300, fwdX: 0, fwdZ: -1, cosHalfFov: 0.6, fogRangeM: 420 }, 'noon', 1);
    sim.step(DT);
    expect(standing(sim).length).toBeGreaterThan(10);
    let there = new Set(standing(sim).map((c) => c.id));
    for (let i = 0; i < 600; i++) {
      sim.step(DT);
      const now = standing(sim);
      for (const c of now) {
        if (there.has(c.id)) continue;
        expect(Math.hypot(c.car.x - 300, c.car.z - 300)).toBeGreaterThan(45);
      }
      there = new Set(now.map((c) => c.id));
    }
  }, 30_000);

  test('there are none in events without traffic or on closed streets, nor where the car touches nobody', () => {
    const sim = newCity('midtown');
    const missions = sim.missions.list();
    const [quiet, closed] = [missions.find(noTraffic)!, missions.find(closesStreets)!];
    for (const m of [quiet, closed]) {
      sim.startMission(m.id);
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
      for (let i = 0; i < 60; i++) sim.step(DT);
      expect(standing(sim)).toEqual([]);
    }
    sim.startMission(missions.find((m) => m.kind === 'blitz')!.id);
    sim.step(DT);
    expect(standing(sim).length).toBeGreaterThan(0);
    sim.agentCollisions = false;
    sim.step(DT);
    expect(standing(sim)).toEqual([]);
  });

  test('one that is hit moves, flashes its lights, counts as driving into something and is gone once unseen', () => {
    const sim = newCity('midtown');
    const { at } = besideOne(sim, 16);
    expect(at).toBeDefined();
    const { x, z } = at!.car;
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    for (let i = 0; i < 240 && !at!.car.knocked; i++) sim.step(DT);
    expect(at!.car.knocked).toBe(true);
    // On springs of its own, like any car the player hits.
    expect(at!.kin.vehicle).not.toBeNull();
    sim.step(DT);
    expect(at!.brain.signalDir).toBe(2);
    expect(Math.hypot(at!.kin.body.position.x - x, at!.kin.body.position.z - z)).toBeGreaterThan(RULES.knockedM);
    sim.settleAtPose(x + 900, z, 0);
    sim.setPlayerInput(HOLD);
    for (let i = 0; i < 120; i++) sim.step(DT);
    expect(at!.car.knocked && at!.active.active).toBe(false);
  });

  test('a rewind puts one that was hit back to its place', () => {
    const sim = newCity('midtown');
    const { at } = besideOne(sim, 22);
    const { x, z } = at!.car;
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    for (let i = 0; i < 300 && !at!.car.knocked; i++) sim.step(DT);
    expect(at!.car.knocked).toBe(true);
    for (let i = 0; i < 30; i++) sim.step(DT);
    expect(sim.beginRewind()).toBe(true);
    for (let i = 0; i < 36; i++) sim.stepRewind(DT);
    sim.resumeRewind();
    expect(at!.car.knocked).toBe(false);
    expect(at!.active.active).toBe(true);
    expect(Math.hypot(at!.kin.body.position.x - x, at!.kin.body.position.z - z)).toBeLessThan(0.3);
  });

  test('one that drives off signals, waits until nobody comes, and is then traffic', () => {
    const sim = newCity('midtown');
    const { at } = besideOne(sim, 70);
    const { car, kin, brain } = at!;
    const drive = (sec: number) => {
      for (let i = 0; i < sec / DT; i++) sim.step(DT);
    };
    // The player stands in the lane right behind it: it signals, but stays.
    const from = { ...sim.vehicle.position };
    sim.vehicle.position.x += (car.x - from.x) * 0.7;
    sim.vehicle.position.z += (car.z - from.z) * 0.7;
    car.leavingSec = RULES.leave.signalSec;
    drive(RULES.leave.signalSec + 1);
    expect(car.parked).toBe(true);
    expect(brain.signalDir).toBe(-1);
    // Once they are gone it pulls out and drives on in its lane.
    Object.assign(sim.vehicle.position, from);
    for (let i = 0; i < 20 / DT && car.parked; i++) sim.step(DT);
    expect(car.parked).toBe(false);
    drive(4);
    expect(Math.hypot(kin.body.position.x - car.x, kin.body.position.z - car.z)).toBeGreaterThan(10);
    expect(sim.ecs.requireComponent(at!.id, SteeringComponent).hasTarget).toBe(true);
    expect(car.knocked).toBe(false);
  }, 30_000);

  test('a roadblock takes those in its way out of the street', () => {
    const sim = newCity('midtown');
    sim.settleAtPose(300, 300, 0);
    sim.setPlayerInput(HOLD);
    sim.step(DT);
    const [one] = standing(sim);
    clearCurb(sim.ecs, one.car.x, one.car.z, 12);
    expect(one.active.active).toBe(false);
  });
});

describe('parked cars in a replay', () => {
  const body = (x: number) => ({ position: { x, y: 0.6, z: 0 }, headingRad: 0 }) as Parameters<typeof noteParkedCar>[2];

  test('one that stands costs one note, one that moves is where it was at every moment', () => {
    const keys: ReplayParkedKey[] = [];
    for (let t = 0; t <= 10; t += 0.05) noteParkedCar(keys, t, body(5), true, false);
    expect(keys.length).toBe(1);
    // Hit at 10 s, 4 m further on a second later, then it stands again; away at 20 s.
    for (let t = 10.05; t <= 20; t += 0.05) noteParkedCar(keys, t, body(5 + 4 * Math.min(1, t - 10)), true, false);
    noteParkedCar(keys, 20, body(9), false, false);
    expect(keys.length).toBeLessThan(20);
    const out = { x: 0, y: 0, z: 0, headingRad: 0, driving: false };
    expect(parkedCarAt(keys, 9, out)).toBe(true);
    expect(out.x).toBeCloseTo(5, 1);
    parkedCarAt(keys, 10.5, out);
    expect(out.x).toBeCloseTo(7, 0);
    parkedCarAt(keys, 15, out);
    expect(out.x).toBeCloseTo(9, 0);
    expect(parkedCarAt(keys, 20.5, out)).toBe(false);
  });

  test('the recording of a drive has them', () => {
    const sim = newCity('midtown');
    besideOne(sim, 20);
    for (let i = 0; i < 60; i++) sim.step(DT);
    const { parked } = sim.raceReplay.buildRecording();
    expect([...parked.values()].filter((keys) => keys.some((k) => k.here)).length).toBeGreaterThan(10);
  });
});

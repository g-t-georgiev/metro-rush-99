import { describe, expect, test } from 'bun:test';
import { Level, missionMarkers, type MissionStep, stepClashes } from '@metro/content';
import { racesOnline } from '@metro/shared';
import { ActiveComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { bakeLevel, type CityBake } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { difficultyLevel } from '@metro/sim/game/content/difficulty';
import { getLevel } from '@metro/sim/game/content/levels';
import { MISSION_RULES } from '@metro/sim/game/content/missionRules';
import { type CourseNews, type MissionDefinition, MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { courseLength, raceCourse } from '@metro/sim/game/raceGates';
import { advanceSlalom, slalomCones, slalomGates } from '@metro/sim/game/slalom';
import { replayRun } from '@metro/sim/sim/ghostReplay';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RaceRoom } from '../apps/server/src/race/RaceRoom';
import { contentRaceTrack } from '../apps/server/src/race/raceTrack';
import { splitIntoSteps } from '../src/editor/stepEdits';
import { GATE_LOOK } from '../src/game/content/gateLook';
import { mostMarks, RaceGateMarks } from '../src/game/raceGateMarks';
import { RunRecorder } from '../src/sim/runRecorder';
import { driveSlalom } from './slalomDriver';

const DT = 1 / 60;
const FORWARD = { x: 0, y: 0, z: -1 };
const { missedSec, sideM, openM } = MISSION_RULES.slalom;

const CITIES = ['midtown', 'chicago'].map((id) => {
  const level = getLevel(id);
  const bake = bakeLevel(level, GAME_CONTENT);
  return { id, level, bake, missions: missionsFromLevel(level) };
});
const EVENTS = CITIES.flatMap(({ id, level, bake, missions }) => missions.map((mission) => ({ id, level, bake, mission })));
const SLALOMS = EVENTS.filter(({ mission }) => mission.slalom);
const TIMED = EVENTS.filter(({ mission }) => mission.bonusSec);

/** Five gates 20 m apart straight ahead (-z), a stop past them and one more: 5 s for the first, which gives 10. */
const place = (id: string) => ({ from: { x: 0, z: -20 }, to: { x: 0, z: -100 } })[id]!;
const course = (over: Partial<MissionDefinition> = {}): MissionDefinition => ({
  id: 'test', title: 'Test', subtitle: '', kind: 'blitz', timeLimitSec: 0,
  spawn: { x: 0, y: 0.8, z: 0, yawRad: 0 },
  checkpoints: [{ x: 0, z: -140, radius: 5, label: 'Stop' }, { x: 0, z: -300, radius: 5, label: 'Finish' }],
  ...over,
});
const GATES = slalomGates([{ from: 'from', to: 'to', gates: 5 }], place);

/** Drives straight pieces between points at `ms`, one step at a time, until the event is over. */
function drive(m: MissionManager, points: readonly (readonly [number, number])[], ms = 20): void {
  for (let i = 1; i < points.length; i++) {
    const [[ax, az], [bx, bz]] = [points[i - 1], points[i]];
    const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / (ms * DT));
    for (let k = 1; k <= steps && (m.state === 'idle' || m.state === 'active'); k++) {
      m.step({ x: ax + ((bx - ax) * k) / steps, y: 0, z: az + ((bz - az) * k) / steps }, FORWARD, 0, DT);
    }
  }
}
function start(mission: MissionDefinition): { m: MissionManager; news: CourseNews[] } {
  const m = new MissionManager([mission]);
  const news: CourseNews[] = [];
  m.onCourseNews = (n) => news.push(n);
  m.startMissionById(mission.id, 0);
  return { m, news };
}
const through = GATES.map((g) => [g.x, g.z] as const);

describe('slalom gates', () => {
  test('stand evenly along the line, in turn right and left, as wide as the rules or the row say', () => {
    expect(GATES.map((g) => [Math.round(g.x * 10) / 10, Math.round(g.z)])).toEqual([[sideM, -20], [-sideM, -40], [sideM, -60], [-sideM, -80], [sideM, -100]]);
    expect(GATES.every((g) => g.halfM === openM / 2 && g.nz === -1)).toBe(true);
    const own = slalomGates([{ from: 'from', to: 'to', gates: 2, sideM: 1, openM: 9 }], place);
    expect(own.map((g) => [g.x, g.halfM])).toEqual([[1, 4.5], [-1, 4.5]]);
  });

  test('driven there and back are the same cones', () => {
    const both = slalomGates([{ from: 'from', to: 'to', gates: 4 }, { from: 'to', to: 'from', gates: 4 }], place);
    expect(both).toHaveLength(8);
    expect(slalomCones(both)).toHaveLength(8);
  });

  test('count between the cones, are missed beside them, and all that were left out are missed', () => {
    const [g] = GATES;
    expect(advanceSlalom(GATES, 0, 0, g.x, -19, g.x, -21)).toEqual({ next: 1, missed: 0 });
    expect(advanceSlalom(GATES, 0, 0, g.x + g.halfM + 0.1, -19, g.x + g.halfM + 0.1, -21)).toEqual({ next: 1, missed: 1 });
    expect(advanceSlalom(GATES, 0, 0, GATES[2].x, -59, GATES[2].x, -61)).toEqual({ next: 3, missed: 2 });
    // Not there yet, the wrong way round, and in the next street.
    expect(advanceSlalom(GATES, 0, 0, g.x, -10, g.x, -19)).toEqual({ next: 0, missed: 0 });
    expect(advanceSlalom(GATES, 0, 0, g.x, -21, g.x, -19)).toEqual({ next: 0, missed: 0 });
    expect(advanceSlalom(GATES, 0, 0, 60, -19, 60, -21)).toEqual({ next: 0, missed: 0 });
    // A fast car over several at once.
    expect(advanceSlalom(GATES, 0, 0, 0, 0, 0, -200)).toEqual({ next: 5, missed: 0 });
  });
});

describe('a slalom driven there and back', () => {
  const both = course({
    checkpoints: [{ x: 0, z: -140, radius: 5, label: 'Turn' }, { x: 0, z: -2, radius: 5, label: 'Finish' }],
    slalom: slalomGates([{ from: 'from', to: 'to', gates: 6 }, { from: 'to', to: 'from', gates: 6, after: 'turn' }], place, ['turn', 'finish']),
  });
  const out = both.slalom!.slice(0, 6).map((g) => [g.x, g.z] as const);
  const back = both.slalom!.slice(6).map((g) => [g.x, g.z] as const);
  const count = (m: MissionManager) => [m.snapshot().slalomNext, m.snapshot().slalomMissed];
  /** Two metres past a gate, back over its line and the one before it, and on through both again. */
  const backUp = (row: typeof out, i: number, dz: number) => [row[i], [row[i][0], row[i][1] + dz], row[i], row[i - 1], [row[i - 1][0], row[i - 1][1] - dz], row[i - 1], row[i], [row[i][0], row[i][1] + dz]] as const;

  test('loses nothing by backing up over lines on the way out, nor on the way back', () => {
    const { m, news } = start(both);
    drive(m, [[0, 0], ...out.slice(0, 4), ...backUp(out, 3, -2)]);
    expect(count(m)).toEqual([4, 0]);
    drive(m, [[out[3][0], out[3][1] - 2], ...out.slice(4)]);
    drive(m, [out[5], ...backUp(out, 5, -2)]);
    expect(count(m)).toEqual([6, 0]);
    drive(m, [[out[5][0], out[5][1] - 2], [0, -140], ...back.slice(0, 4), ...backUp(back, 3, 2)]);
    expect(count(m)).toEqual([10, 0]);
    drive(m, [[back[3][0], back[3][1] + 2], ...back.slice(4), [0, 0]]);
    expect([m.state, ...count(m)]).toEqual(['completed', 12, 0]);
    expect(news).toHaveLength(12);
  });

  test('turned round early, does not count the way back until the turn is taken', () => {
    const { m } = start(both);
    drive(m, [[0, 0], ...out, [0, -125], ...back, [0, -5]]);
    expect([m.gateProgress.checkpointIndex, ...count(m)]).toEqual([0, 6, 0]);
    expect(m.slalomAhead(2)).toEqual([]);
    // Back to the turn, and from there it does.
    drive(m, [[0, -5], [0, -140], ...back.slice(0, 1), [back[0][0], back[0][1] + 1]]);
    expect(count(m)).toEqual([7, 0]);
    expect(m.slalomAhead(2)).toEqual(both.slalom!.slice(7, 9));
  });

  test('is paid for where gates or the whole way back are left out', () => {
    const { m } = start(both);
    drive(m, [[0, 0], ...out.slice(0, 4), [40, -90], [40, -140], [0, -140], ...back.slice(0, 1), [back[0][0], back[0][1] + 1]]);
    expect(count(m)).toEqual([7, 2]);
    drive(m, [[back[0][0], back[0][1] + 1], [40, -99], [40, -2], [0, -2]]);
    expect([m.state, ...count(m)]).toEqual(['completed', 12, 7]);
  });
});

describe('a slalom', () => {
  const slalom = course({ slalom: GATES });

  test('driven well costs nothing, and a missed gate adds its seconds at once', () => {
    const clean = start(slalom);
    drive(clean.m, [[0, 0], ...through, [0, -300]]);
    expect(clean.m.state).toBe('completed');
    expect(clean.news).toEqual(GATES.map(() => ({ what: 'slalom' })));

    const { m, news } = start(slalom);
    const wide = through.map(([x, z], i) => (i === 1 ? ([x - 6, z] as const) : ([x, z] as const)));
    drive(m, [[0, 0], wide[0]]);
    const before = m.elapsed;
    drive(m, wide.slice(0, 3));
    expect(m.elapsed - before).toBeGreaterThan(missedSec);
    expect(news).toContainEqual({ what: 'missed', gates: 1, sec: missedSec });
    expect(m.getHudState({ x: 0, y: 0, z: -60 }, FORWARD).objective).toEqual({ label: 'Slalom, 1 missed', value: '3/5', meter: null, danger: false });
  });

  test('left out altogether is paid for at the finish, in the time, the split and the best run', () => {
    const plain = start(course()).m;
    // Far enough to the side to be in another street.
    const round = [[0, 0], [40, -5], [40, -120], [0, -140], [0, -300]] as const;
    drive(plain, round);
    const { m } = start(slalom);
    drive(m, round);
    expect(m.elapsed - plain.elapsed).toBeCloseTo(5 * missedSec, 5);
    expect(m.snapshot().splits!.at(-1)).toBeCloseTo(m.elapsed, 9);
    expect(m.getHudState({ x: 0, y: 0, z: -300 }, FORWARD).split!.timeSec).toBeCloseTo(m.elapsed, 9);
    m.restartCurrentMission(0);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FORWARD).timeToBeatSec).toBeCloseTo(plain.elapsed + 5 * missedSec, 5);
  });

  test('is lost when the seconds for missed gates use up the time', () => {
    const { m } = start(course({ slalom: GATES, timeLimitSec: 18 }));
    m.difficulty = 'normal';
    drive(m, [[0, 0], [8, -20], [8, -300]]);
    expect(m.state).toBe('failed');
    const clean = start(course({ slalom: GATES, timeLimitSec: 18 })).m;
    drive(clean, [[0, 0], ...through, [0, -300]]);
    expect(clean.state).toBe('completed');
  });

  test('is taken back by a rewind, gate, count and clock', () => {
    const { m } = start(slalom);
    drive(m, [[0, 0], ...through.slice(0, 2)]);
    const then = m.snapshot();
    drive(m, [through[1], [9, -60], [9, -100]]);
    expect(m.snapshot().slalomMissed).toBeGreaterThan(0);
    m.restore(then);
    expect(m.snapshot()).toMatchObject({ slalomNext: then.slalomNext!, slalomMissed: 0, elapsedSec: then.elapsedSec });
  });
});

describe('a checkpoint that gives time', () => {
  const timed = course({ timeLimitSec: 10, bonusSec: [10, 0] });

  test('adds it to the time left, scaled by the difficulty, and says so', () => {
    for (const tier of ['easy', 'normal', 'hard'] as const) {
      const { m, news } = start(timed);
      m.difficulty = tier;
      const { timeFactor } = difficultyLevel(tier);
      expect(m.getHudState({ x: 0, y: 0, z: 0 }, FORWARD).targetBonusSec).toBe(Math.round(10 * timeFactor));
      drive(m, [[0, 0], [0, -145]]);
      const { timeRemainingSec, elapsedSec } = m.getHudState({ x: 0, y: 0, z: -145 }, FORWARD);
      expect(timeRemainingSec + elapsedSec).toBeCloseTo(Math.round(10 * timeFactor) * 2, 6);
      expect(news).toEqual([{ what: 'bonus', sec: Math.round(10 * timeFactor) }]);
    }
  });

  test('makes a course possible that is not without it', () => {
    const { m } = start(timed);
    drive(m, [[0, 0], [0, -300]]);
    expect(m.state).toBe('completed');
    const without = start(course({ timeLimitSec: 10 })).m;
    drive(without, [[0, 0], [0, -300]]);
    expect([without.state, without.snapshot().failReason]).toEqual(['failed', 'time']);
    // Too late at the first one: it gives nothing any more.
    const late = start(timed).m;
    drive(late, [[0, 0], [0, -145]], 8);
    expect(late.state).toBe('failed');
  });

  test('takes it back when the player rewinds to before it', () => {
    const { m } = start(timed);
    drive(m, [[0, 0], [0, -100]]);
    const then = m.snapshot();
    drive(m, [[0, -100], [0, -150]]);
    const at = { x: 0, y: 0, z: -100 };
    const { timeRemainingSec } = m.getHudState(at, FORWARD);
    m.restore({ ...then, splits: undefined, gateOrder: undefined });
    expect(m.getHudState(at, FORWARD).timeRemainingSec).toBeLessThan(timeRemainingSec);
  });
});

describe('a pit gate', () => {
  const pits = [{ x: 0, z: -60, yawRad: 0, radius: 4 }];

  test('works once each time the car comes in, not while it stands there, nor after a rewind into it', () => {
    const { m, news } = start(course({ pits }));
    const times: number[] = [];
    const watch = (points: readonly (readonly [number, number])[]) => {
      drive(m, points);
      times.push(Number(m.takePit()));
    };
    watch([[0, 0], [0, -50]]);
    watch([[0, -50], [0, -60]]);
    watch([[0, -60], [0, -61]]);
    m.restore(m.snapshot());
    watch([[0, -61], [0, -62]]);
    watch([[0, -62], [0, -80], [0, -60]]);
    expect(times).toEqual([0, 1, 0, 0, 1]);
    expect(news).toEqual([{ what: 'pit' }, { what: 'pit' }]);
  });

  test('repairs the car and fills its nitro at the speed it has; nobody has to take it', () => {
    const { level, bake, mission } = EVENTS.find((e) => e.mission.pits)!;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, bake, vehicleId: 'kestrel_gt' });
    sim.startMission(mission.id);
    const [pit] = mission.pits!;
    const [nx, nz] = [-Math.sin(pit.yawRad), -Math.cos(pit.yawRad)];
    sim.settleAtPose(pit.x - nx * 25, pit.z - nz * 25, pit.yawRad);
    const v = sim.vehicle;
    v.velocity.x = nx * 15;
    v.velocity.z = nz * 15;
    v.health = v.engineHealth = 40;
    v.deformLevels = [0.5, 0, 0, 0];
    v.nitro = 0.1;
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    for (let i = 0; i < 180 && v.health < 100; i++) sim.step(DT);
    expect(v.health).toBe(100);
    expect(v.engineHealth).toBe(100);
    expect(v.deformLevels).toEqual([0, 0, 0, 0]);
    expect(v.nitro).toBeGreaterThan(0.95);
    expect(v.forwardSpeedMs).toBeGreaterThan(10);
    expect(sim.missions.state).toBe('active');
  }, 20_000);
});

describe('the new events', () => {
  test('are one slalom and one race for time with a pit gate in each city', () => {
    expect(SLALOMS.map((e) => [e.id, e.mission.id])).toEqual([['midtown', 'slalom-westside'], ['chicago', 'chicago-slalom-south']]);
    expect(TIMED.map((e) => [e.id, e.mission.id])).toEqual([['midtown', 'blitz-borrowed-time'], ['chicago', 'chicago-blitz-buying-time']]);
    expect(EVENTS.filter((e) => e.mission.pits).map((e) => e.mission.id)).toEqual(TIMED.map((e) => e.mission.id));
  });

  test('stand on open, level street', () => {
    for (const { bake, mission } of [...SLALOMS, ...TIMED]) {
      const city = createCitySim(bake);
      const cones = slalomCones(mission.slalom ?? []);
      for (const { x, z } of [mission.spawn, ...mission.checkpoints, ...(mission.pits ?? []), ...cones]) {
        expect([mission.id, x, z, city.isStreetAt(x, z), Math.abs(city.groundHeightAt(x, z, 0.5)) < 0.05]).toEqual([mission.id, x, z, true, true]);
        expect(city.spatialGrid.queryRadius(x, z, 0.5, []).filter((c) => c.kind === 'box' && Math.abs(x - (c.min.x + c.max.x) / 2) < (c.max.x - c.min.x) / 2 && Math.abs(z - (c.min.z + c.max.z) / 2) < (c.max.z - c.min.z) / 2 && !c.turn)).toEqual([]);
      }
    }
  });

  test('the races for time cannot be won without what the checkpoints give, and ask no more than 70 km/h of a hard run', () => {
    for (const { bake, mission } of TIMED) {
      const { legs } = raceCourse(mission, bake.roadGraph);
      const { timeFactor } = difficultyLevel('hard');
      let time = mission.timeLimitSec * timeFactor;
      let way = 0;
      legs.forEach((leg, i) => {
        way += leg.lengthM;
        expect(way / time).toBeLessThan(70 / 3.6);
        time += mission.bonusSec![i] * timeFactor;
      });
      expect(courseLength(raceCourse(mission, bake.roadGraph)) / mission.timeLimitSec).toBeGreaterThan(40);
    }
  });

  for (const { id, level, bake, mission } of SLALOMS) {
    test(`${id}: the slalom can be driven without a miss in the time a hard run has, on empty streets`, () => {
      const sim = new Simulation({ level, catalog: GAME_CONTENT, bake, vehicleId: 'kestrel_gt' });
      sim.setDifficulty('hard');
      for (let i = 0; i < 60; i++) sim.step(DT);
      sim.startMission(mission.id);
      const cones = sim.city.cones.props.filter((p) => !p.stored);
      expect(cones).toHaveLength(mission.slalom!.length);
      let others = 0;
      const drove = driveSlalom(sim, 14, { each: () => (others += sim.ecs.query(TrafficBrainComponent, ActiveComponent).filter((c) => sim.ecs.requireComponent(c, ActiveComponent).active).length) });
      expect(drove).toMatchObject({ state: 'completed', missed: 0 });
      expect(others).toBe(0);
    }, 60_000);
  }

  test('its cones go when another event starts, and stay for one that is driven again', () => {
    const [{ level, bake, mission }] = SLALOMS;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, bake, vehicleId: 'kestrel_gt' });
    const out = () => sim.city.cones.props.filter((p) => !p.stored).length;
    expect(out()).toBe(0);
    sim.startMission(mission.id);
    sim.city.cones.props[0].position.x += 9;
    sim.restartMission();
    expect(out()).toBe(mission.slalom!.length);
    expect(sim.city.cones.props[0].position).toEqual(sim.city.cones.props[0].homePosition);
    sim.leaveEvent();
    sim.step(DT);
    // Near ones stay until nobody is there to see them go.
    expect(out()).toBeGreaterThan(0);
    sim.settleAtPose(mission.spawn.x + 900, mission.spawn.z, 0);
    sim.step(DT);
    expect(out()).toBe(0);
    sim.startMission(mission.id);
    sim.startMission(TIMED[0].mission.id);
    expect(out()).toBe(0);
  }, 20_000);
});

describe('elsewhere', () => {
  test('the server drives a slalom run again, missed gates, cones and all, to the same time', () => {
    const [{ level, bake, missions }, { mission }] = [CITIES[0], SLALOMS[0]];
    const sim = new Simulation({ level, catalog: GAME_CONTENT, bake, vehicleId: 'kestrel_gt' });
    sim.agentCollisions = false;
    sim.police.enabled = false;
    sim.rivals.enabled = false;
    sim.roamers.enabled = false;
    sim.vehicle.nitroLocked = true;
    sim.resetArenaProps();
    sim.startMission(mission.id);
    const rec = new RunRecorder(sim, { levelId: 'midtown', missionId: mission.id, difficulty: 'easy', vehicleId: 'kestrel_gt', grip: 1 });
    sim.missions.difficulty = 'easy';
    const drove = driveSlalom(sim, 14, { skip: new Set([3, 12]), each: () => rec.afterStep() });
    expect(drove.state).toBe('completed');
    expect(drove.missed).toBeGreaterThanOrEqual(2);
    expect(drove.conesHit).toBeGreaterThan(0);
    const result = replayRun(rec.result!, { bake: bake as CityBake, missions });
    expect(result).toMatchObject({ ok: true, timeMs: Math.round(drove.timeSec * 1000) });
  }, 60_000);

  for (const { id, level, bake, mission } of SLALOMS) {
    test(`${id}: backing up in the middle of the row costs no gate, and the server agrees on the time`, () => {
      const sim = new Simulation({ level, catalog: GAME_CONTENT, bake, vehicleId: 'kestrel_gt' });
      sim.agentCollisions = false;
      sim.police.enabled = false;
      sim.rivals.enabled = false;
      sim.roamers.enabled = false;
      sim.vehicle.nitroLocked = true;
      sim.resetArenaProps();
      sim.startMission(mission.id);
      sim.missions.difficulty = 'easy';
      const rec = new RunRecorder(sim, { levelId: id, missionId: mission.id, difficulty: 'easy', vehicleId: 'kestrel_gt', grip: 1 });
      const each = () => rec.afterStep();
      const next = () => sim.missions.snapshot().slalomNext!;
      const past = (i: number) => {
        const g = mission.slalom![i];
        return (sim.vehicle.position.x - g.x) * g.nx + (sim.vehicle.position.z - g.z) * g.nz;
      };
      for (const gate of [3, mission.slalom!.length / 2 + 3]) {
        driveSlalom(sim, 14, { each, until: () => next() > gate });
        // Brake, then reverse to behind its line.
        for (let i = 0; i < 60 * 15 && past(gate) > -2; i++) {
          sim.setPlayerInput({ throttle: 0, brake: 1, steer: 0, handbrake: false });
          sim.step(DT);
          each();
        }
        expect(past(gate)).toBeLessThanOrEqual(-2);
        expect([next(), sim.missions.snapshot().slalomMissed]).toEqual([gate + 1, 0]);
      }
      const drove = driveSlalom(sim, 14, { each });
      expect(drove).toMatchObject({ state: 'completed', missed: 0 });
      const missions = CITIES.find((c) => c.id === id)!.missions;
      expect(replayRun(rec.result!, { bake, missions })).toMatchObject({ ok: true, timeMs: Math.round(drove.timeSec * 1000) });
    }, 60_000);
  }

  test('a slalom and a race with a pit gate are neither offered online nor taken by the server, other races are', () => {
    const room = new RaceRoom('lab', contentRaceTrack);
    room.join('a', 'a', [1, 0, 0]);
    for (const { id, mission } of EVENTS.filter((e) => ['blitz', 'checkpoint', 'circuit'].includes(e.mission.kind))) {
      const alone = Boolean(mission.slalom || mission.pits);
      // What the lobby's button goes by.
      const offered = start(mission).m.getHudState(mission.spawn, FORWARD).racesOnline;
      expect([mission.id, racesOnline(mission), offered, room.select(id, mission.id)]).toEqual([mission.id, !alone, !alone, !alone]);
      // Cops and robbers only starts there.
      expect(room.select(id, mission.id, 'pursuit')).toBe(true);
    }
  }, 30_000);

  test('no step of a longer mission is offered online, nor is free roam', () => {
    const stages = EVENTS.flatMap((e) => e.mission.stages ?? []);
    expect(stages.length).toBeGreaterThan(0);
    for (const stage of [...stages, new MissionManager(CITIES[0].missions).freeRoam]) expect([stage.id, racesOnline(stage)]).toEqual([stage.id, false]);
  });

  test('blocks that do not go together are found', () => {
    const step = (goal: object, over: Partial<MissionStep> = {}, scene: object = {}): MissionStep => ({
      id: 'main', start: 's', need: 'all', car: {}, limits: [],
      goals: [{ type: 'gates', checkpoints: ['a', 'b'], order: 'fixed', laps: 1, loop: false, ...goal }],
      scene: { rivals: false, streets: 'open', police: 'normal', policeShift: 0, freshProps: false, ...scene },
      ...over,
    });
    const slalom = [{ from: 'x', to: 'y', gates: 10 }];
    expect(stepClashes(step({ slalom }))).toEqual([]);
    expect(stepClashes(step({ slalom }, {}, { rivals: true }))).toHaveLength(1);
    expect(stepClashes(step({ slalom, laps: 2 }))).toHaveLength(1);
    expect(stepClashes(step({ slalom: [...slalom, { from: 'p', to: 'q', gates: 10 }, { from: 'r', to: 't', gates: 10 }] }))).toHaveLength(1);
    // The same line again, there or back, has to say after which checkpoint.
    const back = { from: 'y', to: 'x', gates: 10 };
    expect(stepClashes(step({ slalom: [...slalom, { ...back, after: 'a' }] }))).toEqual([]);
    expect(stepClashes(step({ slalom: [...slalom, back] }))).toHaveLength(1);
    expect(stepClashes(step({ slalom: [...slalom, ...slalom] }))).toHaveLength(1);
    for (const after of ['b', 'x']) expect(stepClashes(step({ slalom: [{ ...back, after }] }))).toHaveLength(1);
    expect(stepClashes(step({ slalom: [{ ...back, after: 'a' }], order: 'any' }))).toHaveLength(1);
    expect(stepClashes(step({ slalom: [{ ...back, after: 'a' }, { from: 'p', to: 'q', gates: 4 }] }))).toHaveLength(1);
    expect(stepClashes(step({}, { limits: [{ type: 'time', sec: 60, bonus: [{ at: 'a', sec: 5 }] }] }))).toEqual([]);
    expect(stepClashes(step({}, { limits: [{ type: 'time', sec: 60, bonus: [{ at: 'x', sec: 5 }] }] }))).toHaveLength(1);
    expect(stepClashes(step({}, { limits: [{ type: 'time', sec: 0, bonus: [{ at: 'a', sec: 5 }] }] }))).toHaveLength(1);
  });

  test('the editor names their markers and keeps them all when it makes steps of them', () => {
    for (const { level, mission } of [...SLALOMS, ...TIMED]) {
      const index = level.missions.findIndex((m) => m.id === mission.id);
      const split = splitIntoSteps(level as never, index);
      if (!split.ok) throw new Error(split.error);
      const missions = Level.shape.missions.parse([split.doc.missions![index]]);
      const [first] = missionsFromLevel({ ...level, missions })[0].stages!;
      for (const key of ['slalom', 'pits', 'bonusSec'] as const) expect(first[key]).toEqual(mission[key]);
      expect(first.blocks!.scene.traffic).toBe(mission.traffic);
      const named = new Set(missionMarkers(missions[0]));
      for (const id of missionMarkers(level.missions[index])) expect(named.has(id)).toBe(true);
    }
  });

  test('the gates of an event all have one to stand in the world', () => {
    for (const { bake, mission } of [...SLALOMS, ...TIMED]) {
      const m = new MissionManager([mission], bake.roadGraph);
      m.startMissionById(mission.id, 0);
      const marks = new RaceGateMarks(bake.roadGraph, GATE_LOOK.widestCorner).update(m, mission.spawn, null);
      expect(marks.length).toBeLessThanOrEqual(mostMarks(mission));
      expect(marks.map((g) => g.look)).toEqual(mission.slalom ? ['next', 'finish', 'slalom', 'slalomAfter'] : ['bonus', 'after', 'pit']);
    }
  });
});

import { describe, expect, test } from 'bun:test';
import { parseRunRecording, RACE_COUNTDOWN_MS, type RunRecordingDTO } from '@metro/shared';
import { type Level, type MissionStep, stepClashes } from '@metro/content';
import { KinematicBodyComponent, RivalBrainComponent } from '@metro/sim/ecs/components';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { type MissionDefinition, MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { advanceGates, courseDistance, courseLength, newGateProgress, type RaceCourse, raceCourse } from '@metro/sim/game/raceGates';
import { replayRun } from '@metro/sim/sim/ghostReplay';
import { Simulation } from '@metro/sim/sim/Simulation';
import { contentRaceTrack } from '../apps/server/src/race/raceTrack';
import { RaceRoom } from '../apps/server/src/race/RaceRoom';
import { BestRunStore } from '../src/game/services/BestRunStore';
import { GATE_LOOK } from '../src/game/content/gateLook';
import { RaceGateMarks } from '../src/game/raceGateMarks';
import { RunRecorder } from '../src/sim/runRecorder';

const DT = 1 / 60;
/** Of the first race: not on the way to each other, so passed in just this order. */
const OTHER_WAY = [2, 0, 1, 3];
type Point = { x: number; z: number };

const RACES = ['midtown', 'chicago'].flatMap((id) => {
  const level = getLevel(id);
  const graph = bakeLevel(level, GAME_CONTENT).roadGraph;
  return missionsFromLevel(level).filter((m) => m.kind === 'checkpoint').map((mission) => ({ id, graph, mission }));
});

/** Places 0.5 m apart along the roads through `gates`, from the start. */
function along(mission: MissionDefinition, graph: (typeof RACES)[number]['graph'], gates: readonly number[], sideM = 0): Point[] {
  const { legs } = raceCourse({ ...mission, anyOrder: false, checkpoints: gates.map((i) => mission.checkpoints[i]) }, graph);
  const line = legs.flatMap((l) => l.points);
  const out: Point[] = [];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    for (let m = 0; m < len; m += 0.5) {
      const off = sideM * Math.sin(out.length / 40);
      out.push({ x: a.x + ((b.x - a.x) * m) / len - ((b.z - a.z) / len) * off, z: a.z + ((b.z - a.z) * m) / len + ((b.x - a.x) / len) * off });
    }
  }
  out.push(line[line.length - 1]);
  return out;
}

function passed(course: RaceCourse, line: readonly Point[], options = {}): { gate: number; time: number }[] {
  const p = newGateProgress();
  const out: { gate: number; time: number }[] = [];
  for (let i = 1; i < line.length; i++) advanceGates(course, p, line[i - 1].x, line[i - 1].z, line[i].x, line[i].z, i - 1, i, { ...options, onPass: (gate, _lap, time) => out.push({ gate, time }) });
  return out;
}

const orders = (gates: readonly number[]): number[][] => (gates.length < 2 ? [[...gates]] : gates.flatMap((g) => orders(gates.filter((o) => o !== g)).map((rest) => [g, ...rest])));

describe('checkpoints in any order', () => {
  test('are the six checkpoint races, and nothing else', () => {
    expect(RACES.map(({ mission }) => [mission.id, mission.anyOrder])).toEqual(
      ['checkpoint-midtown-loop', 'class-compact-cup', 'class-special-sprint', 'checkpoint-east-side-dash', 'chicago-loop-race', 'chicago-lakefront-sprint'].map((id) => [id, true]),
    );
    for (const id of ['midtown', 'chicago']) for (const m of missionsFromLevel(getLevel(id))) if (m.kind !== 'checkpoint') expect([m.id, m.anyOrder]).toEqual([m.id, false]);
  });

  test('a drive in the listed order passes the same gates at the same times as it always did', () => {
    for (const { graph, mission } of RACES) {
      const before = raceCourse({ ...mission, anyOrder: false }, graph);
      for (const side of [0, 3, 7]) {
        const line = along(mission, graph, mission.checkpoints.map((_, i) => i), side);
        const old = passed(before, line);
        expect(old.length).toBe(mission.checkpoints.length);
        expect(passed(raceCourse(mission, graph), line)).toEqual(old);
      }
    }
  });

  test('every order gets there, but the finish counts only last', () => {
    for (const { graph, mission } of RACES) {
      const finish = mission.checkpoints.length - 1;
      const course = raceCourse(mission, graph);
      for (const order of orders([...Array(finish).keys()])) {
        const got = passed(course, along(mission, graph, [...order, finish])).map((g) => g.gate);
        expect([...got].sort()).toEqual([...Array(finish + 1).keys()]);
        expect(got[finish]).toBe(finish);
      }
      // Straight to the finish: it is not there yet.
      expect(passed(course, along(mission, graph, [finish])).map((g) => g.gate)).not.toContain(finish);
      // Rivals keep to their line.
      expect(passed(course, along(mission, graph, [1, 0, ...[...Array(finish + 1).keys()].slice(2)]), { inOrder: true })[0].gate).toBe(0);
    }
  });

  test('how far a car has got rises steadily on the best way and agrees with the old measure', () => {
    for (const { graph, mission } of RACES) {
      const course = raceCourse(mission, graph);
      const before = raceCourse({ ...mission, anyOrder: false }, graph);
      const p = newGateProgress();
      const line = along(mission, graph, mission.checkpoints.map((_, i) => i), 3);
      let last = courseDistance(course, p, line[0].x, line[0].z);
      let apart = 0;
      let back = 0;
      let leap = 0;
      for (let i = 1; i < line.length; i++) {
        advanceGates(course, p, line[i - 1].x, line[i - 1].z, line[i].x, line[i].z, 0, 0);
        const now = courseDistance(course, p, line[i].x, line[i].z);
        apart = Math.max(apart, Math.abs(now - courseDistance(before, p, line[i].x, line[i].z)));
        back = Math.max(back, last - now);
        leap = Math.max(leap, now - last);
        last = now;
      }
      expect([mission.id, apart < 30, back < 12, leap < 35]).toEqual([mission.id, true, true, true]);
      expect(p.finished).toBe(true);
      expect(courseDistance(course, p, 0, 0)).toBeCloseTo(courseLength(course), 6);
    }
  });
  test('cars that took different gates are ranked by what they have left', () => {
    const { graph, mission } = RACES[0];
    const course = raceCourse(mission, graph);
    const at = (gate: number) => mission.checkpoints[gate];
    const done = (taken: number, p: Point) => courseDistance(course, { lap: 1, checkpointIndex: 0, taken }, p.x, p.z);
    // Side by side, one of them has a gate to go back for; so does one who began at the far end.
    expect(done(0b011, at(1))).toBeGreaterThan(done(0b010, at(1)) + 100);
    expect(done(0b001, at(0))).toBeGreaterThan(done(0b100, at(2)));
    expect(done(0b011, at(1))).toBeGreaterThan(done(0b001, at(0)));
    expect(done(0b111, at(2))).toBeGreaterThan(done(0b011, at(1)));
    // The server's word on a car nobody has seen: as far as at one of its gates.
    expect(done(0b001, { x: NaN, z: NaN })).toBeCloseTo(done(0b001, at(0)), 6);
    expect(done(0, { x: NaN, z: NaN })).toBe(0);
  });

  test('two in any order do not go with laps', () => {
    const step = (goal: object): MissionStep => ({ id: 'main', start: 's', goals: [{ type: 'gates', checkpoints: ['a', 'b'], order: 'any', laps: 1, loop: false, ...goal }], need: 'all', limits: [], scene: { rivals: false, streets: 'open', police: 'normal', policeShift: 0, freshProps: false }, car: {} }) as MissionStep;
    expect(stepClashes(step({}))).toEqual([]);
    expect(stepClashes(step({ laps: 2 }))).toHaveLength(1);
    expect(stepClashes(step({ checkpoints: [...'abcdefghijkl'] }))).toHaveLength(1);
  });
});

/** Drives a mission by putting the player along `line`, so many places a step. */
function follow(missions: MissionManager, line: readonly Point[], pace = 1, onStep?: (at: { x: number; y: number; z: number }) => void): void {
  for (let i = 0; i < line.length && missions.state !== 'completed'; i += pace) {
    const at = { x: line[i].x, y: 0.8, z: line[i].z };
    missions.step(at, { x: 0, y: 0, z: -1 }, 0, DT);
    onStep?.(at);
  }
}

describe('a race in any order, driven', () => {
  const { graph } = RACES[0];
  const mission: MissionDefinition = { ...RACES[0].mission, hasRivals: false, timeLimitSec: 0, timeLimitByTier: undefined };
  const start = (saved?: BestRunStore) => {
    const missions = new MissionManager([mission], graph);
    if (saved) missions.saveBestRuns(saved);
    missions.startMissionById(mission.id, 0);
    return missions;
  };
  const line = (order: number[]) => along(mission, graph, order);
  const hud = (missions: MissionManager) => missions.getHudState({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });

  test('the arrow points at an open gate, the others show, and the finish only at the end', () => {
    const missions = start();
    const finish = mission.checkpoints[3];
    const marks = new RaceGateMarks(graph, GATE_LOOK.widestCorner);
    let changes = 0;
    let last = '';
    follow(missions, line(OTHER_WAY), 2, (at) => {
      if (missions.state === 'completed') return;
      const { target } = missions;
      if (target!.label !== last) changes++;
      last = target!.label;
      const shown = marks.update(missions, at, null);
      expect(shown.length).toBe(1 + missions.otherTargets.length);
      expect(shown.length).toBe(Math.max(1, 3 - missions.gateProgress.checkpointIndex));
      expect(shown.some((s) => s.look === 'finish')).toBe(target!.x === finish.x && target!.z === finish.z);
    });
    expect(missions.state).toBe('completed');
    // It does not flicker between two.
    expect(changes).toBeLessThan(9);
    expect(missions.target).toBeNull();
  });

  test('the best run is compared with only where both have passed the same gates', () => {
    const data = new Map<string, string>();
    const store = new BestRunStore(() => 'midtown', { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) });
    follow(start(store), line([0, 1, 2, 3]), 1);
    expect(store.recall(mission.id)!.order).toEqual([0, 1, 2, 3]);
    const again = start(store);
    const seen: [string, boolean][] = [];
    let gates = 0;
    follow(again, line(OTHER_WAY), 2, () => {
      const { split } = hud(again);
      if (!split || split.gate === gates) return;
      gates = split.gate;
      seen.push([split.label, split.deltaSec !== null]);
    });
    const label = (i: number) => mission.checkpoints[i].label;
    expect(seen).toEqual([[label(2), false], [label(0), false], [label(1), true], [label(3), true]]);
    expect(hud(again).behindBestSec).toBeLessThan(0);
    // A best kept before there was an order still counts, as the listed one.
    const saved = store.recall(mission.id)!;
    data.clear();
    store.keep({ id: mission.id, timeSec: saved.timeSec, splits: saved.splits });
    const third = start(store);
    expect(hud(third).timeToBeatSec).toBeCloseTo(saved.timeSec, 3);
    follow(third, line([0]), 2);
    expect(hud(third).behindBestSec).not.toBeNull();
  });

  test('a rewind and a rebuilt world bring back which gates were passed', () => {
    const missions = start();
    follow(missions, line([2]), 1);
    const early = missions.snapshot();
    follow(missions, line([2, 0]).slice(line([2]).length), 1);
    expect(missions.gateProgress.taken).toBe(0b101);
    const { splits: _s, gateOrder: _o, ...rewind } = early;
    missions.restore(rewind);
    expect([missions.gateProgress.taken, missions.gateProgress.checkpointIndex]).toEqual([0b100, 1]);
    const other = start();
    other.restore(JSON.parse(JSON.stringify(early)));
    expect(other.gateProgress.taken).toBe(0b100);
  });
});

describe('others who judge a race in any order', () => {
  test('the server takes any order and tells everyone which gates each has', () => {
    const { graph, mission } = RACES[0];
    const track = contentRaceTrack('midtown', mission.id)!;
    const room = new RaceRoom('lab', () => track);
    room.join('a', 'a', [1, 0, 0]);
    room.select('midtown', mission.id);
    room.setReady('a', true, 'midtown', 0);
    room.tick(RACE_COUNTDOWN_MS);
    let t = RACE_COUNTDOWN_MS;
    const taken: number[] = [];
    for (const { x, z } of along(mission, graph, OTHER_WAY)) {
      room.carState('a', x, z, (t += 12));
      const now = room.snapshot(t).racers[0].gatesTaken!;
      if (now !== taken[taken.length - 1]) taken.push(now);
    }
    expect(taken).toEqual([0, 0b0100, 0b0101, 0b0111, 0b1111]);
    expect(room.snapshot(t).racers[0].place).toBe(1);
  });

  /** A time trial flat out through three gates ahead of the start, recorded on `level`. */
  const record = (level: Level): RunRecordingDTO => {
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.agentCollisions = false;
    sim.startMission('test-gates');
    sim.resetArenaProps();
    const rec = new RunRecorder(sim, { levelId: 'midtown', missionId: 'test-gates', difficulty: 'easy', vehicleId: 'kestrel_gt', grip: 1 });
    for (let i = 0; i < 60 * 30 && rec.state === 'recording'; i++) {
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
      sim.step(DT);
      rec.afterStep();
    }
    expect(rec.state).toBe('finished');
    return parseRunRecording(JSON.parse(JSON.stringify(rec.result)))!;
  };
  const threeGates = (order: 'fixed' | 'any'): Level => {
    const level = structuredClone(getLevel('midtown')) as Level;
    const { start } = level.missions.find((m) => m.id === 'checkpoint-midtown-loop')!;
    const from = level.entities.find((e) => e.id === start)!;
    if (from.kind !== 'marker') throw new Error('no marker');
    const ids = [40, 70, 100].map((m) => {
      const id = `cp-test-${m}`;
      level.entities.push({ ...from, id, at: [from.at[0] - Math.sin(from.yawRad) * m, 0, from.at[2] - Math.cos(from.yawRad) * m], radius: 10 });
      return id;
    });
    level.missions.push({ id: 'test-gates', title: 'Gates', kind: 'checkpoint', start, checkpoints: ids, order, timeLimitSec: 30 } as Level['missions'][number]);
    return level;
  };

  test('a run recorded when the order was fixed still checks out, with the same time', () => {
    const run = record(threeGates('fixed'));
    const level = threeGates('any');
    const result = replayRun(run, { bake: bakeLevel(level, GAME_CONTENT), missions: missionsFromLevel(level) });
    expect(result.ok && result.timeMs).toBe(run.timeMs);
  }, 20_000);

  test('rivals race it to the end by their line, and the places follow', () => {
    const sim = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.startMission('chicago-loop-race');
    const rivals = sim.ecs.query(RivalBrainComponent, KinematicBodyComponent).map((id) => sim.ecs.requireComponent(id, RivalBrainComponent)).filter((r) => r.carClass === null);
    let place = 0;
    for (let i = 0; i < 60 * 240 && !rivals.every((r) => r.finished); i++) {
      // Off the line and then left standing.
      sim.setPlayerInput({ throttle: i < 30 ? 0.4 : 0, brake: 0, steer: 0, handbrake: i >= 30 });
      sim.step(DT);
      if (i === 60 * 20) place = sim.missions.getHudState(sim.vehicle.position, { x: 0, y: 0, z: -1 }).racePosition;
    }
    expect(rivals.map((r) => r.finished)).toEqual(rivals.map(() => true));
    expect(place).toBe(rivals.length + 1);
  }, 90_000);
});

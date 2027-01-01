import { describe, expect, test } from 'bun:test';
import { RACE_COUNTDOWN_MS } from '@metro/shared';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import { MissionDefinition, MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { advanceGates, courseDistance, CourseMission, newGateProgress, raceCourse, splitsAlong } from '@metro/sim/game/raceGates';
import { KinematicBodyComponent, RivalBrainComponent } from '@metro/sim/ecs/components';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RaceRoom } from '../apps/server/src/race/RaceRoom';
import { contentRaceTrack, RaceTrack } from '../apps/server/src/race/raceTrack';

const DT = 1 / 60;
const FWD = { x: 0, y: 0, z: -1 };

/** A square of 200 m a side driven clockwise from the middle of its west side, two laps. */
const SQUARE: CourseMission = {
  kind: 'circuit',
  laps: 2,
  spawn: { x: 0, z: 100, yawRad: 0 },
  checkpoints: [
    { x: 0, z: 0, radius: 10 },
    { x: 200, z: 0, radius: 10 },
    { x: 200, z: 200, radius: 10 },
    { x: 0, z: 200, radius: 10 },
  ],
};
/** One gate 100 m north of the start. */
const straight = (kind: CourseMission['kind'], extra: Partial<CourseMission> = {}): CourseMission => ({
  kind,
  spawn: { x: 0, z: 0, yawRad: 0 },
  checkpoints: [{ x: 0, z: -100, radius: 10 }],
  ...extra,
});

/** Drives through `points` in steps of `stepM`, `dt` seconds each. */
function drive(course: ReturnType<typeof raceCourse>, p: ReturnType<typeof newGateProgress>, points: Array<[number, number]>, stepM = 1, onStep?: (x: number, z: number) => void): number {
  let passed = 0;
  let t = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / stepM));
    for (let k = 0; k < n; k++) {
      const at = (f: number) => [ax + (bx - ax) * f, az + (bz - az) * f] as const;
      const [x0, z0] = at(k / n);
      const [x1, z1] = at((k + 1) / n);
      passed += advanceGates(course, p, x0, z0, x1, z1, t, t + DT);
      t += DT;
      onStep?.(x1, z1);
    }
  }
  return passed;
}
const LAP: Array<[number, number]> = [[0, 0], [200, 0], [200, 200], [0, 200]];

/** A director on the start line of this one event. */
function directing(m: MissionDefinition, graph: CityRoadGraph | null = null): MissionManager {
  const director = new MissionManager([m], graph);
  director.startMissionById(m.id, 0);
  return director;
}

describe('passing a gate', () => {
  test('counts for a car that jumps right over it between two positions, at the time it got there', () => {
    const p = newGateProgress();
    // 200 m in one second; the gate's edge is 90 m on.
    expect(advanceGates(raceCourse(straight('blitz')), p, 0, 0, 0, -200, 5, 6)).toBe(1);
    expect(p.finished).toBe(true);
    expect(p.lastGateTime).toBeCloseTo(5.45, 5);
  });

  test('several gates met in one go are passed in order, each at its own time', () => {
    const course = raceCourse(straight('blitz', { checkpoints: [{ x: 0, z: -50, radius: 10 }, { x: 0, z: -100, radius: 10 }, { x: 0, z: -150, radius: 10 }] }));
    const p = newGateProgress();
    const times: number[] = [];
    expect(advanceGates(course, p, 0, 0, 0, -200, 0, 2, { onPass: (_g, _l, t) => times.push(t) })).toBe(3);
    expect(times.map((t) => +t.toFixed(4))).toEqual([0.4, 0.9, 1.4]);
  });

  test('a near miss does not count', () => {
    expect(advanceGates(raceCourse(straight('blitz')), newGateProgress(), 10.5, 0, 10.5, -200, 0, 1)).toBe(0);
  });

  test('a car already inside when its turn comes passes it without leaving first', () => {
    const course = raceCourse(straight('circuit', { checkpoints: [{ x: 0, z: -50, radius: 10 }, { x: 0, z: -55, radius: 10 }] }));
    const p = newGateProgress();
    drive(course, p, [[0, 0], [0, -42]]);
    expect(p.finished).toBe(false);
    // Parked: standing still inside both.
    p.checkpointIndex = 1;
    expect(advanceGates(course, p, 0, -52, 0, -52, 0, DT)).toBe(1);
  });

  test('a gate can be as wide as the level says, across the road only', () => {
    const course = raceCourse(straight('circuit', { checkpoints: [{ x: 0, z: -100, radius: 10, gate: { widthM: 60 } }] }));
    expect(advanceGates(course, newGateProgress(), 28, 0, 28, -200, 0, 1)).toBe(1);
    expect(advanceGates(course, newGateProgress(), 42, 0, 42, -200, 0, 1)).toBe(0);
    expect(advanceGates(course, newGateProgress(), 28, 0, 28, -85, 0, 1)).toBe(0);
  });
});

describe('which way a gate is passed', () => {
  test('a circuit gate driven the wrong way does not count, and says so', () => {
    const p = newGateProgress();
    const course = raceCourse(straight('circuit'));
    expect(drive(course, p, [[0, -150], [0, -50]])).toBe(0);
    expect(p.wrongWay).toBe(true);
    // Round the block and through it properly.
    expect(drive(course, p, [[0, -50], [0, -150]])).toBe(1);
    expect(p.wrongWay).toBe(false);
  });

  test('going in the wrong way and stopping there does not count; turning round inside does', () => {
    const p = newGateProgress();
    const course = raceCourse(straight('circuit'));
    drive(course, p, [[0, -150], [0, -100]]);
    expect(advanceGates(course, p, 0, -100, 0, -100, 9, 9 + DT)).toBe(0);
    expect(drive(course, p, [[0, -100], [0, -108]])).toBe(1);
  });

  test('sliding straight across is not driving through', () => {
    expect(drive(raceCourse(straight('circuit')), newGateProgress(), [[-40, -100], [40, -100]])).toBe(0);
  });

  test('blitz and checkpoint races find their own way, so their gates count from any side', () => {
    for (const kind of ['blitz', 'checkpoint', 'delivery'] as const) expect(drive(raceCourse(straight(kind)), newGateProgress(), [[0, -150], [0, -50]])).toBe(1);
  });

  test('the level can settle it either way', () => {
    const cp = (gate: object) => ({ checkpoints: [{ x: 0, z: -100, radius: 10, gate }] });
    expect(drive(raceCourse(straight('circuit', cp({ anyWay: true }))), newGateProgress(), [[0, -150], [0, -50]])).toBe(1);
    expect(drive(raceCourse(straight('blitz', cp({ anyWay: false }))), newGateProgress(), [[0, -150], [0, -50]])).toBe(0);
    // Facing south.
    expect(drive(raceCourse(straight('circuit', cp({ yawRad: Math.PI }))), newGateProgress(), [[0, -150], [0, -50]])).toBe(1);
  });
});

describe('laps', () => {
  test('a lap counts only with every gate passed, in order', () => {
    const course = raceCourse(SQUARE);
    const p = newGateProgress();
    // Straight across from the first corner to the last: nothing after the first counts.
    drive(course, p, [[0, 100], [0, 0], [0, 200], [0, 0]]);
    expect([p.lap, p.checkpointIndex]).toEqual([1, 1]);
    drive(course, p, [...LAP, [0, 0]]);
    expect([p.lap, p.checkpointIndex]).toEqual([2, 1]);
    drive(course, p, LAP);
    expect(p.finished).toBe(true);
  });

  test('a lap with one gate needs the car to leave it and come back', () => {
    const course = raceCourse(straight('circuit', { laps: 3, checkpoints: [{ x: 0, z: -100, radius: 10, gate: { anyWay: true } }] }));
    const p = newGateProgress();
    drive(course, p, [[0, 0], [0, -100], [0, -101]]);
    for (let i = 0; i < 60; i++) advanceGates(course, p, 0, -101, 0, -101, 0, DT);
    expect(p.lap).toBe(2);
    drive(course, p, [[0, -101], [0, -140], [0, -100]]);
    expect(p.lap).toBe(3);
  });
});

describe('who is ahead', () => {
  test('distance along the course only grows, with no leap at a gate or the lap line', () => {
    const course = raceCourse(SQUARE);
    const p = newGateProgress();
    let last = courseDistance(course, p, 0, 100);
    expect(last).toBe(0);
    drive(course, p, [[0, 100], ...LAP, ...LAP], 1, (x, z) => {
      const now = courseDistance(course, p, x, z);
      expect(now).toBeGreaterThanOrEqual(last - 1e-6);
      expect(now - last).toBeLessThan(12); // a gate counts from its edge, 10 m early
      last = now;
    });
    expect(last).toBeCloseTo(100 + 600 + 800, 3);
  });

  test('cars waiting behind the start line are behind the one on it', () => {
    const course = raceCourse(SQUARE);
    const at = (z: number) => courseDistance(course, newGateProgress(), 0, z);
    expect(at(106)).toBeCloseTo(-6);
    expect(at(112)).toBeLessThan(at(106));
  });
});

describe('the player’s mission', () => {
  const mission = (m: CourseMission, extra: Partial<MissionDefinition> = {}): MissionDefinition =>
    ({ id: 'm', title: '', subtitle: '', timeLimitSec: 0, ...m, spawn: { y: 0, ...m.spawn }, checkpoints: m.checkpoints.map((c, i) => ({ label: `G${i + 1}`, ...c })), ...extra }) as MissionDefinition;
  /** Steps a manager along a line at `speed` m/s until it ends or the line does. */
  const run = (m: MissionManager, points: Array<[number, number]>, speed: number) => {
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1];
      const [bx, bz] = points[i];
      const n = Math.ceil(Math.hypot(bx - ax, bz - az) / (speed * DT));
      for (let k = 1; k <= n && (m.state === 'idle' || m.state === 'active'); k++) m.step({ x: ax + ((bx - ax) * k) / n, y: 0, z: az + ((bz - az) * k) / n }, FWD, 0, DT, true);
    }
  };
  const HERE = { x: 0, y: 0, z: 0 };

  test('the finish time is when the line was crossed, not the end of that step', () => {
    const m = directing(mission(straight('blitz')));
    run(m, [[0, 0], [0, -200]], 50);
    expect(m.state).toBe('completed');
    // The first step only shows where the car is, so the run is measured from there.
    expect(m.elapsed).toBeCloseTo(90 / 50, 3);
  });

  test('over the line before the clock ran out in the same step still wins', () => {
    const inTime = directing(mission(straight('blitz'), { timeLimitByTier: { normal: 1.802 } }));
    run(inTime, [[0, 0], [0, -200]], 50);
    expect(inTime.state).toBe('completed');
    const late = directing(mission(straight('blitz'), { timeLimitByTier: { normal: 1.798 } }));
    run(late, [[0, 0], [0, -200]], 50);
    expect(late.state).toBe('failed');
  });

  test('tells a player driving a circuit backwards, until they turn round', () => {
    const m = directing(mission(SQUARE));
    run(m, [[0, 100], [0, 0], [60, 0]], 25);
    expect(m.getHudState(HERE, FWD).wrongWay).toBe(false);
    run(m, [[60, 0], [30, 0]], 25);
    expect(m.getHudState(HERE, FWD).wrongWay).toBe(true);
    run(m, [[30, 0], [40, 0]], 25);
    expect(m.getHudState(HERE, FWD).wrongWay).toBe(false);
  });

  test('being put on a gate by a reset is not driving through what lies between', () => {
    const m = directing(mission({ ...SQUARE, laps: 1 }));
    run(m, [[0, 100], [0, 50]], 25);
    m.step({ x: 0, y: 0, z: -90 }, FWD, 0, DT, true); // over the first gate
    expect(m.snapshot().checkpointIndex).toBe(0);
  });

  test('splits compare with the best run of the session, gate by gate', () => {
    const m = directing(mission({ ...SQUARE, laps: 1 }));
    const ROUND: Array<[number, number]> = [[0, 100], ...LAP];
    run(m, ROUND, 25);
    expect(m.getHudState(HERE, FWD).split).toMatchObject({ gate: 4, label: 'G4', deltaSec: null });
    m.restartCurrentMission(0);
    run(m, [[0, 100], [0, 5]], 50);
    const split = m.getHudState(HERE, FWD).split!;
    expect(split.gate).toBe(1);
    expect(split.deltaSec!).toBeCloseTo(90 / 50 - 90 / 25, 2);
  });

  test('a rewind over a gate takes its split back, and the gate can be passed again', () => {
    const m = directing(mission({ ...SQUARE, laps: 1 }));
    run(m, [[0, 100], [0, 30]], 25);
    const before = m.snapshot();
    delete before.splits; // as the rewind buffer keeps it
    run(m, [[0, 30], [0, 0]], 25);
    expect(m.snapshot().splits).toHaveLength(1);
    m.restore(before);
    expect(m.snapshot().splits).toHaveLength(0);
    run(m, [[0, 30], [0, 0]], 25);
    expect(m.snapshot().splits).toHaveLength(1);
  });

  test('a ghost’s track gives the times it passed each gate', () => {
    const course = raceCourse({ ...SQUARE, laps: 1 });
    const samples = Array.from({ length: 71 }, (_, i) => {
      const m = i * 10;
      const [x, z] = m <= 100 ? [0, 100 - m] : m <= 300 ? [m - 100, 0] : m <= 500 ? [200, m - 300] : [200 - (m - 500), 200];
      return { t: m / 25, x, z };
    });
    expect(splitsAlong(course, samples).splits.map((t) => +t.toFixed(2))).toEqual([3.6, 11.6, 19.6, 27.6]);
  });
});

describe('the server’s referee', () => {
  const TRACK: RaceTrack = { levelId: 't', missionId: 'm', title: '', ...SQUARE, laps: 1, spawn: { ...SQUARE.spawn, y: 0 } };
  const racing = (track: RaceTrack, ...peers: string[]) => {
    const r = new RaceRoom('lab', () => track);
    for (const p of peers) r.join(p, p, [1, 0, 0]);
    r.select(track.levelId, track.missionId);
    for (const p of peers) r.setReady(p, true, track.levelId, 0);
    r.tick(RACE_COUNTDOWN_MS);
    return r;
  };
  /** Sends states along `points` at 40 m/s every `everyMs`. */
  const send = (r: RaceRoom, peer: string, points: Array<[number, number]>, everyMs: number, delayMs = 0) => {
    let t = RACE_COUNTDOWN_MS;
    r.carState(peer, points[0][0], points[0][1], t);
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1];
      const [bx, bz] = points[i];
      const n = Math.round(Math.hypot(bx - ax, bz - az) / (0.04 * everyMs));
      for (let k = 1; k <= n; k++) r.carState(peer, ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, (t += everyMs) + delayMs);
    }
  };
  const ROUND: Array<[number, number]> = [[0, 100], ...LAP];

  test('reads the finish between two states, so a slow connection loses no time', () => {
    const times = [20, 100, 250].map((ms) => {
      const r = racing(TRACK, 'a');
      send(r, 'a', ROUND, ms);
      return r.snapshot(0).racers[0].finishMs!;
    });
    for (const t of times) expect(Math.abs(t - (690 / 40) * 1000)).toBeLessThanOrEqual(1);
  });

  test('a circuit driven backwards counts nothing', () => {
    const r = racing(TRACK, 'a');
    send(r, 'a', [[0, 100], [0, 200], [200, 200], [200, 0], [0, 0], [0, 60]], 50);
    expect(r.snapshot(0).racers[0].checkpointIndex).toBe(0);
  });

  test('of two cars at the same gate, the one that got there first is ahead', () => {
    const r = racing(TRACK, 'a', 'b');
    send(r, 'b', [[0, 100], [0, 0]], 50);
    send(r, 'a', [[0, 100], [0, 0]], 50, 400);
    expect(r.snapshot(0).racers.map((x) => x.peerId)).toEqual(['b', 'a']);
  });

  test('uses the very gates the clients do, on every race of both cities', () => {
    for (const id of ['midtown', 'chicago']) {
      const level = getLevel(id);
      const graph = bakeLevel(level, GAME_CONTENT).roadGraph;
      for (const m of missionsFromLevel(level).filter((x) => ['blitz', 'checkpoint', 'circuit'].includes(x.kind))) {
        expect(contentRaceTrack(id, m.id)!.course).toEqual(directing(m, graph).course);
      }
    }
  }, 20_000);
});

describe('the cities’ own races', () => {
  for (const id of ['midtown', 'chicago', 'midtown-classic']) {
    test(`every race of ${id} can be driven to the finish along its roads`, () => {
      const level = getLevel(id);
      const graph = bakeLevel(level, GAME_CONTENT).roadGraph;
      for (const m of missionsFromLevel(level).filter((x) => ['blitz', 'checkpoint', 'circuit', 'delivery'].includes(x.kind))) {
        const course = raceCourse(m, graph);
        const p = newGateProgress();
        const once = course.legs.flatMap((l) => l.points.map((q): [number, number] => [q.x, q.z]));
        const again = [...(course.wrap?.points ?? []), ...course.legs.slice(1).flatMap((l) => l.points)].map((q): [number, number] => [q.x, q.z]);
        const line = [...once];
        for (let lap = 1; lap < course.laps; lap++) line.push(...again);
        drive(course, p, line, 1);
        expect([m.id, p.finished]).toEqual([m.id, true]);
        expect([m.id, course.gates.every((g) => g.directional)]).toEqual([m.id, m.kind === 'circuit']);
        // The grid waits behind the line, facing the way the race goes.
        const f = { x: -Math.sin(m.spawn.yawRad), z: -Math.cos(m.spawn.yawRad) };
        const back = courseDistance(course, newGateProgress(), m.spawn.x - f.x * 6.5, m.spawn.z - f.z * 6.5);
        const front = courseDistance(course, newGateProgress(), m.spawn.x + f.x * 6.5, m.spawn.z + f.z * 6.5);
        expect([m.id, back < 0, front > 0]).toEqual([m.id, true, true]);
      }
    });

    test(`every start of ${id} faces along its route`, () => {
      const level = getLevel(id);
      const { roadGraph } = bakeLevel(level, GAME_CONTENT);
      for (const m of missionsFromLevel(level)) {
        const { x, z, yawRad } = m.spawn;
        const f = { x: -Math.sin(yawRad), z: -Math.cos(yawRad) };
        if (m.checkpoints.length === 0) continue;
        const road = raceCourse(m, roadGraph).legs[0].points;
        const on = road.find((q) => Math.hypot(q.x - x, q.z - z) > 10)!;
        expect([m.id, (f.x * (on.x - x) + f.z * (on.z - z)) / Math.hypot(on.x - x, on.z - z) > 0.8]).toEqual([m.id, true]);
      }
    });
  }
});

describe('rivals', () => {
  const start = (missionId: string) => {
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.traffic.density = 0;
    sim.police.enabled = false;
    sim.startMission(missionId);
    sim.setPlayerInput({ throttle: 0.3, brake: 0, steer: 0, handbrake: false });
    for (let i = 0; i < 20; i++) sim.step(DT);
    sim.setPlayerInput({ throttle: 0, brake: 1, steer: 0, handbrake: true });
    const mission = sim.missions.getCurrentMission();
    const racers = sim.ecs
      .query(RivalBrainComponent, KinematicBodyComponent)
      .map((id) => ({ brain: sim.ecs.requireComponent(id, RivalBrainComponent), body: sim.ecs.requireComponent(id, KinematicBodyComponent).body }))
      .filter((r) => r.brain.racesIn(mission.carClass));
    return { sim, mission, racers };
  };

  test('follow the road from the grid when the first junction is far off', () => {
    const { sim, racers } = start('checkpoint-east-side-dash');
    for (let i = 0; i < 60 * 45; i++) sim.step(DT);
    expect(racers.length).toBeGreaterThan(0);
    for (const r of racers) expect(r.brain.checkpointIndex).toBeGreaterThanOrEqual(1);
  }, 30_000);

  test('leave a gate where the road turns back instead of circling it', () => {
    const { sim, mission, racers } = start('checkpoint-midtown-loop');
    const gate = mission.checkpoints[1];
    const { brain, body } = racers[0];
    body.position.x = gate.x - 6;
    body.position.z = gate.z + 15;
    brain.checkpointIndex = 2;
    let far = 0;
    for (let i = 0; i < 60 * 25; i++) {
      sim.step(DT);
      far = Math.max(far, Math.hypot(body.position.x - gate.x, body.position.z - gate.z));
    }
    expect(far).toBeGreaterThan(100);
  }, 30_000);
});

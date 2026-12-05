import { describe, expect, test } from 'bun:test';
import {
  ghostSamples,
  KEYFRAME_STEPS,
  parseRunRecording,
  pushRunInputs,
  runInputSteps,
  RunRecordingDTO,
  runStepCount,
} from '@metro/shared';
import type { Level } from '@metro/content';
import { bakeLevel } from '../src/game/cityBake';
import { GAME_CONTENT } from '../src/game/content/catalog';
import { missionsFromLevel } from '../src/game/missions';
import { replayRun, ReplayLevel } from '../src/sim/ghostReplay';
import { RunRecorder } from '../src/sim/runRecorder';
import { Simulation } from '../src/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

/** Midtown plus a short sprint: one checkpoint 60 m up the road from the downtown start. */
function sprintLevel(): Level {
  const level = structuredClone(MIDTOWN_LEVEL) as Level;
  const start = level.entities.find((e) => e.kind === 'marker' && e.id === 'start-downtown');
  if (!start || start.kind !== 'marker') throw new Error('no start marker');
  const fx = -Math.sin(start.yawRad);
  const fz = -Math.cos(start.yawRad);
  level.entities.push({ ...start, id: 'cp-test-sprint', at: [start.at[0] + fx * 60, start.at[1], start.at[2] + fz * 60], radius: 10 });
  level.missions.push({
    id: 'test-sprint',
    title: 'Test sprint',
    kind: 'checkpoint',
    start: 'start-downtown',
    checkpoints: ['cp-test-sprint'],
    timeLimitSec: 30,
  } as Level['missions'][number]);
  return level;
}

const LEVEL = sprintLevel();
const REPLAY_LEVEL: ReplayLevel = { bake: bakeLevel(LEVEL, GAME_CONTENT), missions: missionsFromLevel(LEVEL) };

let lastRecorder: RunRecorder | null = null;

/** A time trial of the sprint: a short wait on the line, then flat out with a little weave. */
function recordSprint(): RunRecordingDTO {
  const sim = new Simulation({ level: LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.agentCollisions = false;
  sim.elapsedTime = 12.5;
  sim.startMission('test-sprint');
  sim.resetArenaProps();
  const rec = new RunRecorder(sim, {
    levelId: 'midtown',
    missionId: 'test-sprint',
    difficulty: 'amateur',
    vehicleId: 'kestrel_gt',
    grip: 1,
  });
  for (let step = 0; step < 60 * 30 && rec.state === 'recording'; step++) {
    sim.setPlayerInput({ throttle: step < 20 ? 0 : 1, brake: 0, steer: Math.sin(step / 30) * 0.05, handbrake: false });
    sim.step(1 / 60);
    rec.afterStep();
  }
  expect(rec.state).toBe('finished');
  lastRecorder = rec;
  return rec.result!;
}

describe('time trial recordings', () => {
  test('inputs run-length encode and decode step for step', () => {
    const out: number[] = [];
    const steps = [
      { throttle: 1, brake: 0, steer: 0.25, handbrake: false, manual: false, gear: 1 },
      { throttle: 1, brake: 0, steer: 0.25, handbrake: false, manual: false, gear: 1 },
      { throttle: 0, brake: 0.5, steer: -1, handbrake: true, manual: true, gear: -1 },
    ];
    for (const s of steps) pushRunInputs(out, s);
    expect(out.length).toBe(10);
    expect(runStepCount(out)).toBe(3);
    expect([...runInputSteps(out)]).toEqual(steps);
  });

  test('a recorded run checks out with the same time, and its ghost follows the drive', () => {
    const rec = recordSprint();
    expect(rec.keyframes.length).toBe(Math.floor(runStepCount(rec.inputs) / KEYFRAME_STEPS));
    expect(rec.keyframes.length).toBeGreaterThan(1);
    const parsed = parseRunRecording(JSON.parse(JSON.stringify(rec)));
    expect(parsed).not.toBeNull();
    const result = replayRun(parsed!, REPLAY_LEVEL);
    if (!result.ok) throw new Error(result.reason);
    expect(result.timeMs).toBe(rec.timeMs);
    expect(result.worstError).toBeLessThan(1e-6);
    expect(result.track).toEqual(lastRecorder!.ghost.track);
    const samples = ghostSamples(result.track);
    expect(samples.length).toBeGreaterThan(10);
    expect(samples[0].t).toBeCloseTo(1 / 60, 6);
    const last = samples[samples.length - 1];
    const k = rec.keyframes[rec.keyframes.length - 1];
    expect(Math.hypot(last.position[0] - k.position[0], last.position[2] - k.position[2])).toBeLessThan(30);
  });

  test('more throttle than was recorded, a moved keyframe or a cut-short run is refused', () => {
    const rec = recordSprint();
    // Flat out from the first step: the car is ahead of every keyframe.
    const eager = structuredClone(rec);
    eager.inputs = [];
    for (const s of runInputSteps(rec.inputs)) pushRunInputs(eager.inputs, { ...s, throttle: 1 });
    expect(replayRun(eager, REPLAY_LEVEL).ok).toBe(false);
    // A keyframe moved 3 m on: a teleport, not driving.
    const moved = structuredClone(rec);
    moved.keyframes[0].position[0] += 3;
    const r = replayRun(moved, REPLAY_LEVEL);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('second 1');
    // The finish never reached.
    const short = structuredClone(rec);
    short.inputs = [];
    let n = 0;
    for (const s of runInputSteps(rec.inputs)) if (n++ < KEYFRAME_STEPS * 2) pushRunInputs(short.inputs, s);
    short.keyframes = short.keyframes.slice(0, 2);
    expect(replayRun(short, REPLAY_LEVEL)).toEqual({ ok: false, reason: 'The run does not reach the finish' });
  });

  test('a run that is not a race, or with a car the game does not have, is refused', () => {
    const rec = recordSprint();
    expect(replayRun({ ...rec, missionId: 'no-such-mission' }, REPLAY_LEVEL).ok).toBe(false);
    expect(replayRun({ ...rec, vehicleId: 'hovercraft' }, REPLAY_LEVEL).ok).toBe(false);
    expect(parseRunRecording({ ...rec, grip: 1.5 })).toBeNull();
    expect(parseRunRecording({ ...rec, keyframes: [] })).toBeNull();
  });
});

describe('time trial leaderboard routes', () => {
  async function startServer() {
    const { MemoryAdapter, StorageController } = await import('@metro/storage');
    const express = (await import('express')).default;
    const { createTimeTrialRouter } = await import('../apps/server/src/leaderboard/timeTrialRoutes');
    const storage = new StorageController().registerAdapter(new MemoryAdapter());
    await storage.connect('memory', []);
    const app = express();
    let clock = 1000;
    app.use('/api', createTimeTrialRouter(storage, { levels: (id) => (id === 'midtown' ? REPLAY_LEVEL : null), now: () => clock++ }));
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api`;
    return { url, server };
  }
  const submit = (url: string, name: string, run: unknown) =>
    fetch(`${url}/time-trials`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, run }) });

  test('a checked run goes on the board with its ghost; a slower one by the same name does not replace it', async () => {
    const { url, server } = await startServer();
    try {
      const rec = recordSprint();
      const first = await (await submit(url, 'Georgi', rec)).json();
      expect(first.ok).toBe(true);
      expect(first.rank).toBe(1);
      expect(first.personalBest).toBe(true);
      expect(first.timeMs).toBe(rec.timeMs);

      // Same name again: the same time is no new best and leaves the row alone.
      const again = await (await submit(url, 'Georgi', rec)).json();
      expect(again).toMatchObject({ ok: true, personalBest: false, rank: 1 });

      const second = await (await submit(url, 'Rival', rec)).json();
      expect(second).toMatchObject({ ok: true, personalBest: true, rank: 2 });

      const board = await (await fetch(`${url}/leaderboard/midtown/test-sprint`)).json();
      expect(board.entries.map((e: { name: string }) => e.name)).toEqual(['Georgi', 'Rival']);
      const ghost = await (await fetch(`${url}/ghosts/${board.entries[0].ghostId}`)).json();
      expect(ghost.ghost.timeMs).toBe(rec.timeMs);
      expect(ghostSamples(ghost.ghost.track).length).toBeGreaterThan(10);

      const tampered = structuredClone(rec);
      tampered.keyframes[1].position[2] += 5;
      const refused = await submit(url, 'Cheater', tampered);
      expect(refused.status).toBe(422);
      expect((await refused.json()).ok).toBe(false);
      expect((await submit(url, '', rec)).status).toBe(400);
      expect((await fetch(`${url}/ghosts/nope`)).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe('time trial session', () => {
  async function session(backend: boolean) {
    const { MemoryAdapter, StorageController } = await import('@metro/storage');
    const { TimeTrialSession } = await import('../src/game/timeTrial');
    const storage = new StorageController().registerAdapter(new MemoryAdapter());
    await storage.connect('memory', []);
    const sim = new Simulation({ level: LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const shown: Array<string | null> = [];
    const posted: unknown[] = [];
    const trial = new TimeTrialSession({
      sim,
      storage,
      levelId: () => 'midtown',
      callsign: () => 'Tester',
      backend,
      showGhost: (g) => shown.push(g ? g.name : null),
      snapCamera: () => undefined,
      fetch: (async (_url: string, init?: RequestInit) => {
        posted.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ ok: true, timeMs: 4000, rank: 3, personalBest: true, entry: {} }));
      }),
    });
    const drive = async () => {
      for (let step = 0; step < 60 * 30 && trial.state?.result == null; step++) {
        sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
        sim.step(1 / 60);
        trial.afterStep();
      }
      for (let i = 0; i < 20 && !['saved', 'local', 'refused'].includes(trial.state?.result?.phase ?? ''); i++) {
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    return { sim, trial, storage, shown, posted, drive };
  }

  test('only race missions can be time-trialled; solo means no traffic bumps, police or rivals', async () => {
    const { sim, trial } = await session(false);
    expect(trial.start('cruise-free-roam')).toBe(false);
    expect(trial.start('test-sprint')).toBe(true);
    expect(sim.agentCollisions).toBe(false);
    expect(sim.police.enabled).toBe(false);
    expect(sim.rivals.enabled).toBe(false);
    trial.stop();
    expect(sim.agentCollisions).toBe(true);
    expect(sim.police.enabled).toBe(true);
    expect(sim.rivals.enabled).toBe(true);
  });

  test('offline, a finished run becomes the personal best and the next trial races it as a ghost', async () => {
    const { trial, shown, posted, drive } = await session(false);
    trial.start('test-sprint');
    await drive();
    expect(trial.state?.result).toMatchObject({ phase: 'local', personalBest: true });
    expect(posted.length).toBe(0);
    const best = trial.state!.personalBestMs!;
    expect(await trial.personalBestMs('test-sprint')).toBe(best);
    trial.start('test-sprint');
    for (let i = 0; i < 10 && shown[shown.length - 1] !== 'Tester'; i++) await new Promise((r) => setTimeout(r, 5));
    expect(shown[shown.length - 1]).toBe('Tester');
    expect(trial.state?.ghost).toEqual({ name: 'Tester', timeMs: best });
  });

  test('with a server, the finished run is posted for checking', async () => {
    const { trial, posted, drive } = await session(true);
    trial.start('test-sprint');
    await drive();
    expect(posted.length).toBe(1);
    expect(posted[0]).toMatchObject({ name: 'Tester', run: { missionId: 'test-sprint', levelId: 'midtown' } });
    expect(trial.state?.result).toEqual({ phase: 'saved', timeMs: 4000, rank: 3, personalBest: true });
  });

  test('a reset during the run voids it', async () => {
    const { sim, trial } = await session(false);
    trial.start('test-sprint');
    for (let i = 0; i < 30; i++) {
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
      sim.step(1 / 60);
      trial.afterStep();
    }
    sim.resetVehicle();
    sim.step(1 / 60);
    trial.afterStep();
    expect(trial.state?.result).toEqual({ phase: 'aborted', reason: 'The car was reset' });
  });
});

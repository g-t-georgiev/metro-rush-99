import { describe, expect, test } from 'bun:test';
import { type MissionDefinition, MissionManager } from '@metro/sim/game/missions';
import { BEST_RUNS_STORAGE_KEY, BestRunStore } from '../src/game/services/BestRunStore';
import type { KeyValueStore } from '../src/game/services/ProgressionService';

const memory = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};
const run = (id: string, timeSec: number, splits: number[]) => ({ id, timeSec, splits });

describe('best runs', () => {
  test('are kept per event and per layout of the city', () => {
    const store = memory();
    let track = 'midtown';
    const runs = new BestRunStore(() => track, store);
    runs.keep(run('sprint', 61.23456, [30, 61.23456]));
    runs.keep(run('loop', 90, [90]));
    expect(new BestRunStore(() => 'midtown', store).recall('sprint')).toEqual(run('sprint', 61.235, [30, 61.235]));
    track = 'midtown.r2';
    expect(runs.recall('sprint')).toBeNull();
  });

  test('a broken or missing record is no record', () => {
    const store = memory();
    const runs = new BestRunStore(() => 'midtown', store);
    for (const saved of ['{', '[]', 'null', '{"midtown/sprint":{"timeSec":"5","splits":[5]}}', '{"midtown/sprint":{"timeSec":5}}']) {
      store.data.set(BEST_RUNS_STORAGE_KEY, saved);
      expect(runs.recall('sprint')).toBeNull();
    }
    expect(new BestRunStore(() => 'midtown', null).recall('sprint')).toBeNull();
  });
});

describe('the time to beat', () => {
  const mission = { id: 'sprint', title: 'Sprint', kind: 'checkpoint', timeLimitSec: 0, spawn: { x: 0, y: 0, z: 0, yawRad: 0 }, checkpoints: [50, 100].map((d) => ({ x: 0, y: 0, z: -d, radius: 5, label: `At ${d}` })) } as unknown as MissionDefinition;
  const FORWARD = { x: 0, y: 0, z: -1 };

  /** Drives the mission at `ms`; what the HUD says at the start and at the line. */
  const drive = (missions: MissionManager, ms: number) => {
    missions.startMissionById('sprint', 0);
    const at = { x: 0, y: 0, z: 0 };
    const before = missions.getHudState(at, FORWARD).timeToBeatSec;
    while (missions.state !== 'completed' && at.z > -200) {
      at.z -= ms / 60;
      missions.step(at, FORWARD, 0, 1 / 60);
    }
    expect(missions.state).toBe('completed');
    return { before, after: missions.getHudState(at, FORWARD) };
  };

  test('is the best run so far, also in the next session, and the finish still compares with the old one', () => {
    const store = memory();
    const session = () => {
      const missions = new MissionManager([mission]);
      missions.saveBestRuns(new BestRunStore(() => 'midtown', store));
      return missions;
    };
    const first = session();
    expect(drive(first, 10).before).toBeNull();
    const next = session();
    const faster = drive(next, 20);
    expect(faster.before).toBeCloseTo(9.5, 1);
    expect(faster.after.timeToBeatSec).toBeCloseTo(9.5, 1);
    expect(faster.after.split!.deltaSec!).toBeLessThan(-4);
    const slower = drive(session(), 10);
    expect(slower.before).toBeCloseTo(4.75, 1);
    expect(drive(session(), 10).before).toBeCloseTo(4.75, 1);
  });

  test('a run past other gates than today\'s does not count', () => {
    const missions = new MissionManager([mission]);
    missions.saveBestRuns({ recall: (id) => run(id, 5, [5]), keep: () => undefined });
    expect(drive(missions, 10).before).toBeNull();
  });
});

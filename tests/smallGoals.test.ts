import { describe, expect, test } from 'bun:test';
import { ContentFormat, parseContent, renameMissionMarkers, type SmallGoalType } from '@metro/content';
import { getLevel } from '@metro/sim/game/content/levels';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { emptyWorldState, MissionManager, missionsFromLevel, type MissionWorldState } from '@metro/sim/game/missions';
import { Simulation } from '@metro/sim/sim/Simulation';
import { type KeyValueStore, ProgressionService } from '../src/game/services/ProgressionService';
import { smallGoalWords } from '../src/ui/smallGoalWords';

const DT = 1 / 60;
const FWD = { x: 0, y: 0, z: -1 };
const midtown = getLevel('midtown')!;
type Goals = NonNullable<(typeof midtown.missions)[number]['smallGoals']>;

/** A race of the city with these small goals. */
const levelWith = (id: string, smallGoals: Goals) => ({ ...midtown, missions: midtown.missions.map((m) => (m.id === id ? { ...m, smallGoals } : m)) });
const start = (id: string, smallGoals: Goals) => {
  const m = new MissionManager(missionsFromLevel(levelWith(id, smallGoals)));
  const news: string[] = [];
  m.onSmallGoal = ({ goal, state }) => news.push(`${goal.type} ${state}`);
  m.startMissionById(id, 0);
  return { m, news };
};
const NOWHERE = { x: 0, z: 0 };
const step = (m: MissionManager, world: Partial<MissionWorldState> = {}, pos = NOWHERE, smashed = 0) => m.step({ x: pos.x, y: 0, z: pos.z }, FWD, smashed, DT, true, false, { ...emptyWorldState(), ...world });
const finish = (m: MissionManager) => {
  for (const cp of m.getCurrentMission().checkpoints) step(m, {}, cp);
};
const states = (m: MissionManager) => m.smallGoals().map(({ state }) => state);
const BLITZ = 'blitz-westlake-run';

describe('small goals in an event', () => {
  test('one that is reached stays reached, and is told once', () => {
    const { m, news } = start(BLITZ, [{ type: 'speed', kmh: 180 }, { type: 'stunts', points: 100 }, { type: 'smash', count: 3 }]);
    step(m, { speedMs: 49.9, stuntPoints: 60 }, NOWHERE, 2);
    expect(states(m)).toEqual(['open', 'open', 'open']);
    step(m, { speedMs: 50.1, stuntPoints: 60 }, NOWHERE, 3);
    step(m, {}, NOWHERE, 3);
    expect(states(m)).toEqual(['done', 'done', 'done']);
    expect(news).toEqual(['speed done', 'stunts done', 'smash done']);
  });

  test('one that has to last is only reached at the finish', () => {
    const { m, news } = start(BLITZ, [{ type: 'clean', maxDamage: 20 }, { type: 'no-nitro' }]);
    step(m, { damageTaken: 20 });
    expect(states(m)).toEqual(['open', 'open']);
    finish(m);
    expect(m.state).toBe('completed');
    expect(states(m)).toEqual(['done', 'done']);
    expect(news).toEqual([]);
  });

  test('and is lost for good on the way, though the event goes on', () => {
    const { m, news } = start(BLITZ, [{ type: 'clean', maxDamage: 20 }, { type: 'no-nitro' }]);
    step(m, { damageTaken: 21, nitro: true });
    step(m, { damageTaken: 5, nitro: true });
    expect(news).toEqual(['clean lost', 'no-nitro lost']);
    finish(m);
    expect(m.state).toBe('completed');
    expect(states(m)).toEqual(['lost', 'lost']);
  });

  test('nitro in the very first step counts too', () => {
    const { m, news } = start(BLITZ, [{ type: 'no-nitro' }]);
    step(m, { nitro: true });
    expect(news).toEqual(['no-nitro lost']);
  });

  test('being first at a checkpoint is judged the first time round', () => {
    for (const [place, state] of [[1, 'done'], [2, 'lost']] as const) {
      const { m } = start('circuit-downtown-gp', [{ type: 'lead', at: 'cp-circuit-north' }]);
      const { checkpoints } = m.getCurrentMission();
      m.setRaceStandings(1, 4);
      step(m, {}, { x: checkpoints[0].x + 60, z: checkpoints[0].z });
      expect(states(m)).toEqual(['open']);
      m.setRaceStandings(place, 4);
      step(m, {}, checkpoints[0]);
      m.setRaceStandings(3 - place, 4);
      step(m, {}, checkpoints[1]);
      expect(states(m)).toEqual([state]);
    }
  });

  test('a rewind takes back what was reached or lost after it, and it can be told again', () => {
    const { m, news } = start(BLITZ, [{ type: 'speed', kmh: 100 }, { type: 'no-nitro' }]);
    step(m);
    const then = m.snapshot();
    step(m, { speedMs: 40, nitro: true });
    expect(states(m)).toEqual(['done', 'lost']);
    m.restore(then);
    expect(states(m)).toEqual(['open', 'open']);
    step(m, { speedMs: 40 });
    expect(news).toEqual(['speed done', 'no-nitro lost', 'speed done']);
  });

  test('a retry begins afresh; what is smashed after the finish counts for nothing', () => {
    const { m } = start(BLITZ, [{ type: 'smash', count: 3 }, { type: 'no-nitro' }]);
    step(m, { nitro: true }, NOWHERE, 1);
    m.retry(1);
    expect(states(m)).toEqual(['open', 'open']);
    for (const cp of m.getCurrentMission().checkpoints) step(m, {}, cp, 1);
    step(m, {}, NOWHERE, 9);
    expect(states(m)).toEqual(['open', 'done']);
  });

  test('none in a race the player set up, against a ghost or against others', () => {
    const { m, news } = start(BLITZ, [{ type: 'no-nitro' }]);
    m.smallGoalsCount = false;
    step(m, { nitro: true });
    expect([m.smallGoals(), news]).toEqual([[], []]);
    m.smallGoalsCount = true;
    m.startMissionById('checkpoint-midtown-loop', 0);
    expect(m.smallGoals().length).toBe(2);
    m.startMissionById('checkpoint-midtown-loop', 0, { opponents: 1 });
    expect(m.smallGoals()).toEqual([]);
  });
});

test('in the game the car itself is what counts, and a rewind puts it back', () => {
  const sim = new Simulation({ level: levelWith(BLITZ, [{ type: 'speed', kmh: 60 }, { type: 'no-nitro' }]), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.traffic.density = 0;
  sim.startMission(BLITZ);
  const drive = (sec: number, nitro: boolean) => {
    for (let t = 0; t < sec; t += DT) {
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false, nitro });
      sim.step(DT);
    }
  };
  drive(1, false);
  expect(states(sim.missions)).toEqual(['open', 'open']);
  drive(3, true);
  expect(states(sim.missions)).toEqual(['done', 'lost']);
  sim.beginRewind();
  for (let i = 0; i < 1000 && states(sim.missions)[1] === 'lost'; i++) if (!sim.stepRewind(DT)) break;
  expect(states(sim.missions)[1]).toBe('open');
}, 30_000);

describe('as written in a level', () => {
  const faults = (id: string, goals: unknown[]) => {
    const r = parseContent(levelWith(id, goals as Goals), 'x.json', ContentFormat.Level);
    return r.ok ? '' : r.errors.join();
  };

  test('what does not fit the event is refused', () => {
    expect(faults(BLITZ, [{ type: 'no-nitro' }, { type: 'clean', maxDamage: 20 }])).toBe('');
    expect(faults(BLITZ, [{ type: 'speed', kmh: 100 }, { type: 'speed', kmh: 200 }])).toContain('is there twice');
    expect(faults(BLITZ, [{ type: 'lead', at: 'cp-blitz-westlake-run-1' }])).toContain('needs rivals');
    expect(faults('circuit-downtown-gp', [{ type: 'lead', at: 'cp-circuit-finish' }])).toContain('is winning');
    expect(faults('circuit-downtown-gp', [{ type: 'lead', at: 'cp-race-park' }])).toContain('is no checkpoint here');
    expect(faults('stunt-park-square', [{ type: 'stunts', points: 100 }])).toContain('is what the mission is won by');
    expect(faults('cruise-free-roam', [{ type: 'no-nitro' }])).toContain('free roam');
    expect(faults('steps-hot-cargo', [{ type: 'no-nitro' }])).toContain('several steps');
  });

  test('a renamed checkpoint is renamed there too', () => {
    const m = midtown.missions.find((x) => x.id === 'circuit-downtown-gp')!;
    expect(renameMissionMarkers(m, (id) => `${id}-2`).smallGoals![0]).toEqual({ type: 'lead', at: 'cp-circuit-north-2' });
  });

  test('every one in the cities can be read, and no speed is beyond 180 km/h', () => {
    for (const city of ['midtown', 'chicago']) {
      const with2 = missionsFromLevel(getLevel(city)!).filter((m) => m.smallGoals);
      expect(with2.length).toBeGreaterThan(6);
      for (const goal of with2.flatMap((m) => m.smallGoals!)) {
        expect(smallGoalWords(goal)).not.toContain('undefined');
        if (goal.type === 'speed') expect(goal.kmh).toBeLessThanOrEqual(180);
      }
    }
  });
});

test('the ones reached are kept with the save, beside wins and steps', () => {
  const data = new Map<string, string>();
  const store: KeyValueStore = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  const p = new ProgressionService(store);
  p.recordWin(BLITZ, 'blitz');
  const kept: SmallGoalType[] = ['clean'];
  expect(p.recordSmallGoals(BLITZ, kept)).toBe(1);
  expect(p.recordSmallGoals(BLITZ, [...kept, 'speed'])).toBe(1);
  p.recordStep('steps-hot-cargo', 'drops');
  const again = new ProgressionService(store);
  expect([again.isSmallGoalDone(BLITZ, 'clean'), again.isSmallGoalDone(BLITZ, 'speed'), again.isSmallGoalDone(BLITZ, 'smash')]).toEqual([true, true, false]);
  expect([again.missionWins, again.isStepDone('steps-hot-cargo', 'drops')]).toEqual([1, true]);
});

describe('missions of several steps', () => {
  // One test each: building a city takes a second or two.
  test.each([
    ['midtown', 'steps-show-reel'],
    ['chicago', 'chicago-steps-paper-trail'],
    ['chicago', 'chicago-steps-making-noise'],
  ])('%s, %s: each step begins from a street of its own, and what it needs is there', (city, id) => {
    const level = getLevel(city)!;
    const { stages } = missionsFromLevel(level).find((m) => m.id === id)!;
    expect(stages).toHaveLength(3);
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    for (const { stage, spawn } of stages!) {
      sim.missions.resumeAt = () => stage!.id;
      sim.startMission(id);
      const { position } = sim.vehicle;
      expect({ id, step: sim.missions.getCurrentMission().stage!.id, surface: sim.city.getSurfaceAt(position.x, position.z, position.y) }).toEqual({ id, step: stage!.id, surface: 'asphalt' });
      for (let t = 0; t < 1; t += DT) {
        sim.setPlayerInput({ throttle: 0.3, brake: 0, steer: 0, handbrake: false });
        sim.step(DT);
      }
      expect(sim.missions.state).toBe('active');
      // Nothing stands in the way.
      expect(Math.hypot(position.x - spawn.x, position.z - spawn.z)).toBeGreaterThan(0.5);
      expect(sim.vehicle.health).toBe(100);
    }
  }, 30_000);
});

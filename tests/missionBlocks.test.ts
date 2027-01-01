import { describe, expect, test } from 'bun:test';
import { ContentFormat, type Goal, type Limit, missionSteps, MissionStep, parseContent, stepClashes } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';

const LOSE: Goal = { type: 'lose-police', cops: 3, clearSec: 10 };
const GATES: Goal = { type: 'gates', checkpoints: ['a'], order: 'fixed', laps: 1, loop: false };
const SMASH: Goal = { type: 'smash', count: 15, near: [] };
const STUNTS: Goal = { type: 'stunts', points: 2000 };
const FOLLOW: Goal = { type: 'follow', prefab: 'car', start: 's', stops: ['a'], speedMs: 14, maxDistanceM: 90, minDistanceM: 14 };

const step = (goals: Goal[], limits: Limit[] = []): MissionStep => ({
  id: 'main',
  start: 's',
  goals,
  need: 'all',
  limits,
  scene: { rivals: false, streets: 'open', police: 'normal', policeShift: 0, freshProps: false },
  car: {},
});
const inScene = (s: MissionStep, scene: Partial<MissionStep['scene']>): MissionStep => ({ ...s, scene: { ...s.scene, ...scene } });

const levels = GAME_CONTENT.all(ContentFormat.Level);
const missions = levels.flatMap((l) => l.missions.map((m) => ({ level: l.id, m })));
/** A mission of Midtown by its kind, with some of its fields changed. */
const midtown = (kind: string, change: object = {}) => {
  const raw = structuredClone(getLevel('midtown'));
  const at = raw.missions.findIndex((m) => m.kind === kind);
  Object.assign(raw.missions[at], change);
  return { at, checked: parseContent(raw, 'level.json', ContentFormat.Level) };
};

describe('missions as blocks', () => {
  test('every mission of every city is made of valid steps, one unless it lists several, of blocks that go together', () => {
    expect(missions.length).toBeGreaterThan(25);
    for (const { m } of missions) {
      const steps = missionSteps(m);
      if (m.kind === 'cruise') {
        expect(steps).toBeNull();
        continue;
      }
      expect(steps).toHaveLength(m.kind === 'steps' ? m.steps!.length : 1);
      for (const step of steps!) {
        expect(MissionStep.parse(step)).toEqual(step);
        expect({ id: m.id, clashes: stepClashes(step) }).toEqual({ id: m.id, clashes: [] });
      }
    }
  });

  test('each kind keeps its goal, its limits and its scene', () => {
    const of = (kind: string) => {
      const [s] = missionSteps(getLevel('midtown').missions.find((m) => m.kind === kind)!)!;
      return { goal: s.goals[0].type, limits: s.limits.map((l) => (l.type === 'wreck' ? `wreck:${l.result}` : l.type)), closed: s.scene.streets === 'closed', rivals: s.scene.rivals };
    };
    expect(of('blitz')).toEqual({ goal: 'gates', limits: ['time', 'wreck:wrecked'], closed: false, rivals: false });
    expect(of('checkpoint')).toEqual({ goal: 'gates', limits: ['time', 'wreck:wrecked'], closed: false, rivals: true });
    expect(of('circuit')).toEqual({ goal: 'gates', limits: ['time'], closed: true, rivals: true });
    expect(of('rampage')).toEqual({ goal: 'smash', limits: ['time'], closed: false, rivals: false });
    expect(of('stunt')).toEqual({ goal: 'stunts', limits: ['time'], closed: false, rivals: false });
    expect(of('delivery')).toEqual({ goal: 'gates', limits: ['time', 'wreck:cargo', 'cargo'], closed: false, rivals: false });
    expect(of('escape')).toEqual({ goal: 'lose-police', limits: ['time', 'wreck:busted', 'arrest'], closed: false, rivals: false });
    expect(of('tail')).toEqual({ goal: 'follow', limits: ['time', 'wreck:lost', 'target-alarmed', 'target-lost'], closed: false, rivals: false });
  });

  test('the numbers of a mission end up in its blocks', () => {
    const { missions: all } = getLevel('midtown');
    const steps = (id: string) => missionSteps(all.find((m) => m.id === id)!)![0];
    expect(steps('class-sport-circuit')).toMatchObject({ goals: [{ laps: 3, loop: true }], limits: [{ type: 'time', sec: 390 }], car: { class: 'sport' } });
    expect(steps('escape-market-heat').goals[0]).toEqual({ type: 'lose-police', cops: 3, clearSec: 10 });
    expect(steps('delivery-fragile-freight').limits).toContainEqual({ type: 'cargo', fragility: 2 });
    expect(steps('stunt-park-square').goals[0]).toEqual({ type: 'stunts', points: 2000 });
  });

  test('a mission without a time limit has none among its limits', () => {
    const blitz = getLevel('midtown').missions.find((m) => m.kind === 'blitz')!;
    const limits = (timeLimitSec: typeof blitz.timeLimitSec) => missionSteps({ ...blitz, timeLimitSec })![0].limits.map((l) => l.type);
    expect(limits(0)).toEqual(['wreck']);
    expect(limits({ easy: 0 })).toEqual(['wreck']);
    expect(limits({ easy: 60, hard: 45 })).toEqual(['time', 'wreck']);
  });
});

describe('blocks that clash', () => {
  test('two that control the same thing are named, with what they fight over', () => {
    expect(stepClashes(step([GATES, FOLLOW]))).toEqual(['"gates" and "follow" cannot go together: both say where to drive']);
    expect(stepClashes(step([LOSE, LOSE]))).toEqual(['"lose-police" is there twice']);
    expect(stepClashes(step([GATES], [{ type: 'time', sec: 60 }, { type: 'time', sec: 90 }]))).toEqual(['"time" is there twice']);
  });

  test('separate counters, and damage beside the police, go together', () => {
    expect(stepClashes(step([SMASH, STUNTS]))).toEqual([]);
    expect(stepClashes(step([GATES, LOSE], [{ type: 'cargo' }, { type: 'arrest', result: 'failed' }, { type: 'time', sec: 200 }]))).toEqual([]);
  });

  test('a limit on the car ahead needs a car to follow', () => {
    expect(stepClashes(step([GATES], [{ type: 'target-lost' }]))).toEqual(['limit "target-lost" needs the goal "follow"']);
    expect(stepClashes(step([FOLLOW], [{ type: 'target-lost' }, { type: 'target-alarmed' }]))).toEqual([]);
  });

  test('a restart nearby must not help the player along', () => {
    const nearby: Limit = { type: 'arrest', result: 'restart-nearby' };
    expect(stepClashes(step([GATES], [nearby]))).toEqual(['"gates" and an arrest that restarts nearby cannot go together: it could move the player along the course']);
    expect(stepClashes(step([LOSE], [nearby]))).toHaveLength(1);
    expect(stepClashes(step([SMASH, STUNTS], [nearby]))).toEqual([]);
  });

  test('a mission can say what an arrest leads to; a race that restarts nearby is refused', () => {
    const arrest = (kind: string, rule?: 'off' | 'failed' | 'restart-nearby') =>
      missionSteps({ ...getLevel('midtown').missions.find((m) => m.kind === kind)!, arrest: rule })![0].limits.filter((l) => l.type === 'arrest');
    expect(arrest('escape')).toEqual([{ type: 'arrest', result: 'failed' }]);
    expect(arrest('escape', 'off')).toEqual([]);
    expect(arrest('blitz')).toEqual([]);
    expect(arrest('delivery', 'failed')).toEqual([{ type: 'arrest', result: 'failed' }]);
    expect(midtown('blitz', { arrest: 'failed' }).checked.ok).toBe(true);
    expect(midtown('blitz', { arrest: 'restart-nearby' }).checked.ok).toBe(false);
  });

  test('police who mind nothing: not in an escape, and they arrest nobody', () => {
    expect(stepClashes(inScene(step([LOSE]), { police: 'off' }))).toEqual(['"lose-police" and "police off" cannot go together: both give the police their orders']);
    expect(stepClashes(inScene(step([SMASH], [{ type: 'arrest', result: 'failed' }]), { police: 'off' }))).toEqual(['limit "arrest" needs police']);
    expect(stepClashes(inScene(step([SMASH]), { police: 'off' }))).toEqual([]);
  });

  test('there are no police on a fenced circuit', () => {
    expect(stepClashes(inScene(step([GATES]), { streets: 'closed' }))).toEqual(['closed streets and police cannot go together: they cannot reach a fenced track']);
    for (const { m } of missions) {
      const scene = missionSteps(m)?.[0].scene;
      if (scene) expect([m.id, scene.police]).toEqual([m.id, m.kind === 'circuit' || m.slalom ? 'off' : m.kind === 'hide' ? 'hunt' : 'normal']);
    }
    expect(midtown('circuit', { police: 'normal' }).checked.ok).toBe(false);
    expect(midtown('blitz', { police: 'off' }).checked.ok).toBe(true);
  });

  test('there must be time to lie low, on every difficulty', () => {
    expect(stepClashes(step([LOSE], [{ type: 'time', sec: { easy: 60, hard: 9 } }]))).toEqual(['the time limit of 9 s ends before the 10 s to lie low are over']);
    expect(stepClashes(step([LOSE], [{ type: 'time', sec: { easy: 60, hard: 0 } }]))).toEqual([]);
  });

  test('the content check refuses a level with such a mission, and names it', () => {
    const { at, checked } = midtown('escape', { timeLimitSec: 8 });
    expect(checked).toEqual({ ok: false, errors: [`level.json: missions[${at}]: the time limit of 8 s ends before the 10 s to lie low are over`] });
    expect(midtown('escape').checked.ok).toBe(true);
  });
});

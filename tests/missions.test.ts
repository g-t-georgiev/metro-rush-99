import { describe, expect, test } from 'bun:test';
import { Level } from '@metro/content';
import { CITY_MISSIONS, MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { MIDTOWN_LEVEL } from './midtown';

const FWD = { x: 0, y: 0, z: -1 };
const DT = 1 / 60;

function steps(m: MissionManager, n: number, pos = { x: 0, y: 0, z: 0 }, started = false, smashed = 0): void {
  for (let i = 0; i < n; i++) m.step(pos, FWD, smashed, DT, started);
}

/** A director on the start line of the city's first event (it opens in free roam). */
function onFirst(): MissionManager {
  const m = new MissionManager();
  m.cycleMission(0);
  return m;
}

describe('MissionManager', () => {
  test('a mission waits on the start line with its clock stopped (bug 2)', () => {
    const m = onFirst();
    steps(m, 60 * 120); // two minutes in a menu
    const hud = m.getHudState({ x: 0, y: 0, z: 0 }, FWD);
    expect(hud.status).toBe('idle');
    expect(hud.elapsedSec).toBe(0);
  });

  test('the clock starts once the player drives', () => {
    const m = onFirst();
    steps(m, 30, undefined, true);
    const hud = m.getHudState({ x: 0, y: 0, z: 0 }, FWD);
    expect(hud.status).toBe('active');
    expect(hud.elapsedSec).toBeCloseTo(0.5, 1);
  });

  test('blitz fails when its time limit runs out', () => {
    const m = onFirst();
    const limit = m.getDifficultyTimeLimit(m.getCurrentMission());
    steps(m, Math.ceil(limit / DT) + 2, undefined, true);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FWD).status).toBe('failed');
  });

  test('clearing every checkpoint completes the mission and reports a win', () => {
    const m = onFirst();
    let completed = false;
    m.onMissionCompleted = (_mission, _t, _s, won) => {
      completed = won;
    };
    for (const cp of m.getCurrentMission().checkpoints) {
      m.step({ x: cp.x, y: 0, z: cp.z }, FWD, 0, DT, true);
    }
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FWD).status).toBe('completed');
    expect(completed).toBe(true);
  });

  test('rampage counts smashes from the baseline and survives a props reset (bug 9)', () => {
    const m = onFirst();
    const rampage = CITY_MISSIONS.find((x) => x.kind === 'rampage')!;
    m.startMissionById(rampage.id, 40);
    steps(m, 1, undefined, true, 45);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FWD).smashProgress).toBe(5);

    // Player resets the arena: propsSmashed goes back to 0 and the mission re-anchors.
    m.rebaseSmashCount(0);
    steps(m, 1, undefined, true, 0);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FWD).smashProgress).toBe(0);
    steps(m, 1, undefined, true, rampage.targetSmashCount);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FWD).status).toBe('completed');
  });
});

describe('MissionManager snapshots', () => {
  test('restore puts progress back exactly', () => {
    const a = onFirst();
    a.cycleMission(0);
    a.difficulty = 'hard';
    const cp = a.getCurrentMission().checkpoints[0];
    a.step({ x: cp.x, y: 0, z: cp.z }, FWD, 3, DT, true);
    steps(a, 90, undefined, true, 3);

    const b = onFirst();
    b.restore(a.snapshot());
    expect(b.snapshot()).toEqual(a.snapshot());
    expect(b.getCurrentMission().id).toBe(a.getCurrentMission().id);
  });
});

describe('wrecks (bug 14)', () => {
  const ORIGIN = { x: 0, y: 0, z: 0 };
  const wreckIn = (id: string): MissionManager => {
    const m = onFirst();
    m.startMissionById(id, 0);
    m.step(ORIGIN, FWD, 0, DT, true); // go active
    m.step(ORIGIN, FWD, 0, DT, true, true); // car disabled
    return m;
  };

  test.each(['blitz-harbor-dash', 'checkpoint-midtown-loop'])('a wreck fails %s at once', (id) => {
    const hud = wreckIn(id).getHudState(ORIGIN, FWD);
    expect(hud.status).toBe('failed');
    expect(hud.failReason).toBe('wrecked');
  });

  test.each(['circuit-downtown-gp', 'rampage-street-sweep', 'cruise-free-roam'])(
    '%s keeps running through a wreck (tow and repair)',
    (id) => {
      const hud = wreckIn(id).getHudState(ORIGIN, FWD);
      expect(hud.status).toBe('active');
      expect(hud.failReason).toBeNull();
    },
  );

  test('a wreck on the start line does not fail the mission', () => {
    const m = onFirst();
    m.step(ORIGIN, FWD, 0, DT, false, true);
    expect(m.getHudState(ORIGIN, FWD).status).toBe('idle');
  });

  test('running out of time reports the time reason, and a restart clears it', () => {
    const m = onFirst();
    const limit = m.getDifficultyTimeLimit(m.getCurrentMission());
    steps(m, Math.ceil(limit / DT) + 2, undefined, true);
    expect(m.getHudState(ORIGIN, FWD).failReason).toBe('time');
    m.restartCurrentMission(0);
    expect(m.getHudState(ORIGIN, FWD).failReason).toBeNull();
  });

  test('the fail reason survives snapshot and restore', () => {
    const a = wreckIn('blitz-harbor-dash');
    const b = onFirst();
    b.restore(a.snapshot());
    expect(b.getHudState(ORIGIN, FWD).failReason).toBe('wrecked');
  });
});

describe('missions from the level file', () => {
  test('marker ids resolve to the spawn pose and checkpoint circles', () => {
    const blitz = missionsFromLevel(MIDTOWN_LEVEL).find((m) => m.id === 'blitz-harbor-dash')!;
    expect(blitz.spawn).toEqual({ x: -30, y: 0.85, z: 60, yawRad: -Math.PI * 0.5 });
    expect(blitz.checkpoints).toEqual([
      { x: 148, z: 60, radius: 13, label: 'Drawbridge Approach' },
      { x: 260, z: 60, radius: 15, label: 'Harbor Pier Finish' },
    ]);
    expect(CITY_MISSIONS.map((m) => m.kind)).toEqual(['blitz', 'checkpoint', 'circuit', 'rampage', 'cruise', 'checkpoint', 'circuit', 'circuit', 'checkpoint', 'delivery', 'escape', 'stunt', 'tail', 'checkpoint', 'blitz', 'delivery', 'hide', 'blitz', 'blitz', 'steps', 'steps']);
  });

  test('per-tier time limits are used as given; a single limit is scaled', () => {
    const level: Level = {
      ...MIDTOWN_LEVEL,
      missions: [
        { ...MIDTOWN_LEVEL.missions[0], id: 'exact', timeLimitSec: { easy: 50, hard: 30 } },
        { ...MIDTOWN_LEVEL.missions[0], id: 'scaled', timeLimitSec: 100 },
      ],
    };
    const m = new MissionManager(missionsFromLevel(level));
    const [exact, scaled] = missionsFromLevel(level);
    m.difficulty = 'easy';
    expect([m.getDifficultyTimeLimit(exact), m.getDifficultyTimeLimit(scaled)]).toEqual([50, 118]);
    m.difficulty = 'hard';
    expect([m.getDifficultyTimeLimit(exact), m.getDifficultyTimeLimit(scaled)]).toEqual([30, 88]);
    // Normal was left out: halfway.
    m.difficulty = 'normal';
    expect([m.getDifficultyTimeLimit(exact), m.getDifficultyTimeLimit(scaled)]).toEqual([40, 103]);
  });

  test('a manager runs whatever missions its level gives it', () => {
    const level: Level = { ...MIDTOWN_LEVEL, missions: [{ ...MIDTOWN_LEVEL.missions[4], id: 'only-one' }] };
    const m = new MissionManager(missionsFromLevel(level));
    expect(m.getCurrentMission().id).toBe('only-one');
    expect(m.cycleMission(0).id).toBe('only-one');
  });

  test('a mission naming a missing marker throws with both ids', () => {
    const level: Level = { ...MIDTOWN_LEVEL, missions: [{ ...MIDTOWN_LEVEL.missions[0], start: 'nowhere' }] };
    expect(() => missionsFromLevel(level)).toThrow('names missing marker "nowhere"');
  });
});

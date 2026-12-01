import { describe, expect, test } from 'bun:test';
import { CITY_MISSIONS, MissionManager } from '../src/game/missions';

const FWD = { x: 0, y: 0, z: -1 };
const DT = 1 / 60;

function steps(m: MissionManager, n: number, pos = { x: 0, y: 0, z: 0 }, started = false, smashed = 0): void {
  for (let i = 0; i < n; i++) m.step(pos, FWD, smashed, DT, started);
}

describe('MissionManager', () => {
  test('a mission waits on the start line with its clock stopped (bug 2)', () => {
    const m = new MissionManager();
    steps(m, 60 * 120); // two minutes in a menu
    const hud = m.getHudState({ x: 0, y: 0, z: 0 }, FWD);
    expect(hud.status).toBe('idle');
    expect(hud.elapsedSec).toBe(0);
  });

  test('the clock starts once the player drives', () => {
    const m = new MissionManager();
    steps(m, 30, undefined, true);
    const hud = m.getHudState({ x: 0, y: 0, z: 0 }, FWD);
    expect(hud.status).toBe('active');
    expect(hud.elapsedSec).toBeCloseTo(0.5, 1);
  });

  test('blitz fails when its time limit runs out', () => {
    const m = new MissionManager();
    const limit = m.getDifficultyTimeLimit(m.getCurrentMission());
    steps(m, Math.ceil(limit / DT) + 2, undefined, true);
    expect(m.getHudState({ x: 0, y: 0, z: 0 }, FWD).status).toBe('failed');
  });

  test('clearing every checkpoint completes the mission and reports a win', () => {
    const m = new MissionManager();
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
    const m = new MissionManager();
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
    const a = new MissionManager();
    a.cycleMission(0);
    a.difficulty = 'professional';
    const cp = a.getCurrentMission().checkpoints[0];
    a.step({ x: cp.x, y: 0, z: cp.z }, FWD, 3, DT, true);
    steps(a, 90, undefined, true, 3);

    const b = new MissionManager();
    b.restore(a.snapshot());
    expect(b.snapshot()).toEqual(a.snapshot());
    expect(b.getCurrentMission().id).toBe(a.getCurrentMission().id);
  });
});

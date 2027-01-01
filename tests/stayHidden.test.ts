import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_TIERS, MAX_HIDE_SEC, missionSteps, stepClashes } from '@metro/content';
import { KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DIFFICULTY_LEVELS, difficultyLevel } from '@metro/sim/game/content/difficulty';
import { getLevel } from '@metro/sim/game/content/levels';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { emptyWorldState, MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const CITIES = ['midtown', 'chicago'] as const;
const jobOf = (city: string) => getLevel(city)!.missions.find((m) => m.kind === 'hide')!;

function manager(): MissionManager {
  const m = new MissionManager(missionsFromLevel(getLevel('midtown')!));
  m.startMissionById(jobOf('midtown').id, 0);
  return m;
}

const NORTH = { x: 0, y: 0, z: -1 };
const hud = (m: MissionManager) => m.getHudState({ x: 0, y: 0, z: 0 }, NORTH).objective!;
function run(m: MissionManager, sec: number, copsChasing = 0, copClose = false): void {
  for (let t = 0; t < sec - DT / 2; t += DT) m.step({ x: 0, y: 0, z: 0 }, NORTH, 0, DT, true, false, { ...emptyWorldState(), copsChasing, copClose });
}

describe('the hiding clock', () => {
  const need = difficultyLevel('normal').hideSec;

  test('stands still while the police are after you, says so, and goes on where it was', () => {
    const m = manager();
    run(m, 20);
    expect(hud(m)).toMatchObject({ label: 'Hidden', value: `20 / ${need}s`, danger: false });
    run(m, 30, 2);
    expect(hud(m)).toMatchObject({ label: 'Clock stopped', value: `20 / ${need}s`, danger: true });
    expect(m.state).toBe('active');
    run(m, need - 21);
    expect(m.state).toBe('active');
    run(m, 1.1);
    expect(m.state).toBe('completed');
  });

  test('an arrest or a wreck fails it', () => {
    const caught = manager();
    run(caught, 4, 1, true);
    expect(caught.snapshot()).toMatchObject({ status: 'failed', failReason: 'busted' });
    const wrecked = manager();
    run(wrecked, 1);
    wrecked.step({ x: 0, y: 0, z: 0 }, NORTH, 0, DT, true, true);
    expect(wrecked.snapshot()).toMatchObject({ status: 'failed', failReason: 'wrecked' });
  });

  test('a rewind puts it back', () => {
    const m = manager();
    run(m, 10);
    const then = m.snapshot();
    run(m, 10);
    m.restore(then);
    expect(hud(m).value).toBe(`10 / ${need}s`);
  });

  test('the harder, the longer to hide and the more eager the search', () => {
    const [easy, normal, hard] = DIFFICULTY_LEVELS.map((l) => l.hideSec);
    expect(easy < normal && normal < hard && hard <= MAX_HIDE_SEC).toBe(true);
    const hunts = DIFFICULTY_TIERS.map((t) => policeTuningFor(t).hunt);
    for (const [a, b] of [[hunts[0], hunts[1]], [hunts[1], hunts[2]]]) {
      expect(b.cars).toBeGreaterThan(a.cars);
      expect(b.tipSec).toBeLessThan(a.tipSec);
      expect(b.tipOffM).toBeLessThan(a.tipOffM);
      expect(b.sightM).toBeGreaterThan(a.sightM);
    }
  });
});

describe('the job in each city', () => {
  test.each(CITIES)('%s has one, with police who hunt and time enough', (city) => {
    expect(getLevel(city)!.missions.filter((m) => m.kind === 'hide')).toHaveLength(1);
    const [step] = missionSteps(jobOf(city))!;
    expect(step.scene.police).toBe('hunt');
    expect(stepClashes(step)).toEqual([]);
    expect(stepClashes({ ...step, scene: { ...step.scene, police: 'normal' } })).toEqual(['goal "stay-hidden" needs police who hunt']);
    expect(stepClashes({ ...step, limits: [{ type: 'time', sec: MAX_HIDE_SEC }] })[0]).toContain('too short to hide in');
  });
});

describe('police who hunt', () => {
  const start = (id: string, vehicleId = 'kestrel_gt') => {
    const level = getLevel('midtown')!;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId });
    sim.roamers.enabled = sim.traffic.enabled = false;
    sim.startMission(id);
    return sim;
  };
  /** Sets off, then parks at the start until it is found; seconds, or Infinity. */
  const foundAfter = (sim: Simulation, sec: number): number => {
    for (let t = 0; t < sec; t += DT) {
      sim.setPlayerInput({ throttle: t < 0.1 ? 1 : 0, brake: 0, steer: 0, handbrake: t > 0.2 });
      sim.step(DT);
      if (sim.police.anyChasing) return t;
    }
    return Infinity;
  };

  test('come for a player who parks and waits, even in a police car', () => {
    const { headStartSec } = policeTuningFor('normal').hunt;
    for (const car of ['kestrel_gt', 'interceptor_gt']) {
      const sec = foundAfter(start(jobOf('midtown').id, car), difficultyLevel('normal').hideSec);
      expect(sec).toBeGreaterThanOrEqual(headStartSec - DT);
      expect(sec).toBeLessThan(difficultyLevel('normal').hideSec);
    }
  }, 30_000);

  test('search near the player, and go back on patrol when it is over', () => {
    const sim = start(jobOf('midtown').id);
    const brains = () => sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent).map((id) => sim.ecs.requireComponent(id, PoliceBrainComponent));
    const { hunt } = policeTuningFor('normal');
    // Out of everybody's sight, so that the search goes on.
    for (const c of brains()) c.lookSec = Infinity;
    foundAfter(sim, hunt.headStartSec + 1);
    const hunting = brains().filter((c) => c.hunting);
    expect(hunting).toHaveLength(hunt.cars);
    for (const c of hunting) expect(Math.hypot(c.lastKnownX - sim.vehicle.position.x, c.lastKnownZ - sim.vehicle.position.z)).toBeLessThan(hunt.tipOffM + hunt.areaM + 60);
    sim.startMission('cruise-free-roam');
    sim.step(DT);
    expect(brains().some((c) => c.hunting)).toBe(false);
  }, 30_000);

  test('nobody hunts in any other event', () => {
    const sim = start('stunt-park-square');
    foundAfter(sim, 12);
    expect(sim.ecs.query(PoliceBrainComponent).some((id) => sim.ecs.requireComponent(id, PoliceBrainComponent).hunting)).toBe(false);
  }, 30_000);
});

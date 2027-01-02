import { describe, expect, test } from 'bun:test';
import { DEFAULT_DIFFICULTY, DIFFICULTY_TIERS } from '@metro/content';
import { DIFFICULTY_LEVELS } from '@metro/sim/game/content/difficulty';
import { getLevel } from '@metro/sim/game/content/levels';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { Simulation } from '@metro/sim/sim/Simulation';
import { DIFFICULTY_STORAGE_KEY, DifficultyPreference } from '../src/game/services/DifficultyPreference';

/** Never the wrong way round from easy to hard, and different at the ends. */
function rises(name: string, values: readonly number[]) {
  for (let i = 1; i < values.length; i++) if (values[i] < values[i - 1]) throw new Error(`${name} does not rise: ${values.join(', ')}`);
  if (values[0] === values[values.length - 1]) throw new Error(`${name} is the same on easy and hard`);
}
const sum = (n: readonly number[]) => n.reduce((a, b) => a + b, 0);

describe('easy, normal and hard', () => {
  test('are three, and a new player starts on normal', () => {
    expect(DIFFICULTY_LEVELS.map((l) => l.id)).toEqual(['easy', 'normal', 'hard']);
    expect(DEFAULT_DIFFICULTY).toBe('normal');
  });

  test('events, damage and rivals get harder step by step', () => {
    const of = (pick: (l: (typeof DIFFICULTY_LEVELS)[number]) => number) => DIFFICULTY_LEVELS.map(pick);
    rises('less time', of((l) => -l.timeFactor));
    rises('damage', of((l) => l.damageFactor));
    rises('rival speed', of((l) => l.rivals.topSpeedFactor));
    rises('rival cornering', of((l) => l.rivals.cornering));
    rises('rival throttle', of((l) => l.rivals.throttle));
    rises('rival braking later', of((l) => -l.rivals.braking));
    for (const who of ['rivals', 'racers', 'police'] as const) rises(`help for ${who} far behind`, of((l) => l.help[who].engine));
    // Cops get the least of it.
    for (const { help } of DIFFICULTY_LEVELS) for (const key of ['engine', 'grip', 'topSpeed'] as const) expect(help.police[key]).toBeLessThan(help.racers[key]);
  });

  test('so do the police, and there is always a way through a roadblock', () => {
    const of = (pick: (t: ReturnType<typeof policeTuningFor>) => number) => DIFFICULTY_TIERS.map((tier) => pick(policeTuningFor(tier)));
    rises('notice range', of((t) => t.notice.rangeM));
    rises('strictness', of((t) => -t.notice.overLimitMs));
    rises('search time', of((t) => sum(t.lose.hiddenSec)));
    rises('chase speed', of((t) => t.chase.speedMs));
    rises('cars called', of((t) => sum(t.dispatch.cars)));
    rises('called sooner', of((t) => -t.dispatch.againSec));
    rises('squeezes', of((t) => -t.team.squeezeAgainSec));
    rises('nudges', of((t) => -t.nudge.againSec));
    rises('roadblocks', of((t) => -t.roadblock.againSec));
    rises('narrow ways through', of((t) => -sum(t.roadblock.openMarginM)));
    rises('fewer ways round', of((t) => -t.roadblock.kerbShare));
    for (const margin of of((t) => t.roadblock.openMarginM[0])) expect(margin).toBeGreaterThan(0);
  });

  test('the choice reaches the clock, the damage, the police and the rivals at once', () => {
    const sim = new Simulation({ level: getLevel('midtown-classic'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const mission = sim.missions.list()[0];
    const limits = DIFFICULTY_LEVELS.map((level, i) => {
      sim.setDifficulty(DIFFICULTY_TIERS[i]);
      expect(sim.vehicle.difficultyDamageScale).toBe(level.damageFactor);
      expect(sim.police.difficulty).toBe(DIFFICULTY_TIERS[i]);
      expect(sim.rivals.difficulty).toBe(DIFFICULTY_TIERS[i]);
      return -sim.missions.getDifficultyTimeLimit(mission);
    });
    rises('time limit', limits);
  });
});

describe('the difficulty the player chose', () => {
  const memory = (saved?: string) => {
    const values = new Map(saved === undefined ? [] : [[DIFFICULTY_STORAGE_KEY, saved]]);
    return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v) };
  };

  test('is remembered', () => {
    const store = memory();
    expect(new DifficultyPreference(store).load()).toBe('normal');
    new DifficultyPreference(store).save('hard');
    expect(new DifficultyPreference(store).load()).toBe('hard');
  });

  test('anything else that was saved, or no storage at all, is normal', () => {
    expect(new DifficultyPreference(memory('impossible')).load()).toBe('normal');
    expect(new DifficultyPreference(null).load()).toBe('normal');
  });
});

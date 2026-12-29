import { describe, expect, test } from 'bun:test';
import { atHeat, DIFFICULTY_TIERS, heatLevels, parseContent, type PoliceTuning } from '@metro/content';
import { POLICE_TUNING, policeTuningFor, roadblockAt } from '@metro/sim/game/content/policeTuning';
import { computeHeatLevel } from '@metro/sim/game/policeTactics';

/** The file with something changed, as a designer would write it. */
function edited(change: (t: PoliceTuning) => void): PoliceTuning {
  const copy = structuredClone(POLICE_TUNING);
  change(copy);
  return copy;
}
const faults = (t: PoliceTuning) => {
  const result = parseContent(t, 'police');
  return result.ok ? [] : result.errors;
};
const fourth = (t: PoliceTuning) => {
  for (const heat of [t.heat, t.tiers.easy!.heat!, t.tiers.hard!.heat!]) {
    if (heat.afterSec) heat.afterSec.push(120);
    if (heat.hitAfterSec) heat.hitAfterSec.push(100);
    heat.cops!.push(7);
  }
  t.roadblock.tighter.push({ heat: 4, openMarginM: [0.2, 0.3], againSec: 10 });
};

describe('how hot a chase can get comes from the police file', () => {
  test('there are three heats today, on every difficulty', () => {
    expect(faults(POLICE_TUNING)).toEqual([]);
    for (const tier of DIFFICULTY_TIERS) {
      const { heat } = policeTuningFor(tier);
      expect(heatLevels({ heat })).toBe(3);
      expect(computeHeatLevel(6, 1000, 60, true, heat)).toBe(3);
    }
  });

  test('a fourth is one more entry per list, and lists without one keep their last number', () => {
    const t = edited(fourth);
    expect(faults(t)).toEqual([]);
    expect(heatLevels(t)).toBe(4);
    expect(computeHeatLevel(1, 119, 20, false, t.heat)).toBe(3);
    expect(computeHeatLevel(1, 121, 20, false, t.heat)).toBe(4);
    expect(computeHeatLevel(7, 1, 20, false, t.heat)).toBe(4);
    expect(atHeat(t.chase.heatFactor, 4)).toBe(atHeat(t.chase.heatFactor, 3));
    expect(roadblockAt(t, 3).openMarginM).toEqual(POLICE_TUNING.roadblock.tighter[0].openMarginM!);
    expect(roadblockAt(t, 4)).toMatchObject({ openMarginM: [0.2, 0.3], againSec: 10, minHeat: 2 });
  });

  test('roadblocks come sooner and leave less room with every heat, and with every difficulty', () => {
    for (const tier of DIFFICULTY_TIERS) {
      const t = policeTuningFor(tier);
      expect(roadblockAt(t, 2).againSec).toBe(t.roadblock.againSec);
      for (let heat = 3; heat <= heatLevels(t); heat++) {
        const [now, before] = [roadblockAt(t, heat), roadblockAt(t, heat - 1)];
        expect(now.againSec).toBeLessThan(before.againSec);
        for (const i of [0, 1]) expect(now.openMarginM[i]).toBeLessThan(before.openMarginM[i]);
      }
    }
    for (let heat = 2; heat <= heatLevels(POLICE_TUNING); heat++) {
      const [easy, normal, hard] = (['easy', 'normal', 'hard'] as const).map((tier) => roadblockAt(policeTuningFor(tier), heat).openMarginM[1]);
      expect(easy).toBeGreaterThan(normal);
      expect(normal).toBeGreaterThan(hard);
    }
  });

  test('numbers for heats that do not exist, and lists that do not match, are refused', () => {
    expect(faults(edited((t) => t.heat.afterSec.push(120))).join()).toContain('same number of entries');
    expect(faults(edited((t) => t.chase.heatFactor.push(1.2, 1.3))).join()).toContain('only 3 heats');
    expect(faults(edited((t) => t.roadblock.tighter.push({ heat: 4 }))).join()).toContain('only 3 heats');
    expect(faults(edited((t) => void (t.team.minHeat = 4))).join()).toContain('only 3 heats');
    // Four in the base, but one difficulty still lists three.
    expect(faults(edited((t) => (fourth(t), t.tiers.hard!.heat!.cops!.pop()))).join()).toContain('tiers.hard');
  });
});

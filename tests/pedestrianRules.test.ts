import { describe, expect, test } from 'bun:test';
import { isDiveThreat } from '@metro/sim/game/pedestrianRules';

// Pedestrian at the origin throughout.
describe('pedestrian dive threats (bug: diving next to stopped cars)', () => {
  test('a stopped or creeping car right beside them is not a threat', () => {
    expect(isDiveThreat(0, 0, { x: 2.5, z: 0, vx: 0, vz: 0 })).toBe(false);
    expect(isDiveThreat(0, 0, { x: 3, z: 1, vx: 0.8, vz: 0 })).toBe(false);
  });

  test('a car driving straight at them is', () => {
    expect(isDiveThreat(0, 0, { x: 0, z: 12, vx: 0, vz: -14 })).toBe(true);
  });

  test('a car that will pass close by soon is', () => {
    expect(isDiveThreat(0, 0, { x: -10, z: 2, vx: 12, vz: 0 })).toBe(true);
  });

  test('a car driving away, in a lane well clear, or too far off is not', () => {
    expect(isDiveThreat(0, 0, { x: 0, z: 4, vx: 0, vz: 15 })).toBe(false); // leaving
    expect(isDiveThreat(0, 0, { x: -8, z: 6, vx: 15, vz: 0 })).toBe(false); // passes 6 m away
    expect(isDiveThreat(0, 0, { x: 0, z: 40, vx: 0, vz: -15 })).toBe(false); // still far
  });
});

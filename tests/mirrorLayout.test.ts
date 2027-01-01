import { describe, expect, test } from 'bun:test';
import { mirrorGlass } from '../src/game/mirrorLayout';

describe('rear-view mirror layout', () => {
  test('the glass lies inside the frame, clear of its round corners', () => {
    const f = { x: 400, y: 60, w: 400, h: 100 };
    const g = mirrorGlass(f, 1200, 800);
    expect(g.x * 1200).toBeCloseTo(403);
    expect(g.y * 800).toBeCloseTo(63);
    expect((g.x + g.w) * 1200).toBeCloseTo(797);
    expect((g.y + g.h) * 800).toBeCloseTo(157);
  });
});

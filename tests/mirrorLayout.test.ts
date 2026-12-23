import { describe, expect, test } from 'bun:test';
import { mirrorFrame, mirrorGlass } from '../src/game/mirrorLayout';

describe('rear-view mirror layout', () => {
  test('sits centred below the header, clear of the panels either side', () => {
    const room = { width: 1366, height: 768, top: 56, left: 190, right: 970 };
    const f = mirrorFrame(room)!;
    expect(f.x + f.w / 2).toBe(683);
    expect(f.y).toBeGreaterThan(room.top);
    expect(f.x).toBeGreaterThan(room.left);
    expect(f.x + f.w).toBeLessThan(room.right);
  });

  test('is left out where the panels leave too little room', () => {
    expect(mirrorFrame({ width: 844, height: 390, top: 56, left: 180, right: 445 })).toBeNull();
    expect(mirrorFrame({ width: 390, height: 844, top: 90, left: 150, right: 160 })).toBeNull();
  });

  test('the glass lies inside the housing', () => {
    const f = { x: 400, y: 60, w: 400, h: 100 };
    const g = mirrorGlass(f, 1200, 800);
    expect(g.x * 1200).toBeCloseTo(410);
    expect(g.y * 800).toBeCloseTo(67);
    expect((g.x + g.w) * 1200).toBeCloseTo(790);
    expect((g.y + g.h) * 800).toBeCloseTo(152);
  });
});

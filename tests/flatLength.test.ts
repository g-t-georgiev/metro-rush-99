import { expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { flatLength } from '@metro/sim/engine/math';

test('is the length of (x, z), but for the last digit', () => {
  const random = createRng(3);
  for (let i = 0; i < 5000; i++) {
    const [x, z] = [(random() * 2 - 1) * 4000, (random() * 2 - 1) * 4000];
    const exact = Math.hypot(x, z);
    expect(Math.abs(flatLength(x, z) - exact)).toBeLessThanOrEqual(exact * 5e-16);
  }
  expect([flatLength(0, 0), flatLength(-3, 4), flatLength(0, -7)]).toEqual([0, 5, 7]);
});

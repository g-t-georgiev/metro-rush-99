import { describe, expect, test } from 'bun:test';
import { backToLine } from '@metro/sim/ecs/roamerSystem';

describe('a street racer who came wide out of a bend', () => {
  const [from, to] = [{ x: 0, z: 0 }, { x: 0, z: 200 }];

  test('steers for the middle of the road a little ahead, not for its far end', () => {
    const aim = backToLine(from, to, { x: 9, z: 20 }, 25)!;
    expect(aim.x).toBeCloseTo(0, 6);
    expect(aim.z).toBeGreaterThan(30);
    expect(aim.z).toBeLessThan(60);
    // The faster, the further ahead.
    expect(backToLine(from, to, { x: 9, z: 20 }, 35)!.z).toBeGreaterThan(aim.z);
  });

  test('on the line, near its end or with no line behind it drives straight on', () => {
    expect(backToLine(from, to, { x: 1, z: 20 }, 25)).toBeNull();
    expect(backToLine(from, to, { x: 9, z: 195 }, 25)).toBeNull();
    expect(backToLine(undefined, to, { x: 9, z: 20 }, 25)).toBeNull();
  });
});

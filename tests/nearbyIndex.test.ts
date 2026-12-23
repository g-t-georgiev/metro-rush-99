import { expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { NearbyIndex } from '@metro/sim/game/nearbyIndex';

test('finds everything within reach, in the order it was added, step after step', () => {
  const rng = createRng(7);
  const at = () => (rng() - 0.5) * 400;
  const index = new NearbyIndex<{ n: number; x: number; z: number }>();
  for (let step = 0; step < 20; step++) {
    index.clear();
    const cars = Array.from({ length: 120 }, (_, n) => ({ n, x: at(), z: at() }));
    for (const c of cars) index.add(c.x, c.z, c);
    for (let i = 0; i < 100; i++) {
      const [x, z] = [at(), at()];
      const reach = (c: { x: number; z: number }) => Math.abs(c.x - x) <= NearbyIndex.REACH_M && Math.abs(c.z - z) <= NearbyIndex.REACH_M;
      const found = index.near(x, z);
      expect(found.filter(reach)).toEqual(cars.filter(reach));
      // Nothing left over from an earlier step.
      expect(found.every((c) => cars.includes(c))).toBe(true);
    }
  }
});

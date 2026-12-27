import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { bakeLevel, isWaterAt, surfaceAt } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { insideOutline } from '@metro/sim/game/padOutline';
import { coversPoint, distanceToEdge, isWithin } from '@metro/sim/game/roadNetwork';

/** The quick looks that spare the bake most of its measuring must never change an answer. */
describe('quick checks give the exact answer', () => {
  for (const id of ['midtown-classic', 'midtown', 'chicago']) {
    const bake = bakeLevel(getLevel(id), GAME_CONTENT);
    const { nodes, edges = [] } = bake.roadGraph;
    const rng = createRng(7);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)];

    test(`${id}: how near a road is`, () => {
      let inside = 0;
      for (let i = 0; i < 20_000; i++) {
        const e = pick(edges);
        const [a, b, t] = [nodes[e.a], nodes[e.b], rng() * 1.4 - 0.2];
        const [x, z] = [a.x + (b.x - a.x) * t + (rng() - 0.5) * e.halfWidth * 3, a.z + (b.z - a.z) * t + (rng() - 0.5) * e.halfWidth * 3];
        const d = distanceToEdge(nodes, e, x, z);
        if (isWithin(nodes, e, x, z, e.halfWidth) !== d < e.halfWidth || coversPoint(nodes, e, x, z) !== d <= e.halfWidth) throw new Error(`road ${e.a}-${e.b} at (${x}, ${z})`);
        if (d < e.halfWidth) inside++;
      }
      expect(inside).toBeGreaterThan(1000);
      // Right on the edge, where rounding could tip it.
      for (const e of edges) {
        const [a, b] = [nodes[e.a], nodes[e.b]];
        const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const [x, z] = [(a.x + b.x) / 2 - ((b.z - a.z) / len) * e.halfWidth, (a.z + b.z) / 2 + ((b.x - a.x) / len) * e.halfWidth];
        expect(coversPoint(nodes, e, x, z)).toBe(distanceToEdge(nodes, e, x, z) <= e.halfWidth);
      }
    });

    test(`${id}: what is on a slab`, () => {
      for (const outline of bake.deckPads.values()) {
        for (let i = 0; i < 60; i++) {
          const near = pick(outline);
          const f = i % 3 === 0 ? 1 : rng() * 1.3;
          const [x, z] = [near.x * f, near.z * f];
          const exact = outline.every((p, k) => {
            const q = outline[(k + 1) % outline.length];
            return (q.x - p.x) * (z - p.z) - (q.z - p.z) * (x - p.x) >= 0;
          });
          expect(insideOutline(outline, x, z)).toBe(exact);
        }
      }
    });

    test(`${id}: where there is water`, () => {
      let wet = 0;
      for (let i = 0; i < 30_000; i++) {
        const [x, z] = [(rng() * 2 - 1) * bake.halfExtent, (rng() * 2 - 1) * bake.halfExtent];
        const water = surfaceAt(bake, x, z, 0) === 'water';
        if (isWaterAt(bake, x, z, 0) !== water) throw new Error(`water at (${x}, ${z})`);
        if (water) wet++;
      }
      expect(wet).toBeGreaterThan(0);
    });
  }
});

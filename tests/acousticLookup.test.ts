import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { queryAcousticSpace } from '@metro/sim/game/acousticQuery';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { distanceToEdge, edgeHeightAt } from '@metro/sim/game/roadNetwork';

describe('the echo under a raised road', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`is the same in ${id} as from a look at every raised road`, () => {
      const bake = bakeLevel(getLevel(id), GAME_CONTENT);
      const { nodes } = bake.roadGraph;
      const random = createRng(7);
      let under = 0;
      for (let i = 0; i < 3000; i++) {
        // Round a raised road, near enough to be under it or just beside.
        const road = bake.deckEdges[Math.floor(random() * bake.deckEdges.length)];
        const [A, B, t] = [nodes[road.a], nodes[road.b], random()];
        const x = A.x + (B.x - A.x) * t + (random() - 0.5) * 50;
        const z = A.z + (B.z - A.z) * t + (random() - 0.5) * 50;
        const y = random() * 8;
        const over = bake.deckEdges.find((e) => edgeHeightAt(nodes, e, x, z) > y + 1.8 && distanceToEdge(nodes, e, x, z) <= Math.max(8, e.halfWidth + 2.5));
        const heard = queryAcousticSpace({ bake, spatialGrid: undefined as never }, { x, y, z });
        expect(heard.kind === 'tunnel').toBe(over !== undefined);
        if (!over) continue;
        under++;
        const clearance = Math.min(1, Math.max(0.2, (edgeHeightAt(nodes, over, x, z) - y) / 14));
        expect(heard.earlyDelayMs).toBe(16 + clearance * 10);
      }
      expect(under).toBeGreaterThan(500);
    });
  }
});

import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { type CityRoadEdge, distanceToEdge } from '@metro/sim/game/roadNetwork';
import { lookAtRoadsNear, OpenJunctions } from '@metro/sim/game/roadSearch';

describe('the junctions a search has yet to look at', () => {
  test('come out as from a look through the whole list: the best first, of equals the first one put in', () => {
    const random = createRng(5);
    for (let round = 0; round < 40; round++) {
      const quick = new OpenJunctions(60);
      const slow = new Map<number, number>();
      for (let i = 0; i < 400; i++) {
        if (random() < 0.6) {
          const id = Math.floor(random() * 60);
          // Few different ones, so that many are equal; one that is in already only gets better.
          const f = Math.min(slow.get(id) ?? Infinity, Math.floor(random() * 12));
          quick.put(id, f);
          slow.set(id, f);
        } else {
          let [best, bestF] = [-1, Infinity];
          for (const [id, f] of slow) if (f < bestF) [best, bestF] = [id, f];
          slow.delete(best);
          expect(quick.take()?.id ?? -1).toBe(best);
        }
      }
    }
  });
});

describe('the roads near a place', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`give the same nearest ones in ${id} as all roads do`, () => {
      const { roadGraph: graph, halfExtent } = bakeLevel(getLevel(id), GAME_CONTENT);
      const { nodes, edges = [] } = graph;
      const random = createRng(9);
      let [inside, lookedAt] = [0, 0];
      for (let i = 0; i < 1500; i++) {
        // Some of them far outside the city.
        const [x, z] = [(random() * 2 - 1) * halfExtent * 1.3, (random() * 2 - 1) * halfExtent * 1.3];
        const inCity = Math.max(Math.abs(x), Math.abs(z)) < halfExtent;
        if (inCity) inside++;
        const nearest = (roads: readonly CityRoadEdge[]) => roads.map((e) => ({ e, m: Math.max(0, distanceToEdge(nodes, e, x, z) - e.halfWidth) })).sort((a, b) => a.m - b.m).slice(0, 12);
        let found: ReturnType<typeof nearest> = [];
        lookAtRoadsNear(graph, x, z, (roads) => {
          if (inCity) lookedAt += roads.length;
          found = nearest(roads);
          return found[11]?.m ?? Infinity;
        });
        const all = nearest(edges);
        expect(found.length === 12 && found.every(({ e }, k) => e === all[k].e)).toBe(true);
      }
      expect(lookedAt / inside).toBeLessThan(edges.length / 4);
    }, 60_000);
  }
});

import { describe, expect, test } from 'bun:test';
import { OpenSquares } from '@metro/sim/engine/openSquares';
import { SquareLists } from '@metro/sim/engine/squareLists';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CITY_STORE } from '@metro/sim/game/content/cityStore';
import { getLevel } from '@metro/sim/game/content/levels';
import { coversPoint, edgesNear } from '@metro/sim/game/roadNetwork';

describe('SquareLists', () => {
  test('gives each square its items in the order they were put in', () => {
    const lists = new SquareLists((put) => {
      put(-3, 5, 7);
      put(2, -1, 1);
      put(-3, 5, 2);
      put(-3, 5, 9);
    });
    expect([...lists.of(-3, 5)!]).toEqual([7, 2, 9]);
    expect([...lists.of(2, -1)!]).toEqual([1]);
    for (const [ix, iz] of [[0, 0], [-4, 5], [3, -1], [-3, 6], [2, -2]]) expect(lists.of(ix, iz)).toBeNull();
  });

  test('may hold nothing at all', () => {
    expect(new SquareLists(() => {}).of(0, 0)).toBeNull();
  });
});

describe('OpenSquares', () => {
  test('never holds more than it may, and keeps what is asked for again and again', () => {
    let letGo = 0;
    const open = new OpenSquares<string>(8, () => letGo++);
    open.set(0, 'often');
    for (let key = 1; key < 200; key++) {
      open.set(key, `${key}`);
      expect(open.get(0)).toBe('often');
      expect(open.get(key)).toBe(`${key}`);
      expect(open.size).toBeLessThanOrEqual(8);
    }
    expect(letGo).toBeGreaterThan(20);
    expect(open.get(1)).toBeUndefined();
  });
});

describe('roads by square', () => {
  for (const id of ['midtown', 'chicago', 'midtown-classic']) {
    test(`${id}: the same roads in the same order as looking through all of them, with few squares open`, () => {
      const usual = CITY_STORE.roads.openSquares;
      try {
        CITY_STORE.roads.openSquares = 4;
        const bake = bakeLevel(getLevel(id), GAME_CONTENT);
        const { nodes } = bake.roadGraph;
        let found = 0;
        for (const edges of [bake.pathEdges, bake.groundEdges, bake.sidewalkEdges, bake.deckEdges]) {
          for (let i = 0; i < 700; i++) {
            // Spread over the city, the same ones each time.
            const x = (((i * 0.754877) % 1) * 2 - 1) * bake.halfExtent;
            const z = (((i * 0.56984) % 1) * 2 - 1) * bake.halfExtent;
            const near = edgesNear(nodes, edges, x, z).filter((e) => coversPoint(nodes, e, x, z));
            const all = edges.filter((e) => coversPoint(nodes, e, x, z));
            expect(near.length === all.length && near.every((e, k) => e === all[k])).toBe(true);
            found += all.length;
          }
        }
        expect(found).toBeGreaterThan(50);
      } finally {
        CITY_STORE.roads.openSquares = usual;
      }
    }, 30_000);
  }
});

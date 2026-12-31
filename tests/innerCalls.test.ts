import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { Component, ECSWorld } from '@metro/shared';
import { type StaticCollider, SpatialHashGrid } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { onPlainRoad } from '@metro/sim/game/plainRoad';
import { coversPoint } from '@metro/sim/game/roadNetwork';
import { crossesWater } from '@metro/sim/ecs/aiSystems';

/* Shortcuts in what every car asks many times a step: each must give just what the long way does. */

const box = (x: number, z: number, half = 3): StaticCollider => ({ kind: 'box', min: { x: x - half, y: 0, z: z - half }, max: { x: x + half, y: 4, z: z + half } }) as StaticCollider;

describe('colliders near a place', () => {
  test('the kept lists are the ones a new search finds, in the same order', () => {
    const rng = createRng(3);
    const spot = (): number => (rng() - 0.5) * 600;
    const grid = new SpatialHashGrid();
    grid.build(Array.from({ length: 400 }, () => box(spot(), spot(), 1 + rng() * 30)));
    for (let i = 0; i < 3000; i++) {
      const [x, z, r] = [spot(), spot(), rng() * 90];
      expect(grid.near(x, z, r, [])).toEqual(grid.queryRadius(x, z, r, []));
    }
  });

  test('what is put in or taken out later is not missed', () => {
    const grid = new SpatialHashGrid();
    const [first, later] = [box(0, 0), box(10, 0)];
    grid.build([first]);
    expect(grid.near(0, 0, 26, [])).toEqual([first]);
    grid.insert(later);
    expect(grid.near(0, 0, 26, [])).toEqual([first, later]);
    grid.removeLast([later]);
    expect(grid.near(0, 0, 26, [])).toEqual([first]);
  });
});

for (const id of ['midtown', 'chicago']) {
  test(`${id}: a square taken for road is road all over, and water is never missed`, () => {
    const level = getLevel(id);
    const bake = bakeLevel(level, GAME_CONTENT);
    const city = createCitySim(bake);
    const { nodes } = bake.roadGraph;
    const rng = createRng(5);
    let plain = 0;
    let wet = 0;
    for (let i = 0; i < 40000; i++) {
      // Beside a road, where the edges are, or anywhere.
      const e = bake.pathEdges[Math.floor(rng() * bake.pathEdges.length)];
      const t = rng();
      const near = i % 2 === 0;
      const x = near ? nodes[e.a].x + (nodes[e.b].x - nodes[e.a].x) * t + (rng() - 0.5) * 30 : (rng() - 0.5) * bake.halfExtent * 2;
      const z = near ? nodes[e.a].z + (nodes[e.b].z - nodes[e.a].z) * t + (rng() - 0.5) * 30 : (rng() - 0.5) * bake.halfExtent * 2;
      if (onPlainRoad(nodes, bake.pathEdges, x, z)) {
        plain++;
        if (!bake.pathEdges.some((road) => coversPoint(nodes, road, x, z))) throw new Error(`no road at (${x}, ${z})`);
      }
      const y = rng() * 12;
      const long = crossesWater({ getSurfaceAt: city.getSurfaceAt }, x, z, x + 20, z + 9, y);
      if (long) wet++;
      if (crossesWater(city, x, z, x + 20, z + 9, y) !== long) throw new Error(`water at (${x}, ${z})`);
    }
    expect(plain).toBeGreaterThan(2000);
    if (id === 'chicago') expect(wet).toBeGreaterThan(100);
  });
}

test('a component taken away or replaced is so everywhere', () => {
  class A extends Component {
    public static override readonly typeName = 'A';
  }
  const world = new ECSWorld();
  const [one, two] = [world.createEntity(), world.createEntity()];
  const [a, b] = [new A(), new A()];
  world.addComponent(two, A, a).addComponent(one, A, a);
  world.addComponent(two, A, b);
  expect(world.getComponent(two, A)).toBe(b);
  expect(world.query(A)).toEqual([two, one]);
  world.removeComponent(two, A);
  expect([world.hasComponent(two, A), world.getComponent(two, A), world.hasComponent(one, A)]).toEqual([false, undefined, true]);
  world.destroyEntity(one);
  expect(world.hasComponent(one, A)).toBe(false);
  expect(world.query(A)).toEqual([]);
});

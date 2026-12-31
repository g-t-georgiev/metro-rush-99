import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { PackedWalls } from '@metro/sim/engine/packedWalls';
import { createBoxCollider, createRampCollider, SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import { WallGrid } from '@metro/sim/engine/wallGrid';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';

const CELL_M = 36;
const same = (a: unknown, b: unknown): boolean => Bun.deepEquals(a, b, true);

function someWalls(): StaticCollider[] {
  const rng = createRng(7);
  return Array.from({ length: 400 }, (_, i) => {
    const [x, z, w, d] = [rng() * 600 - 300, rng() * 600 - 300, 1 + rng() * 40, 1 + rng() * 40];
    if (i % 4 === 0) return createRampCollider(x, 0, z, w, 2, d, rng() * 3, i % 8 === 0);
    if (i % 4 === 1) return { ...createBoxCollider(x, 0, z, w, 9, d), barrier: { x: rng(), z: 1, ...(i % 8 === 1 ? { nose: true as const } : {}) } };
    if (i % 4 === 2) return { ...createRampCollider(x, 4, z, w, 0, d), padOutline: Array.from({ length: 3 + (i % 5) }, () => ({ x: rng(), z: -0 })) };
    return createBoxCollider(x, 0, z, w, 9, d, rng() * 3);
  });
}

describe('walls kept as numbers', () => {
  const walls = someWalls();

  test('come out just as they went in', () => {
    const packed = new PackedWalls(walls, new Set(), CELL_M);
    expect(same(packed.list(), walls)).toBe(true);
    // Whoever changes one changes only their own.
    (packed.list()[1] as { max: { y: number } }).max.y = 99;
    expect(same(packed.list(), walls)).toBe(true);
  });

  test('those that move are the very ones that were put in', () => {
    const moving = new Set([walls[5], walls[17]]);
    const packed = new PackedWalls(walls, moving, CELL_M);
    expect(packed.list().filter((c, i) => c === walls[i])).toEqual([...moving]);
    const { min, max } = walls[5] as { min: { x: number; z: number }; max: { x: number; z: number } };
    const [x, z] = [(min.x + max.x) / 2, (min.z + max.z) / 2];
    const grid = new WallGrid(packed, 2);
    for (let i = 0; i < 3; i++) {
      expect(grid.queryRadius(x, z, 1, [])).toContain(walls[5]);
      for (let k = 0; k < 6; k++) grid.queryRadius(k * 40 - 100, 0, 1, []);
    }
  });

  test('a city with none has none anywhere', () => {
    const grid = new WallGrid(new PackedWalls([], new Set(), CELL_M), 8);
    expect(grid.near(0, 0, 50, [])).toHaveLength(0);
    expect(grid.near(0, 0, 1, [])).toHaveLength(0);
  });

  test('what was let go is opened again, and no more than allowed stay open', () => {
    const grid = new WallGrid(new PackedWalls(walls, new Set(), CELL_M), 10);
    const plain = new SpatialHashGrid(CELL_M);
    plain.build(walls);
    const rng = createRng(3);
    for (let i = 0; i < 3000; i++) {
      const [x, z, r] = [rng() * 700 - 350, rng() * 700 - 350, rng() * 40];
      if (!same(grid.near(x, z, r, []), plain.near(x, z, r, []))) throw new Error(`other walls at ${x}, ${z}, ${r}`);
      expect(grid.openCells).toBeLessThanOrEqual(10);
    }
    expect(grid.opened).toBeGreaterThan(500);
  });
});

for (const id of ['midtown', 'chicago', 'midtown-classic']) {
  test(`${id}: every square has the walls it had, in the same order, with nearly none open`, () => {
    const bake = bakeLevel(getLevel(id)!, GAME_CONTENT);
    const plain = new SpatialHashGrid(CELL_M);
    plain.build(bake.walls.list());
    const grid = new WallGrid(bake.walls, 4);
    const other: string[] = [];
    const out: StaticCollider[] = [];
    const far = Math.ceil((bake.halfExtent + 200) / CELL_M) * CELL_M;
    for (let x = -far + CELL_M / 2; x < far; x += CELL_M) {
      for (let z = -far + CELL_M / 2; z < far; z += CELL_M) if (!same(grid.near(x, z, 1, out), plain.near(x, z, 1, out))) other.push(`${x}, ${z}`);
    }
    // And some places asked about by wider circles.
    const rng = createRng(11);
    for (let i = 0; i < 1000; i++) {
      const [x, z, r] = [(rng() * 2 - 1) * far, (rng() * 2 - 1) * far, rng() * 120];
      if (!same(grid.queryRadius(x, z, r, []), plain.queryRadius(x, z, r, []))) other.push(`${x}, ${z}, ${r}`);
    }
    expect(other).toEqual([]);
  }, 40_000);
}

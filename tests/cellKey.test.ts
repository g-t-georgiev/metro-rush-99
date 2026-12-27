import { expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { cellKey } from '@metro/sim/engine/cellKey';
import { boxLocalPoint, createBoxCollider, raycastWorld, SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';

test('every grid cell has its own number, on both sides of the middle', () => {
  const at = [-32768, -4000, -2, -1, 0, 1, 2, 4000, 32767];
  const keys = at.flatMap((x) => at.map((z) => cellKey(x, z)));
  expect(new Set(keys).size).toBe(at.length ** 2);
});

test('the grid gives a building that fills several cells once', () => {
  const grid = new SpatialHashGrid();
  const big = createBoxCollider(-10, 0, 5, 90, 10, 90, 0.4);
  const small = createBoxCollider(40, 0, 40, 2, 2, 2);
  grid.build([big, small]);
  const found: StaticCollider[] = [];
  for (let i = 0; i < 3; i++) expect(grid.queryRadius(0, 0, 60, found)).toEqual([big, small]);
});

test('a ray finds every box it passes through, and no other', () => {
  const rnd = createRng(7);
  let hits = 0;
  for (let i = 0; i < 4000; i++) {
    const box = createBoxCollider(rnd() * 24 - 12, 0, rnd() * 24 - 12, 0.5 + rnd() * 12, 3, 0.5 + rnd() * 12, i % 4 === 0 ? 0 : rnd() * 6);
    const a = rnd() * Math.PI * 2;
    const dir = { x: Math.sin(a), y: 0, z: Math.cos(a) };
    const hit = raycastWorld({ x: 0, y: 1, z: 0 }, dir, 7.5, [box]);
    /** How far a point along the ray is inside the box (below 0: outside). */
    const inside = (d: number) => {
      const p = box.turn ? boxLocalPoint(box.turn, dir.x * d, dir.z * d, { x: 0, z: 0 }) : { x: dir.x * d, z: dir.z * d };
      return Math.min(p.x - box.min.x, box.max.x - p.x, p.z - box.min.z, box.max.z - p.z);
    };
    let deepest = -Infinity;
    for (let d = 0; d <= 7.5; d += 0.05) deepest = Math.max(deepest, inside(d));
    if (deepest > 0) expect(hit).not.toBeNull();
    if (deepest < -0.06) expect(hit).toBeNull();
    if (hit) hits++;
  }
  expect(hits).toBeGreaterThan(500);
});

import { PackedWalls } from '@metro/sim/engine/packedWalls';
import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { auditLevelGeometry, levelWarnings } from '../src/editor/levelWarnings';
import type { LevelDoc } from '../src/editor/levelEdits';
import { bundledLevelFile, openLevelData } from '../src/editor/levelSource';
import { lineBounds, PlaceIndex, PlanBounds } from '../src/editor/placeIndex';

const touches = (a: PlanBounds, b: PlanBounds) => a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ;

describe('finding things by place', () => {
  test('finds what a pass over the whole list would, in the same order', () => {
    const rng = createRng(11);
    const at = () => (rng() - 0.5) * 900;
    const lines = Array.from({ length: 600 }, () => {
      const [x, z] = [at(), at()];
      return lineBounds(x, z, x + (rng() - 0.5) * 300, z + (rng() - 0.5) * 300, rng() * 12);
    });
    const index = new PlaceIndex(lines, (l) => l);
    for (let i = 0; i < 300; i++) {
      const area = lineBounds(at(), at(), at(), at(), 2);
      const after = i % 3 === 0 ? i : -1;
      expect(index.near(area, after)).toEqual(lines.filter((l, k) => k > after && touches(l, area)));
    }
  });
});

describe('the editor still finds what is wrong in a whole city', () => {
  const file = bundledLevelFile('midtown')!;
  const copy = () => structuredClone(file.data) as LevelDoc;
  const open = (doc: LevelDoc) => openLevelData(doc, 'midtown.json');

  test('a building moved onto a road, a low bridge, a steep ramp', () => {
    const doc = copy();
    const paths = doc.roads.paths!;
    const building = doc.entities!.findIndex((e) => e.kind === 'building');
    const street = paths.find((p) => p.points.every((q) => !q[2]))!;
    (doc.entities![building] as { at: number[] }).at = [street.points[0][0], 0, street.points[0][1]];
    for (const p of paths) p.points = p.points.map((q) => (q[2] ? [q[0], q[1], q[2] * 0.45] : q)) as typeof p.points;
    const ramp = paths.find((p) => p.points.length > 2 && !p.points[1][2])!;
    ramp.points[1] = [ramp.points[1][0], ramp.points[1][1], 60];
    const { bake, catalog } = open(doc);
    const found = levelWarnings(doc, catalog, bake!);
    expect(found.find((w) => w.entity === building)?.message).toContain('stands on');
    expect(found.some((w) => w.message.includes('road crossing near'))).toBe(true);
    expect(found.some((w) => w.message.includes('% grade'))).toBe(true);
  });

  test('every rail with no collider', () => {
    const { bake } = open(copy());
    expect(auditLevelGeometry(bake!, 1800).missingRailColliders).toBe(0);
    const bare = { ...bake!, walls: new PackedWalls(bake!.walls.list().filter((c) => c.kind !== 'box'), new Set(), bake!.walls.cellSize) };
    expect(auditLevelGeometry(bare, 1800).missingRailColliders).toBeGreaterThan(1000);
  });
});

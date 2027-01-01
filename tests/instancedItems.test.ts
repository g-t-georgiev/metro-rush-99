import { describe, expect, test } from 'bun:test';
import { ITEM_FLOATS, type ItemRun, packItems } from '../src/engine/instancedItems';
import { createBuilder, createPedestrianMesh, paint } from '../src/engine/mesh';
import type { GPUMesh, RenderItem } from '../src/engine/renderer';

const mesh = (indexCount: number) => ({ indexCount }) as GPUMesh;
const item = (m: GPUMesh, at: number, colors?: RenderItem['colors']): RenderItem => ({
  mesh: m,
  texture: {} as WebGLTexture,
  worldMatrix: new Float32Array(16).fill(at),
  tint: [at, 0, 0, 0.5],
  boundingCenter: { x: 0, y: 0, z: 0 },
  boundingScale: 1,
  instanced: true,
  colors,
});

describe('items drawn in one call per mesh', () => {
  test('those of a mesh go together, in the order given, each with its own matrix, tint and colors', () => {
    const [a, b] = [mesh(3), mesh(6)];
    const items = [item(a, 1, [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]]), item(b, 2), item(a, 3), item(b, 4), item(a, 5)];
    const data = new Float32Array(items.length * ITEM_FLOATS);
    const runs: ItemRun[] = [];
    expect(packItems(items, data, runs)).toBe(2);
    expect(runs.map((r) => [r.item.mesh, r.first, r.count])).toEqual([[a, 0, 3], [b, 3, 2]]);
    expect([0, 1, 2, 3, 4].map((i) => data[i * ITEM_FLOATS])).toEqual([1, 3, 5, 2, 4]);
    expect([0, 1, 2, 3, 4].map((i) => data[i * ITEM_FLOATS + 16])).toEqual([1, 3, 5, 2, 4]);
    // The colors it has, and white for what it leaves out.
    expect([...data.subarray(20, 29)].map((v) => Math.round(v * 10) / 10)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 1, 1, 1]);
    // The next view may have fewer: nothing is left over from this one.
    expect(packItems([items[1]], data, runs)).toBe(1);
    expect([runs[0].item, runs[0].first, runs[0].count]).toEqual([items[1], 0, 1]);
  });

  test('a mesh says which parts take the colors of the item', () => {
    const b = createBuilder();
    b.addSubBox(0, 0, 0, 1, 1, 1, paint(2), [0.5, 0.5, 0.5]);
    const box = b.build();
    expect(new Set(box.paints)).toEqual(new Set([0, 2]));
    box.paints!.forEach((p, i) => p && expect([...box.colors.subarray(i * 3, i * 3 + 3)]).toEqual([1, 1, 1]));
    const plain = createBuilder();
    plain.addSubBox(0, 0, 0, 1, 1, 1, [1, 0, 0], [1, 0, 0]);
    expect(plain.build().paints).toBeUndefined();
  });

  test('every build of person has shirt, trousers and skin to color, and hair and soles of its own', () => {
    for (const build of ['slim', 'average', 'broad'] as const) {
      const person = createPedestrianMesh(build);
      expect(new Set(person.paints)).toEqual(new Set([0, 1, 2, 3]));
      expect(person.paints!.length).toBe(person.positions.length / 3);
      expect(Math.min(...person.colors)).toBeGreaterThanOrEqual(0);
    }
  });
});

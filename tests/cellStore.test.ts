import { describe, expect, test } from 'bun:test';
import { CellStore } from '@metro/sim/sim/cellStore';

const NONE = new Int32Array(0);

/** Writes a row, sharing with `before`, and gives its blocks. */
function keep(store: CellStore, values: readonly unknown[], before: Int32Array = NONE): Int32Array {
  for (const v of values) store.put(v);
  const row = new Int32Array(store.blocks);
  store.keep(row, 0, before, 0, before.length);
  return row;
}

function read(store: CellStore, row: Int32Array, count: number): unknown[] {
  const out: unknown[] = [];
  store.read(row, 0, row.length, out);
  return out.slice(0, count);
}

const changed = (row: readonly unknown[], at: number, value: unknown): unknown[] => row.map((v, i) => (i === at ? value : v));

describe('the store for short rows of plain values', () => {
  test('gives back exactly what was put in', () => {
    const store = new CellStore();
    const mark = Symbol('mark');
    const values = [0.1 + 0.2, -0, 0, NaN, Infinity, -Infinity, 1e-308, Number.MAX_SAFE_INTEGER, null, undefined, true, false, '', 'chaser', mark, 1, 0];
    const back = read(store, keep(store, values), values.length);
    values.forEach((v, i) => expect(Object.is(back[i], v)).toBe(true));
  });

  test('shares what is the same, and only that', () => {
    const store = new CellStore();
    const first = Array.from({ length: 20 }, (_, i) => i / 3);
    const a = keep(store, first);
    expect(store.used).toBe(3);
    const b = keep(store, changed(first, 9, -1), a);
    expect([b[0] === a[0], b[1] === a[1], b[2] === a[2]]).toEqual([true, false, true]);
    expect(store.used).toBe(4);
    // Zero and minus zero, or a flag and a number, are not the same.
    expect(keep(store, changed(first, 0, -0), a)[0]).not.toBe(a[0]);
    expect(keep(store, changed(first, 0, false), a)[0]).not.toBe(a[0]);
    expect(read(store, a, 20)).toEqual(first);
  });

  test('a block is used again only once nobody asks for it', () => {
    const store = new CellStore();
    const a = keep(store, [1, 2, 3]);
    const b = keep(store, [1, 2, 3], a);
    store.release(a, 0, a.length);
    const c = keep(store, [7, 8, 9]);
    expect(read(store, b, 3)).toEqual([1, 2, 3]);
    store.release(b, 0, b.length);
    expect(keep(store, [4, 5, 6])[0]).toBe(b[0]);
    expect(read(store, c, 3)).toEqual([7, 8, 9]);
  });

  test('takes no more room however long rows come and go', () => {
    const store = new CellStore();
    let last: Int32Array | null = null;
    for (let i = 0; i < 50_000; i++) {
      const row = keep(store, [i, 1, 2, 3, 4, 5, 6, 7, i % 2 === 0, 'a'], last ?? NONE);
      if (last) store.release(last, 0, last.length);
      last = row;
    }
    expect(store.used).toBe(2);
    expect(store.bytes).toBeLessThan(200_000);
  });
});

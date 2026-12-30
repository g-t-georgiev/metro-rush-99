import { cellKey } from '../engine/cellKey';
import type { CityRoadGraph, CityRoadNode } from './cityBake';
import type { CityRoadEdge } from './roadNetwork';

/**
 * The junctions a search for a way still has to look at, the most promising
 * first and, of equals, the one put in first. One that turns out better keeps
 * its turn.
 */
export class OpenJunctions {
  private readonly heap: { id: number; f: number; turn: number }[] = [];
  private turns = 0;
  /** By junction: what it is worth now and its turn; turn 0 is not in here. */
  private readonly f: Float64Array;
  private readonly turn: Int32Array;

  constructor(junctions: number) {
    this.f = new Float64Array(junctions);
    this.turn = new Int32Array(junctions);
  }

  public put(id: number, f: number): void {
    if (this.turn[id] === 0) this.turn[id] = ++this.turns;
    this.f[id] = f;
    const { heap } = this;
    const entry = { id, f, turn: this.turn[id] };
    let i = heap.length;
    heap.push(entry);
    for (let up = (i - 1) >> 1; i > 0 && before(entry, heap[up]); up = (i - 1) >> 1) {
      heap[i] = heap[up];
      i = up;
    }
    heap[i] = entry;
  }

  /** The first of them, taken out; null when none is left. */
  public take(): { readonly id: number; readonly f: number } | null {
    for (;;) {
      const top = this.heap[0];
      if (!top) return null;
      this.dropTop();
      // Not one that was found to be better, or taken, since.
      if (top.turn !== this.turn[top.id] || top.f !== this.f[top.id]) continue;
      this.turn[top.id] = 0;
      return top;
    }
  }

  private dropTop(): void {
    const { heap } = this;
    const last = heap.pop()!;
    if (heap.length === 0) return;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= heap.length) break;
      if (child + 1 < heap.length && before(heap[child + 1], heap[child])) child++;
      if (!before(heap[child], last)) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = last;
  }
}

function before(a: { f: number; turn: number }, b: { f: number; turn: number }): boolean {
  return a.f < b.f || (a.f === b.f && a.turn < b.turn);
}

const CELL_M = 96;
/** How far round a place roads are looked for, m, until what is found is nearer than that. */
const REACHES_M = [48, 144, 432] as const;

/** Finds the roads near a place without a look at every road of the city. */
class RoadIndex {
  private readonly cells = new Map<number, number[]>();
  private readonly seen: Int32Array;
  private look = 0;

  constructor(nodes: readonly CityRoadNode[], private readonly edges: readonly CityRoadEdge[]) {
    this.seen = new Int32Array(edges.length);
    edges.forEach((e, k) => {
      const [a, b] = [nodes[e.a], nodes[e.b]];
      const r = e.halfWidth;
      for (let i = cellOf(Math.min(a.x, b.x) - r); i <= cellOf(Math.max(a.x, b.x) + r); i++) {
        for (let j = cellOf(Math.min(a.z, b.z) - r); j <= cellOf(Math.max(a.z, b.z) + r); j++) {
          const cell = this.cells.get(cellKey(i, j));
          if (cell) cell.push(k);
          else this.cells.set(cellKey(i, j), [k]);
        }
      }
    });
  }

  /** Every road with its edge less than `reachM` from (x, z), and some more, in the order of the list. */
  public within(x: number, z: number, reachM: number): readonly CityRoadEdge[] {
    const look = ++this.look;
    const found: number[] = [];
    for (let i = cellOf(x - reachM); i <= cellOf(x + reachM); i++) {
      for (let j = cellOf(z - reachM); j <= cellOf(z + reachM); j++) {
        for (const k of this.cells.get(cellKey(i, j)) ?? []) {
          if (this.seen[k] === look) continue;
          this.seen[k] = look;
          found.push(k);
        }
      }
    }
    return found.sort((a, b) => a - b).map((k) => this.edges[k]);
  }
}

const cellOf = (m: number): number => Math.floor(m / CELL_M);

const indexes = new WeakMap<readonly CityRoadEdge[], { index: RoadIndex; roads: number }>();

/**
 * Has `look` go through the roads near (x, z), further and further round,
 * until it needs none beyond: it returns how far off a road may be at most to
 * change what it found. The roads come in the order of the graph's list, so
 * the outcome is that of a look at all of them.
 */
export function lookAtRoadsNear({ nodes, edges = [] }: CityRoadGraph, x: number, z: number, look: (roads: readonly CityRoadEdge[]) => number): void {
  let known = indexes.get(edges);
  if (!known || known.roads !== edges.length) indexes.set(edges, (known = { index: new RoadIndex(nodes, edges), roads: edges.length }));
  for (const reachM of REACHES_M) if (look(known.index.within(x, z, reachM)) < reachM) return;
  look(edges);
}

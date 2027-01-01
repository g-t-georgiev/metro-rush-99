import type { CityRoadGraph } from './cityBake';
import { type CityRoadEdge, distanceToEdge, edgeHeightAt, edgesNear } from './roadNetwork';

/** Off the road, the nearest one is looked for this far around, a ring at a time. */
const RINGS_M = [12, 30, 60] as const;
/** A road this much higher or lower than a car is not the one it is on. */
const LEVEL_M = 3.5;

/** The roads a car at (x, z) is on or beside; `y` tells a bridge from the street under it. */
export function roadsAt(graph: CityRoadGraph, x: number, z: number, y?: number): readonly CityRoadEdge[] {
  const { nodes, edges } = graph;
  if (!edges) return [];
  const level = (found: readonly CityRoadEdge[]) => (y === undefined ? found : found.filter((e) => Math.abs(edgeHeightAt(nodes, e, x, z) - y) < LEVEL_M));
  const on = level(edgesNear(nodes, edges, x, z));
  if (on.length > 0) return on;
  for (const r of RINGS_M) {
    const near = new Set<CityRoadEdge>();
    for (let i = 0; i < 8; i++) for (const e of edgesNear(nodes, edges, x + Math.cos((i * Math.PI) / 4) * r, z + Math.sin((i * Math.PI) / 4) * r)) near.add(e);
    const found = level([...near]);
    if (found.length > 0) return found;
  }
  return [];
}

/** How far it is by road from anywhere in the city to one place. Worked out for every junction once, so that asking is cheap. */
export class RoadField {
  private readonly toNode: Float64Array;
  private readonly own: ReadonlySet<CityRoadEdge>;

  constructor(
    private readonly graph: CityRoadGraph | null,
    public readonly x: number,
    public readonly z: number,
  ) {
    const nodes = graph?.nodes ?? [];
    this.toNode = new Float64Array(nodes.length).fill(Infinity);
    const roads = graph ? roadsAt(graph, x, z) : [];
    this.own = new Set(roads);
    const heap = new NearestFirst();
    for (const e of roads) for (const id of [e.a, e.b]) this.reach(heap, id, distanceToEdge(nodes, e, x, z) + Math.hypot(nodes[id].x - x, nodes[id].z - z));
    for (let at = heap.pop(); at; at = heap.pop()) {
      if (at.m > this.toNode[at.id]) continue;
      const from = nodes[at.id];
      for (const id of from.neighbors) if (nodes[id]) this.reach(heap, id, at.m + Math.hypot(nodes[id].x - from.x, nodes[id].z - from.z));
    }
  }

  private reach(heap: NearestFirst, id: number, m: number): void {
    if (m >= this.toNode[id]) return;
    this.toNode[id] = m;
    heap.push(id, m);
  }

  /** From (x, z), a place on or beside `roads` (`roadsAt`). A straight line where no road leads there. */
  public from(x: number, z: number, roads: readonly CityRoadEdge[]): number {
    const straight = Math.hypot(x - this.x, z - this.z);
    let least = Infinity;
    for (const e of roads) {
      if (this.own.has(e)) return straight;
      const { nodes } = this.graph!;
      const off = distanceToEdge(nodes, e, x, z);
      for (const id of [e.a, e.b]) {
        // Along the road and over to it, not across the corner.
        const along = Math.sqrt(Math.max(0, (nodes[id].x - x) ** 2 + (nodes[id].z - z) ** 2 - off * off));
        least = Math.min(least, off + along + this.toNode[id]);
      }
    }
    return least === Infinity ? straight : least;
  }
}

/** A binary heap of junctions by distance. */
export class NearestFirst {
  private readonly items: { id: number; m: number }[] = [];

  public push(id: number, m: number): void {
    const { items } = this;
    let i = items.length;
    items.push({ id, m });
    for (let up = (i - 1) >> 1; i > 0 && items[up].m > m; up = (i - 1) >> 1) {
      [items[i], items[up]] = [items[up], items[i]];
      i = up;
    }
  }

  public pop(): { id: number; m: number } | undefined {
    const { items } = this;
    const top = items[0];
    const last = items.pop();
    if (!last || items.length === 0) return top;
    items[0] = last;
    for (let i = 0; ; ) {
      let least = i;
      for (const child of [2 * i + 1, 2 * i + 2]) if (child < items.length && items[child].m < items[least].m) least = child;
      if (least === i) return top;
      [items[i], items[least]] = [items[least], items[i]];
      i = least;
    }
  }
}

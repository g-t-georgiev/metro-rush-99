import type { CityRoadNode } from './cityBake';
import type { CitySim } from './citySim';
import type { EdgeExit } from './edgeExits';

/*
 * The roads out of town as traffic uses them. A car that comes to the end of
 * one leaves unseen and drives back in by another, so a one-way road out is
 * closed for as long as the player could see that happen. Drivers know: they
 * take another way at the last junction before it, or they would queue up at
 * the closed gate.
 */

/** A road driven from one junction to the next, as one number. */
const roadKey = (nodes: readonly CityRoadNode[], from: number, to: number): number => from * nodes.length + to;

/** Every road (see `roadKey`) that can only lead out of town by a one-way end without turning round, with the exits it leads to. */
export function boundForExits(nodes: readonly CityRoadNode[], exits: Iterable<number>): Map<number, number[]> {
  const bound = new Map<number, number[]>();
  const waysInto = new Map<number, number[]>();
  for (const n of nodes) {
    for (const to of n.trafficOut ?? []) waysInto.set(to, [...(waysInto.get(to) ?? []), n.id]);
  }
  const open: Array<{ from: number; to: number }> = [];
  const mark = (from: number, to: number, ends: number[]) => {
    bound.set(roadKey(nodes, from, to), ends);
    open.push({ from, to });
  };
  for (const id of exits) {
    if (nodes[id]?.trafficOut?.length !== 0) continue;
    for (const from of waysInto.get(id) ?? []) mark(from, id, [id]);
  }
  for (let road = open.pop(); road; road = open.pop()) {
    const at = road.from;
    for (const from of waysInto.get(at) ?? []) {
      if (bound.has(roadKey(nodes, from, at))) continue;
      const ends = nodes[at].trafficOut!.filter((to) => to !== from).map((to) => bound.get(roadKey(nodes, at, to)));
      if (ends.length > 0 && ends.every((e) => e !== undefined)) mark(from, at, [...new Set(ends.flatMap((e) => e!))]);
    }
  }
  return bound;
}

export class TownExits {
  /** The roads out of town (raised ones too) by the node they end at. */
  public readonly byNode = new Map<number, EdgeExit>();
  /** Those traffic may come back in by. */
  public readonly waysIn: EdgeExit[] = [];
  private nodes: readonly CityRoadNode[] = [];
  /** From `boundForExits`. */
  private bound = new Map<number, number[]>();
  private readFrom: CitySim['bake'] | null = null;
  /** Which exits are closed, worked out once a step at most. */
  private readonly closed = new Map<number, boolean>();
  private isClosed: (exit: EdgeExit) => boolean = () => false;

  /** Call once a step. `isClosed` says whether a car could not leave by an exit now. */
  public begin(city: CitySim, isClosed: (exit: EdgeExit) => boolean): void {
    this.isClosed = isClosed;
    this.closed.clear();
    if (this.readFrom === city.bake) return;
    this.readFrom = city.bake;
    this.byNode.clear();
    this.waysIn.length = 0;
    const { nodes } = city.roadGraph;
    this.nodes = nodes;
    for (const e of [...(city.bake?.edgeExits ?? []), ...(city.bake?.elevatedEdgeExits ?? [])]) {
      this.byNode.set(e.node, e);
      const out = nodes[e.node]?.trafficOut;
      if (!out || out.includes(e.inner)) this.waysIn.push(e);
    }
    this.bound = boundForExits(nodes, this.byNode.keys());
  }

  /** Whether the road from `from` to `to` only leads to the closed end of a road out of town. */
  public leadsToClosed(from: number, to: number): boolean {
    const ends = this.bound.get(roadKey(this.nodes, from, to));
    return ends !== undefined && ends.every((id) => this.closedNow(id));
  }

  private closedNow(id: number): boolean {
    let closed = this.closed.get(id);
    if (closed === undefined) {
      closed = this.isClosed(this.byNode.get(id)!);
      this.closed.set(id, closed);
    }
    return closed;
  }
}

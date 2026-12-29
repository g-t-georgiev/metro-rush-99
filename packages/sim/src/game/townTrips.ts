import { type CityRoadGraph, type CityRoadNode } from './cityBake';
import { isPatrolNode, isTrafficNode, trafficWays } from './oneWay';
import { NearestFirst } from './roadField';

/*
 * Where people in the city drive to: a few dozen places spread over it, some
 * of them roads out of town. For each one it is worked out once how far it is
 * by road, the way traffic may drive, from every junction; a driver on the way
 * there then only compares numbers.
 */

/** How far it is to one place from every junction. Worked out bit by bit. */
class WayThere {
  private readonly m: Float64Array;
  private readonly heap = new NearestFirst();
  public ready = false;

  constructor(
    private readonly nodes: readonly CityRoadNode[],
    /** The junctions traffic may come from, by junction. */
    private readonly into: readonly (readonly number[])[],
    place: number,
  ) {
    this.m = new Float64Array(nodes.length).fill(Infinity);
    this.m[place] = 0;
    this.heap.push(place, 0);
  }

  /** Goes on for `count` junctions; returns how many of them it did not need. */
  public work(count: number): number {
    for (; count > 0; count--) {
      const at = this.heap.pop();
      if (!at) {
        this.ready = true;
        break;
      }
      if (at.m > this.m[at.id]) continue;
      const to = this.nodes[at.id];
      for (const id of this.into[at.id]) {
        const m = at.m + Math.hypot(this.nodes[id].x - to.x, this.nodes[id].z - to.z);
        if (m >= this.m[id]) continue;
        this.m[id] = m;
        this.heap.push(id, m);
      }
    }
    return count;
  }

  public from(node: number): number {
    return this.m[node];
  }
}

export interface TripRules {
  /** Junctions in town that people drive to, and roads out of it. */
  places: number;
  exits: number;
  /** Junctions looked at per step while the distances are worked out. */
  perStep: number;
}

/** Junctions a place in town has at least this many ways to. */
const PLACE_WAYS = 3;

/** `count` of `from`, each as far from those before it as can be. */
function spreadOut(nodes: readonly CityRoadNode[], from: readonly number[], count: number): number[] {
  const left = from.map((id) => ({ id, d2: Infinity }));
  const picked: number[] = [];
  let next = left[0];
  while (next && picked.length < count) {
    picked.push(next.id);
    const { x, z } = nodes[next.id];
    next = undefined!;
    for (const p of left) {
      p.d2 = Math.min(p.d2, (nodes[p.id].x - x) ** 2 + (nodes[p.id].z - z) ** 2);
      if (p.d2 > 0 && (!next || p.d2 > next.d2)) next = p;
    }
  }
  return picked;
}

export class TownTrips {
  /** Junctions to drive to. */
  public readonly places: readonly number[];
  private readonly ways: WayThere[];
  private readyCount = 0;

  constructor(
    private readonly graph: CityRoadGraph,
    exits: Iterable<number>,
    private readonly rules: TripRules,
  ) {
    const { nodes } = graph;
    const into: number[][] = nodes.map(() => []);
    for (const n of nodes) if (isTrafficNode(n)) for (const to of trafficWays(n)) into[to]?.push(n.id);
    // Where patrols go is where one can get to without leaving town.
    const inTown = nodes.filter((n) => n.neighbors.length >= PLACE_WAYS && (n.y ?? 0) < 0.3 && isTrafficNode(n) && isPatrolNode(n)).map((n) => n.id);
    const out = [...exits].filter((id) => into[id]?.length > 0);
    this.places = [...spreadOut(nodes, inTown, rules.places), ...spreadOut(nodes, out, rules.exits)];
    this.ways = this.places.map((id) => new WayThere(nodes, into, id));
  }

  /** Call once a step: works the distances out a little at a time. */
  public step(): void {
    let left = this.rules.perStep;
    while (left > 0 && this.readyCount < this.ways.length) {
      const way = this.ways[this.readyCount];
      left = way.work(left);
      if (way.ready) this.readyCount++;
    }
  }

  /** How many places there are to go to: none until all are worked out, or everybody would make for the first ones. */
  public get open(): number {
    return this.readyCount === this.ways.length ? this.readyCount : 0;
  }

  /** By road from a junction to a place (its number in `places`), m; Infinity where no way leads there. */
  public from(node: number, place: number): number {
    return this.ways[place]?.from(node) ?? Infinity;
  }

  /** By road to the place for someone at `at` who goes on to `to`. */
  public via(at: number, to: number, place: number): number {
    const { nodes } = this.graph;
    return Math.hypot(nodes[to].x - nodes[at].x, nodes[to].z - nodes[at].z) + this.from(to, place);
  }
}

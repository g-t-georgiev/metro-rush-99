import type { CityRoadGraph } from './cityBake';
import { RoadField, roadsAt } from './roadField';

/** The first `count` gates, as a set: bit i stands for gate i. */
export const firstGates = (count: number): number => 2 ** count - 1;

/**
 * A course whose gates may be passed in any order, the last one (the finish)
 * after all others. How far a racer has got is told by the shortest road still
 * to drive through the gates they have left: so racers who took different
 * gates can be compared.
 */
export class OpenOrder {
  private readonly fields: readonly RoadField[];
  /** Metres by road from gate i to gate j. */
  private readonly between: readonly (readonly number[])[];
  /** From gate i on, by the set of gates passed once there; worked out when asked for. */
  private readonly rest = new Map<number, number>();
  private readonly finish: number;
  /** From the start by its road to the first gate listed, and on by the shortest order. */
  public readonly lengthM: number;

  constructor(
    private readonly graph: CityRoadGraph | null,
    gates: ReadonlyArray<{ x: number; z: number }>,
    firstLegM: number,
  ) {
    this.finish = gates.length - 1;
    this.fields = gates.map((g) => new RoadField(graph, g.x, g.z));
    this.between = gates.map((g) => this.toGates(g.x, g.z));
    this.lengthM = firstLegM + this.restFrom(0, 1);
  }

  /** Whether gate i counts now for someone who passed `taken`. */
  public isOpen(taken: number, i: number): boolean {
    return i === this.finish ? taken === firstGates(this.finish) : i >= 0 && i < this.finish && (taken & (1 << i)) === 0;
  }

  /** The gates that count now. */
  public open(taken: number): number[] {
    return this.fields.map((_, i) => i).filter((i) => this.isOpen(taken, i));
  }

  /** Metres to the finish from (x, z) by the shortest order of the gates left. */
  public remaining(taken: number, x: number, z: number, y?: number): number {
    if (taken === firstGates(this.finish + 1)) return 0;
    // Nobody knows where they are: at the best placed of the gates they passed.
    const at = Number.isFinite(x) ? [this.toGates(x, z, y)] : this.between.filter((_, i) => (taken & (1 << i)) !== 0);
    let least = Infinity;
    for (const i of this.open(taken)) for (const to of at) least = Math.min(least, to[i] + this.restFrom(i, taken | (1 << i)));
    return least;
  }

  /** The open gate to point at: the nearest by road, but no other than `current` until it is `share` of the way to that one. */
  public nearest(taken: number, current: number, share: number, x: number, z: number, y?: number): number {
    const to = this.toGates(x, z, y);
    const open = this.open(taken);
    const best = open.reduce((a, b) => (to[b] < to[a] ? b : a), open[0] ?? -1);
    return this.isOpen(taken, current) && to[best] > to[current] * share ? current : best;
  }

  private toGates(x: number, z: number, y?: number): number[] {
    const roads = this.graph ? roadsAt(this.graph, x, z, y) : [];
    return this.fields.map((f) => f.from(x, z, roads));
  }

  private restFrom(i: number, taken: number): number {
    if (i === this.finish) return 0;
    const key = taken * this.fields.length + i;
    let m = this.rest.get(key);
    if (m === undefined) {
      m = Math.min(...this.open(taken).map((j) => this.between[i][j] + this.restFrom(j, taken | (1 << j))));
      this.rest.set(key, m);
    }
    return m;
  }
}

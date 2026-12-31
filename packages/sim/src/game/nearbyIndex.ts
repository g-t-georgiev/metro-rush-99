import { cellKey } from '../engine/cellKey';

const CELL_M = 24;
const NONE: readonly never[] = [];

/**
 * Moving things, filed again every step, for many askers who each care only
 * about what is close. `near` gives everything within `reachM` of a point (and
 * some further), in the order it was added. Clearing keeps the lists,
 * so a step allocates nothing once warm.
 */
export class NearbyIndex<T> {
  public static readonly REACH_M = CELL_M;
  private readonly cells = new Map<number, T[]>();
  private readonly used: T[][] = [];

  /** `reachM`: up to `CELL_M`; the less, the quicker to file. */
  constructor(private readonly reachM = CELL_M) {}

  public clear(): void {
    // Taken out one by one: setting the length to 0 is a slow call in the browsers, and a cell holds only a few.
    for (const cell of this.used) while (cell.length > 0) cell.pop();
    this.used.length = 0;
  }

  /** `r`: how far this one matters, if that is less. */
  public add(x: number, z: number, item: T, r = this.reachM): void {
    const [i1, j1] = [Math.floor((x + r) / CELL_M), Math.floor((z + r) / CELL_M)];
    // Filed in every cell it is near to, so asking is one lookup.
    for (let i = Math.floor((x - r) / CELL_M); i <= i1; i++) {
      for (let j = Math.floor((z - r) / CELL_M); j <= j1; j++) {
        const k = cellKey(i, j);
        let cell = this.cells.get(k);
        if (!cell) this.cells.set(k, (cell = []));
        if (cell.length === 0) this.used.push(cell);
        cell.push(item);
      }
    }
  }

  public near(x: number, z: number): readonly T[] {
    return this.cells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M))) ?? NONE;
  }
}

const CELL_M = 24;
const NONE: readonly never[] = [];
const keyOf = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);

/**
 * Moving things, filed again every step, for many askers who each care only
 * about what is close. `near` gives everything within `CELL_M` of a point (and
 * some a little further), in the order it was added. Clearing keeps the lists,
 * so a step allocates nothing once warm.
 */
export class NearbyIndex<T> {
  public static readonly REACH_M = CELL_M;
  private readonly cells = new Map<number, T[]>();
  private readonly used: T[][] = [];

  public clear(): void {
    for (const cell of this.used) cell.length = 0;
    this.used.length = 0;
  }

  public add(x: number, z: number, item: T): void {
    const ci = Math.floor(x / CELL_M);
    const cj = Math.floor(z / CELL_M);
    // Filed in the cells around it too, so asking is one lookup.
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        const k = keyOf(i, j);
        let cell = this.cells.get(k);
        if (!cell) this.cells.set(k, (cell = []));
        if (cell.length === 0) this.used.push(cell);
        cell.push(item);
      }
    }
  }

  public near(x: number, z: number): readonly T[] {
    return this.cells.get(keyOf(Math.floor(x / CELL_M), Math.floor(z / CELL_M))) ?? NONE;
  }
}

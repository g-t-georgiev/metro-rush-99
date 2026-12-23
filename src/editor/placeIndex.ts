const CELL_M = 48;

/** The space a thing takes up on the plan, metres. */
export interface PlanBounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/**
 * Finds the things near a place without looking at every one in the city.
 * It only narrows the search: whoever asks still makes the exact test. What
 * it finds comes in the order it was given, so "the first road that…" is the
 * same one a pass over the whole list would find.
 */
export class PlaceIndex<T> {
  private readonly cells = new Map<number, number[]>();
  private readonly bounds: PlanBounds[];

  constructor(
    private readonly items: readonly T[],
    boundsOf: (item: T) => PlanBounds,
  ) {
    this.bounds = items.map(boundsOf);
    this.bounds.forEach((b, i) =>
      eachCell(b, (key) => {
        const cell = this.cells.get(key);
        if (cell) cell.push(i);
        else this.cells.set(key, [i]);
      }),
    );
  }

  /** The things whose bounds touch the area; `after` leaves out that place in the list and all before it. */
  public near(area: PlanBounds, after = -1): T[] {
    const found = new Set<number>();
    eachCell(area, (key) => {
      for (const i of this.cells.get(key) ?? []) {
        const b = this.bounds[i];
        if (i > after && b.minX <= area.maxX && b.maxX >= area.minX && b.minZ <= area.maxZ && b.maxZ >= area.minZ) found.add(i);
      }
    });
    return [...found].sort((a, b) => a - b).map((i) => this.items[i]);
  }
}

/** Bounds of the line from a to b, `pad` metres wider all round. */
export function lineBounds(ax: number, az: number, bx: number, bz: number, pad = 0): PlanBounds {
  return { minX: Math.min(ax, bx) - pad, minZ: Math.min(az, bz) - pad, maxX: Math.max(ax, bx) + pad, maxZ: Math.max(az, bz) + pad };
}

function eachCell(b: PlanBounds, visit: (key: number) => void): void {
  for (let i = Math.floor(b.minX / CELL_M); i <= Math.floor(b.maxX / CELL_M); i++) {
    for (let j = Math.floor(b.minZ / CELL_M); j <= Math.floor(b.maxZ / CELL_M); j++) visit((i + 32768) * 65536 + (j + 32768));
  }
}

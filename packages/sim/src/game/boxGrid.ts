import { cellKey } from '../engine/cellKey';
import type { StaticBoxCollider } from '../engine/physics';

const DEFAULT_CELL_M = 48;

/** Finds the boxes that may cover a point, turned ones included, without looking at every box in the city. */
export class BoxGrid {
  private readonly cells = new Map<number, StaticBoxCollider[]>();

  /** `padM` is how far outside a box a point may still count; smaller cells suit many small boxes asked about often. */
  constructor(boxes: Iterable<StaticBoxCollider>, padM = 0, private readonly cellM = DEFAULT_CELL_M) {
    for (const b of boxes) {
      let { minX, maxX, minZ, maxZ } = { minX: b.min.x, maxX: b.max.x, minZ: b.min.z, maxZ: b.max.z };
      if (b.turn) {
        // Wherever it is turned to, it stays this near the point it turns about.
        const { cx, cz } = b.turn;
        const reach = Math.hypot(Math.max(Math.abs(minX - cx), Math.abs(maxX - cx)), Math.max(Math.abs(minZ - cz), Math.abs(maxZ - cz)));
        [minX, maxX, minZ, maxZ] = [cx - reach, cx + reach, cz - reach, cz + reach];
      }
      // Room for a pad that is measured in the turned box's own directions.
      const pad = padM * Math.SQRT2 + 0.01;
      for (let i = Math.floor((minX - pad) / cellM); i <= Math.floor((maxX + pad) / cellM); i++) {
        for (let j = Math.floor((minZ - pad) / cellM); j <= Math.floor((maxZ + pad) / cellM); j++) {
          const k = cellKey(i, j);
          const cell = this.cells.get(k);
          if (cell) cell.push(b);
          else this.cells.set(k, [b]);
        }
      }
    }
  }

  public near(x: number, z: number): readonly StaticBoxCollider[] {
    return this.cells.get(cellKey(Math.floor(x / this.cellM), Math.floor(z / this.cellM))) ?? NONE;
  }
}

const NONE: readonly StaticBoxCollider[] = [];

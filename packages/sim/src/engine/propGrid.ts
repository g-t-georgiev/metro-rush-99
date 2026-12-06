import type { DynamicPropBody } from './physics';

/**
 * Uniform hash grid over the dynamic props, rebuilt once per fixed step after
 * the props move. Lets the player car and every AI body test only the props
 * around them instead of all of them. Rebuilding reuses its arrays, so a step
 * allocates nothing once the grid has warmed up.
 */
export class PropGrid {
  private readonly cells = new Map<number, DynamicPropBody[]>();
  private readonly used: DynamicPropBody[][] = [];

  constructor(
    public readonly props: DynamicPropBody[],
    private readonly cellSize = 8,
  ) {
    this.rebuild();
  }

  private key(cx: number, cz: number): number {
    // Cells span about ±32k per axis; plenty for a city a few hundred metres wide.
    return (cx + 32768) * 65536 + (cz + 32768);
  }

  public rebuild(): void {
    for (let i = 0; i < this.used.length; i++) this.used[i].length = 0;
    this.used.length = 0;
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      const k = this.key(Math.floor(p.position.x / this.cellSize), Math.floor(p.position.z / this.cellSize));
      let cell = this.cells.get(k);
      if (!cell) {
        cell = [];
        this.cells.set(k, cell);
      }
      if (cell.length === 0) this.used.push(cell);
      cell.push(p);
    }
  }

  /** Props whose cell overlaps the square around (x, z) of half-size `radius`. Fills and returns `out`. */
  public query(x: number, z: number, radius: number, out: DynamicPropBody[]): DynamicPropBody[] {
    out.length = 0;
    const s = this.cellSize;
    const minX = Math.floor((x - radius) / s);
    const maxX = Math.floor((x + radius) / s);
    const minZ = Math.floor((z - radius) / s);
    const maxZ = Math.floor((z + radius) / s);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cz = minZ; cz <= maxZ; cz++) {
        const cell = this.cells.get(this.key(cx, cz));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) out.push(cell[i]);
      }
    }
    return out;
  }
}

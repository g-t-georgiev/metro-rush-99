import type { PackedWalls } from './packedWalls';
import { type GridCell, SpatialHashGrid } from './physics';

/**
 * The grid over a city's packed walls. A square is opened when somebody asks for
 * it, and the ones nobody asked for of late are let go. That is only a store: what
 * a question is answered with never depends on what is open. Walls put in later
 * (`insert`) stay as they are and come after the city's own.
 */
export class WallGrid extends SpatialHashGrid {
  /** Squares asked for since the last change of the two, and those asked for in the time before. */
  private open = new Map<number, GridCell>();
  private before = new Map<number, GridCell>();
  /** How many squares were opened so far. */
  public opened = 0;

  constructor(private readonly walls: PackedWalls, private readonly mostOpen: number) {
    super(walls.cellSize);
    this.firstId = walls.count;
  }

  public get openCells(): number {
    return this.open.size + this.before.size;
  }

  protected override cell(ix: number, iz: number, key: number): GridCell | undefined {
    return this.open.get(key) ?? this.fetch(ix, iz, key);
  }

  protected override changed(): void {
    super.changed();
    this.open.clear();
    this.before.clear();
  }

  private fetch(ix: number, iz: number, key: number): GridCell {
    if (this.open.size * 2 >= this.mostOpen) {
      this.before = this.open;
      this.open = new Map();
      // What `near` has put together would keep the old ones.
      super.changed();
    }
    let cell = this.before.get(key);
    if (cell) this.before.delete(key);
    else {
      cell = { walls: [], ids: [] };
      this.walls.openCell(ix, iz, cell.walls, cell.ids);
      const added = super.cell(ix, iz, key);
      if (added) {
        cell.walls.push(...added.walls);
        cell.ids.push(...added.ids);
      }
      this.opened++;
    }
    this.open.set(key, cell);
    return cell;
  }
}

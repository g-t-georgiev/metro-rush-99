import { OpenSquares } from './openSquares';
import type { PackedWalls } from './packedWalls';
import { type GridCell, SpatialHashGrid } from './physics';

/**
 * The grid over a city's packed walls: it opens a square when somebody asks for
 * it (`OpenSquares`). What a question is answered with never depends on what is
 * open. Walls put in later (`insert`) stay as they are and come after the city's
 * own.
 */
export class WallGrid extends SpatialHashGrid {
  private readonly open: OpenSquares<GridCell>;
  /** How many squares were opened so far. */
  public opened = 0;

  constructor(private readonly walls: PackedWalls, mostOpen: number) {
    super(walls.cellSize);
    this.firstId = walls.count;
    // What `near` has put together would keep the ones let go.
    this.open = new OpenSquares(mostOpen, () => super.changed());
  }

  public get openCells(): number {
    return this.open.size;
  }

  protected override cell(ix: number, iz: number, key: number): GridCell | undefined {
    return this.open.get(key) ?? this.openCell(ix, iz, key);
  }

  protected override changed(): void {
    super.changed();
    this.open.clear();
  }

  private openCell(ix: number, iz: number, key: number): GridCell | undefined {
    const added = super.cell(ix, iz, key);
    const cell = this.walls.openCell(ix, iz);
    if (!cell) return added;
    if (added) {
      cell.walls.push(...added.walls);
      cell.ids.push(...added.ids);
    }
    this.opened++;
    this.open.set(key, cell);
    return cell;
  }
}

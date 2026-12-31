import { SpatialHashGrid, type StaticCollider } from './physics';

/** Everything of a kind of wall but its numbers: one wall of that kind, as a pattern. */
type Pattern = StaticCollider;

/** Writes the numbers of `value` to `numbers`, in order, and the rest of it to `rest`. */
function takeApart(value: unknown, numbers: number[], rest: string[]): void {
  if (typeof value === 'number') {
    numbers.push(value);
    rest.push('#');
  } else if (Array.isArray(value)) {
    rest.push('[');
    for (const v of value) takeApart(v, numbers, rest);
    rest.push(']');
  } else if (value !== null && typeof value === 'object') {
    rest.push('{');
    for (const [key, v] of Object.entries(value)) {
      rest.push(key);
      takeApart(v, numbers, rest);
    }
    rest.push('}');
  } else rest.push(`${typeof value} ${String(value)}`);
}

/**
 * All walls of a city as plain numbers, square by square of the grid that asks
 * for them. Nothing in it changes, so that all rooms of a server share one.
 * `openCell` makes the walls of one square, just as they were put in and in the
 * same order. Those that move are kept as they are.
 */
export class PackedWalls {
  private readonly patterns: Pattern[] = [];
  private readonly patternOf: Uint32Array;
  /** Where each wall's numbers begin in `numbers`. */
  private readonly startOf: Uint32Array;
  private readonly numbers: Float64Array;
  private readonly moving = new Map<number, StaticCollider>();
  /** The squares, row by row: where each one's walls begin in `inCells`. */
  private readonly cellStarts: Uint32Array;
  private readonly inCells: Uint32Array;
  private readonly left: number;
  private readonly top: number;
  private readonly across: number;
  private readonly down: number;
  private at = 0;

  constructor(walls: readonly StaticCollider[], moving: ReadonlySet<StaticCollider>, public readonly cellSize: number) {
    this.patternOf = new Uint32Array(walls.length);
    this.startOf = new Uint32Array(walls.length);
    const known = new Map<string, number>();
    const numbers: number[] = [];
    walls.forEach((wall, i) => {
      if (moving.has(wall)) {
        this.moving.set(i, wall);
        return;
      }
      const rest: string[] = [];
      this.startOf[i] = numbers.length;
      takeApart(wall, numbers, rest);
      const key = rest.join('\n');
      let pattern = known.get(key);
      if (pattern === undefined) known.set(key, (pattern = this.patterns.push(structuredClone(wall)) - 1));
      this.patternOf[i] = pattern;
    });
    this.numbers = Float64Array.from(numbers);

    const cells = walls.map((wall) => SpatialHashGrid.cellsOf(wall, cellSize));
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const c of cells) {
      left = Math.min(left, c.ix0);
      top = Math.min(top, c.iz0);
      right = Math.max(right, c.ix1);
      bottom = Math.max(bottom, c.iz1);
    }
    [this.left, this.top] = walls.length > 0 ? [left, top] : [0, 0];
    [this.across, this.down] = walls.length > 0 ? [right - left + 1, bottom - top + 1] : [0, 0];
    const eachCell = (look: (cell: number, wall: number) => void): void =>
      cells.forEach((c, wall) => {
        for (let ix = c.ix0; ix <= c.ix1; ix++) for (let iz = c.iz0; iz <= c.iz1; iz++) look((ix - this.left) * this.down + iz - this.top, wall);
      });
    this.cellStarts = new Uint32Array(this.across * this.down + 1);
    eachCell((cell) => this.cellStarts[cell + 1]++);
    for (let i = 1; i < this.cellStarts.length; i++) this.cellStarts[i] += this.cellStarts[i - 1];
    this.inCells = new Uint32Array(this.cellStarts[this.cellStarts.length - 1]);
    const next = this.cellStarts.slice();
    eachCell((cell, wall) => (this.inCells[next[cell]++] = wall));
  }

  public get count(): number {
    return this.patternOf.length;
  }

  /** The room it takes, bytes. */
  public get bytes(): number {
    return [this.patternOf, this.startOf, this.numbers, this.cellStarts, this.inCells].reduce((sum, a) => sum + a.byteLength, 0);
  }

  /** Every wall, in the order they were put in. All of them are made anew, so ask once. */
  public list(): StaticCollider[] {
    return Array.from({ length: this.count }, (_, i) => this.open(i));
  }

  /** Adds the walls of a square to `walls`, and their numbers to `ids`. */
  public openCell(ix: number, iz: number, walls: StaticCollider[], ids: number[]): void {
    const [x, z] = [ix - this.left, iz - this.top];
    if (x < 0 || z < 0 || x >= this.across || z >= this.down) return;
    const cell = x * this.down + z;
    for (let i = this.cellStarts[cell]; i < this.cellStarts[cell + 1]; i++) {
      walls.push(this.open(this.inCells[i]));
      ids.push(this.inCells[i]);
    }
  }

  private open(wall: number): StaticCollider {
    const moving = this.moving.get(wall);
    if (moving) return moving;
    this.at = this.startOf[wall];
    return this.fill(this.patterns[this.patternOf[wall]]) as StaticCollider;
  }

  /** A copy of `pattern` with the numbers from `at` on. */
  private fill(pattern: unknown): unknown {
    if (typeof pattern === 'number') return this.numbers[this.at++];
    if (Array.isArray(pattern)) return pattern.map((v) => this.fill(v));
    if (pattern === null || typeof pattern !== 'object') return pattern;
    const out: Record<string, unknown> = {};
    for (const key in pattern) out[key] = this.fill((pattern as Record<string, unknown>)[key]);
    return out;
  }
}

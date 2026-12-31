import { runSteps, type Steps } from './steps';
import { type GridCell, SpatialHashGrid, type StaticCollider } from './physics';
import { SquareLists } from './squareLists';

/** Everything of a kind of wall but its numbers: one wall of that kind, as a pattern. */
type Pattern = StaticCollider;

/** Packing pauses after so many walls. */
const AT_A_TIME = 4000;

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
  private numbers = new Float64Array(0);
  private readonly moving = new Map<number, StaticCollider>();
  private squares = new SquareLists(() => {});
  private at = 0;

  private constructor(count: number, public readonly cellSize: number) {
    this.patternOf = new Uint32Array(count);
    this.startOf = new Uint32Array(count);
  }

  /** Packs `walls`; those in `moving` stay the very objects they are. `cellSize` is that of the squares, m. */
  public static of(walls: readonly StaticCollider[], moving: ReadonlySet<StaticCollider>, cellSize: number): PackedWalls {
    return runSteps(PackedWalls.steps(walls, moving, cellSize, ''));
  }

  /** The same with breaks, as a stretch at the end of the loading part `part`: from `from` on. */
  public static *steps(walls: readonly StaticCollider[], moving: ReadonlySet<StaticCollider>, cellSize: number, part: string, from = 0): Steps<PackedWalls> {
    const packed = new PackedWalls(walls.length, cellSize);
    const known = new Map<string, number>();
    const numbers: number[] = [];
    for (let i = 0; i < walls.length; i++) {
      if (i % AT_A_TIME === AT_A_TIME - 1) yield { part, done: from + (1 - from) * 0.8 * (i / walls.length) };
      packed.take(i, walls[i], moving.has(walls[i]), known, numbers);
    }
    packed.numbers = Float64Array.from(numbers);
    yield { part, done: from + (1 - from) * 0.8 };
    packed.squares = new SquareLists((put) =>
      walls.forEach((wall, i) => {
        const { ix0, ix1, iz0, iz1 } = SpatialHashGrid.cellsOf(wall, cellSize);
        for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) put(ix, iz, i);
      }),
    );
    return packed;
  }

  private take(i: number, wall: StaticCollider, moves: boolean, known: Map<string, number>, numbers: number[]): void {
    if (moves) {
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
  }

  public get count(): number {
    return this.patternOf.length;
  }

  /** The room it takes, bytes. */
  public get bytes(): number {
    return [this.patternOf, this.startOf, this.numbers].reduce((sum, a) => sum + a.byteLength, this.squares.bytes);
  }

  /** Every wall, in the order they were put in. All of them are made anew, so ask once. */
  public list(): StaticCollider[] {
    return Array.from({ length: this.count }, (_, i) => this.open(i));
  }

  /** The walls of a square, made anew, with their numbers; null for one that has none. */
  public openCell(ix: number, iz: number): GridCell | null {
    const ids = this.squares.of(ix, iz);
    return ids && { walls: Array.from(ids, (i) => this.open(i)), ids: Array.from(ids) };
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

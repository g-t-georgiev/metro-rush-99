/** Says that an item is in a square. */
export type PutInSquare = (ix: number, iz: number, item: number) => void;

/**
 * Which items are in which square of a grid, as plain numbers: a list for each
 * square, in the order they were put in.
 */
export class SquareLists {
  private readonly left: number;
  private readonly top: number;
  private readonly across: number;
  private readonly down: number;
  /** The squares, column by column: where each one's list begins in `items`. */
  private readonly starts: Uint32Array;
  private readonly items: Uint32Array;

  /** `fill` puts every item in all its squares. */
  constructor(fill: (put: PutInSquare) => void) {
    const [xs, zs, all]: number[][] = [[], [], []];
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    fill((ix, iz, item) => {
      xs.push(ix);
      zs.push(iz);
      all.push(item);
      left = Math.min(left, ix);
      top = Math.min(top, iz);
      right = Math.max(right, ix);
      bottom = Math.max(bottom, iz);
    });
    const none = all.length === 0;
    [this.left, this.top, this.across, this.down] = none ? [0, 0, 0, 0] : [left, top, right - left + 1, bottom - top + 1];
    const square = (i: number): number => (xs[i] - this.left) * this.down + zs[i] - this.top;
    this.starts = new Uint32Array(this.across * this.down + 1);
    for (let i = 0; i < all.length; i++) this.starts[square(i) + 1]++;
    for (let i = 1; i < this.starts.length; i++) this.starts[i] += this.starts[i - 1];
    this.items = new Uint32Array(all.length);
    const next = this.starts.slice();
    for (let i = 0; i < all.length; i++) this.items[next[square(i)]++] = all[i];
  }

  /** The room it takes, bytes. */
  public get bytes(): number {
    return this.starts.byteLength + this.items.byteLength;
  }

  /** The items of a square, only to be read; null for one that has none. */
  public of(ix: number, iz: number): Uint32Array | null {
    const [x, z] = [ix - this.left, iz - this.top];
    if (x < 0 || z < 0 || x >= this.across || z >= this.down) return null;
    const square = x * this.down + z;
    const [from, to] = [this.starts[square], this.starts[square + 1]];
    return from === to ? null : this.items.subarray(from, to);
  }
}

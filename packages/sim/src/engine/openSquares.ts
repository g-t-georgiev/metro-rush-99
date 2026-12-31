/**
 * What squares hold, ready to use, for those asked for of late. There are never
 * more than `most`: once half of that many are new, the ones not asked for since
 * the last time are let go. That is only a store. Whoever uses it can make a
 * square again at any time, and it has to come out the same.
 */
export class OpenSquares<T> {
  /** Those asked for since the last change of the two, and those asked for in the time before. */
  private now = new Map<number, T>();
  private before = new Map<number, T>();

  /** `letGo` is told when some were dropped. */
  constructor(private readonly most: number, private readonly letGo?: () => void) {}

  public get size(): number {
    return this.now.size + this.before.size;
  }

  public clear(): void {
    this.now.clear();
    this.before.clear();
  }

  public get(key: number): T | undefined {
    return this.now.get(key) ?? this.fromBefore(key);
  }

  public set(key: number, square: T): void {
    if (this.now.size * 2 >= this.most) {
      this.before = this.now;
      this.now = new Map();
      this.letGo?.();
    }
    this.now.set(key, square);
  }

  private fromBefore(key: number): T | undefined {
    const square = this.before.get(key);
    if (square === undefined) return undefined;
    this.before.delete(key);
    this.set(key, square);
    return square;
  }
}

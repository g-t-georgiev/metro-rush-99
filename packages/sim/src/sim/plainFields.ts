/** Stands for a field that is no plain value. */
const NOT_PLAIN = Symbol('not plain');

const isPlain = (v: unknown): boolean => v === null || (typeof v !== 'object' && typeof v !== 'function');

/**
 * Keeps and puts back the plain fields (numbers, flags, words, null) of
 * objects made by one class, so that a field added to it later is kept too.
 * Lists and objects in it are left alone; whoever uses this sees to those.
 */
export class PlainFields {
  private keys: readonly string[] | null = null;

  constructor(private readonly except: readonly string[] = []) {}

  /** Writes them into `row`, which is reused. */
  public keep(from: object, row: unknown[]): void {
    this.keys ??= Object.keys(from).filter((k) => !this.except.includes(k));
    for (let i = 0; i < this.keys.length; i++) {
      const v = (from as Record<string, unknown>)[this.keys[i]];
      row[i] = isPlain(v) ? v : NOT_PLAIN;
    }
  }

  /** How many there are. */
  public get count(): number {
    return this.keys?.length ?? 0;
  }

  /** Hands them on one by one, in the order that `putBack` takes them in. */
  public each(from: object, put: (value: unknown) => void): void {
    this.keys ??= Object.keys(from).filter((k) => !this.except.includes(k));
    for (const key of this.keys) {
      const v = (from as Record<string, unknown>)[key];
      put(isPlain(v) ? v : NOT_PLAIN);
    }
  }

  /** Puts back the fields that `row` holds from `at` on. */
  public putBack(to: object, row: readonly unknown[], at = 0): void {
    if (!this.keys) return;
    const fields = to as Record<string, unknown>;
    for (let i = 0; i < this.keys.length; i++) {
      if (row[at + i] !== NOT_PLAIN && isPlain(fields[this.keys[i]])) fields[this.keys[i]] = row[at + i];
    }
  }
}

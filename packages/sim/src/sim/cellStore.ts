/** How many values one block holds. */
const BLOCK_CELLS = 8;
/** Room is made for so many blocks at once, so that driving allocates next to nothing. */
const BLOCKS_AT_ONCE = 2048;
/** What stands in the place of a word (null, a flag, a text) for a number. */
const NUMBER = 0;
/** With so many different words it is time to start over. */
const MOST_WORDS = 60_000;

/** One stretch of room for blocks: their numbers, and for each what word stands there instead. */
interface Room {
  numbers: Float64Array;
  /** The same bytes, to compare quickly and exactly. */
  bits: Int32Array;
  words: Uint16Array;
}

function makeRoom(blocks: number): Room {
  const numbers = new Float64Array(blocks * BLOCK_CELLS);
  return { numbers, bits: new Int32Array(numbers.buffer), words: new Uint16Array(blocks * BLOCK_CELLS) };
}

/**
 * Keeps many short rows of plain values (numbers, flags, texts, null) in little
 * room and gives them back exactly. A row is cut into blocks; a block that is
 * the same as at that place in an earlier row is shared with it. Rows are named
 * by the numbers of their blocks, which the owner holds and gives back.
 */
export class CellStore {
  private readonly rooms: Room[] = [];
  private readonly sharedBy: number[] = [];
  private readonly free: number[] = [];
  private readonly wordNumbers = new Map<unknown, number>();
  private readonly wordList: unknown[] = [undefined];
  private readonly draft: Room = makeRoom(64);
  private drafted = 0;

  /** The room it takes, bytes. */
  public get bytes(): number {
    return this.rooms.reduce((sum, { numbers, words }) => sum + numbers.byteLength + words.byteLength, 0);
  }

  /** How many blocks are in use. */
  public get used(): number {
    return this.sharedBy.length - this.free.length;
  }

  /** Whether it has met nearly as many different words as it can tell apart. */
  public get full(): boolean {
    return this.wordList.length > MOST_WORDS;
  }

  /** Forgets every row, and keeps the room. */
  public clear(): void {
    this.sharedBy.length = this.free.length = this.drafted = 0;
    this.wordNumbers.clear();
    this.wordList.length = 1;
  }

  /** Adds a value to the row being written. */
  public put(value: unknown): void {
    const { numbers, words } = this.draft;
    const isNumber = typeof value === 'number';
    numbers[this.drafted] = isNumber ? value : 0;
    words[this.drafted++] = isNumber ? NUMBER : this.wordNumber(value);
  }

  /** How many blocks the row being written takes. */
  public get blocks(): number {
    return Math.ceil(this.drafted / BLOCK_CELLS);
  }

  /** Ends the row: writes the numbers of its blocks to `row` from `at` on. `before` from `beforeAt` to `beforeEnd` is an earlier row to share with. */
  public keep(row: Int32Array, at: number, before: Int32Array, beforeAt: number, beforeEnd: number): void {
    const { draft, blocks } = this;
    draft.numbers.fill(0, this.drafted, blocks * BLOCK_CELLS);
    draft.words.fill(NUMBER, this.drafted, blocks * BLOCK_CELLS);
    for (let i = 0; i < blocks; i++) {
      const earlier = beforeAt + i < beforeEnd ? before[beforeAt + i] : -1;
      if (earlier >= 0 && this.isSame(i, earlier)) {
        this.sharedBy[earlier]++;
        row[at + i] = earlier;
      } else row[at + i] = this.write(i);
    }
    this.drafted = 0;
  }

  /** Gives a row back that nobody asks for any more. */
  public release(row: Int32Array, from: number, to: number): void {
    for (let i = from; i < to; i++) if (--this.sharedBy[row[i]] === 0) this.free.push(row[i]);
  }

  /** Writes the values of a row's blocks to `out`. */
  public read(row: Int32Array, from: number, to: number, out: unknown[]): void {
    let n = 0;
    for (let i = from; i < to; i++) {
      const { numbers, words } = this.rooms[Math.floor(row[i] / BLOCKS_AT_ONCE)];
      const cell = (row[i] % BLOCKS_AT_ONCE) * BLOCK_CELLS;
      for (let c = cell; c < cell + BLOCK_CELLS; c++) out[n++] = words[c] === NUMBER ? numbers[c] : this.wordList[words[c]];
    }
  }

  private wordNumber(word: unknown): number {
    let n = this.wordNumbers.get(word);
    if (n === undefined) {
      n = this.wordList.push(word) - 1;
      this.wordNumbers.set(word, n);
    }
    return n;
  }

  private isSame(drafted: number, block: number): boolean {
    const { bits, words } = this.rooms[Math.floor(block / BLOCKS_AT_ONCE)];
    const [a, b] = [drafted * BLOCK_CELLS, (block % BLOCKS_AT_ONCE) * BLOCK_CELLS];
    for (let c = 0; c < BLOCK_CELLS; c++) if (this.draft.words[a + c] !== words[b + c]) return false;
    for (let c = 0; c < BLOCK_CELLS * 2; c++) if (this.draft.bits[a * 2 + c] !== bits[b * 2 + c]) return false;
    return true;
  }

  private write(drafted: number): number {
    const block = this.free.pop() ?? this.sharedBy.push(0) - 1;
    this.sharedBy[block] = 1;
    const nth = Math.floor(block / BLOCKS_AT_ONCE);
    const { numbers, words } = (this.rooms[nth] ??= makeRoom(BLOCKS_AT_ONCE));
    const [a, b] = [drafted * BLOCK_CELLS, (block % BLOCKS_AT_ONCE) * BLOCK_CELLS];
    for (let c = 0; c < BLOCK_CELLS; c++) {
      numbers[b + c] = this.draft.numbers[a + c];
      words[b + c] = this.draft.words[a + c];
    }
    return block;
  }
}

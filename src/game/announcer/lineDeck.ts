/** Lines in a random order, each once before any comes again, and never the same one twice in a row. */
export class LineDeck {
  private left: string[] = [];
  private last: string | null = null;

  constructor(
    private readonly lines: readonly string[],
    private readonly random: () => number,
  ) {}

  public next(): string {
    if (this.left.length === 0) this.left = [...this.lines];
    const fresh = this.left.filter((line) => line !== this.last);
    const from = fresh.length > 0 ? fresh : this.left;
    const line = from[Math.min(from.length - 1, Math.floor(this.random() * from.length))];
    this.left.splice(this.left.indexOf(line), 1);
    this.last = line;
    return line;
  }
}

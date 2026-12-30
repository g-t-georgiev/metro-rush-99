/** A button's place, in the same pixels as the thumbs'. */
export type PedalRect = Readonly<{ x: number; y: number; w: number; h: number }>;

/** A thumb between the two buttons, or a little beside N2O, still means N2O. */
const NITRO_REACH = 1.15;

/**
 * Gas and N2O under one thumb. A thumb put on either gives gas until it is
 * lifted, wherever it slides, and nitro as long as it is on the N2O button.
 * The button first touched has the pointer to itself, so where a thumb is now
 * goes by its place.
 */
export class ThumbPedals {
  private nitroAt: PedalRect | null = null;
  /** Whether each thumb is on N2O, by pointer. */
  private readonly thumbs = new Map<number, boolean>();

  /** Where the N2O button is drawn. */
  public place(nitro: PedalRect): void {
    this.nitroAt = nitro;
  }

  public down(pointer: number, x: number, y: number): void {
    this.thumbs.set(pointer, this.isOnNitro(x, y));
  }

  public move(pointer: number, x: number, y: number): void {
    if (this.thumbs.has(pointer)) this.thumbs.set(pointer, this.isOnNitro(x, y));
  }

  /** Lifted, or taken away by the system. */
  public up(pointer: number): void {
    this.thumbs.delete(pointer);
  }

  public releaseAll(): void {
    this.thumbs.clear();
  }

  /** A thumb on the gas itself, or on its way. */
  public get gas(): boolean {
    for (const onNitro of this.thumbs.values()) if (!onNitro) return true;
    return false;
  }

  public get nitro(): boolean {
    for (const onNitro of this.thumbs.values()) if (onNitro) return true;
    return false;
  }

  private isOnNitro(x: number, y: number): boolean {
    const r = this.nitroAt;
    return r !== null && Math.hypot(x - (r.x + r.w / 2), y - (r.y + r.h / 2)) <= (r.w / 2) * NITRO_REACH;
  }
}

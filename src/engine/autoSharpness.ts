/** The numbers of `metro-rush/sharpness` that say when the drawing size changes. */
export interface SharpnessRules {
  shares: readonly number[];
  lookSec: number;
  startSec: number;
  settleSec: number;
  slowMs: number;
  fastMs: number;
  waitShare: number;
  roomShare: number;
  gain: number;
  calmSec: number;
  againSec: number;
  againTimes: number;
  sharperAgainSec: number;
  againMostSec: number;
}

/** One way to change, and how long it is left alone after it did not work out. */
class Attempt {
  private notBefore = 0;
  private pauseSec: number;

  constructor(
    private readonly firstSec: number,
    private readonly times: number,
    private readonly mostSec: number,
  ) {
    this.pauseSec = firstSec;
  }

  public allowed(now: number): boolean {
    return now >= this.notBefore;
  }

  public failed(now: number): void {
    this.notBefore = now + this.pauseSec;
    this.pauseSec = Math.min(this.pauseSec * this.times, this.mostSec);
  }

  public worked(): void {
    this.pauseSec = this.firstSec;
  }
}

/**
 * Finds the size to draw at. What a browser tells is how long a picture took
 * and how much of that were the game's own calculations; the rest is waiting,
 * for the graphics chip or for something that a smaller picture would not
 * help. So each change is a trial: one that does not cut the waiting is taken
 * back, and tried again after ever longer pauses. The first pause is short:
 * right after loading, or as the streets fill, a picture may get heavier during
 * the trial, which then looks as if it had not helped.
 */
export class AutoSharpness {
  private step = 0;
  private clock = 0;
  private settleTill = 0;
  private frames = 0;
  private tookMs = 0;
  private workedMs = 0;
  private calmSec = 0;
  private trial: { from: number; waitMs: number } | null = null;
  /** When it last got sharper by itself, s. */
  private sharperAt = -Infinity;
  private readonly smaller: Attempt;
  private readonly sharper: Attempt;
  /** The step it was at when no trial was on. */
  private proven = 0;

  constructor(private readonly rules: SharpnessRules) {
    this.smaller = new Attempt(rules.againSec, rules.againTimes, rules.againMostSec);
    this.sharper = new Attempt(rules.sharperAgainSec, 2, rules.againMostSec);
    this.settleTill = rules.startSec;
  }

  /** Goes on from the size that suited this device before; one it does not know is left out. */
  public startAt(share: number): void {
    const step = this.rules.shares.indexOf(share);
    if (step < 0) return;
    this.step = this.proven = step;
    this.trial = null;
    this.calmSec = 0;
    this.settleTill = this.clock + this.rules.startSec;
    this.forget();
  }

  /** The size that held up: not one that is still on trial. */
  public get provenShare(): number {
    return this.rules.shares[this.proven];
  }

  /** The share of the full width and height to draw at. */
  public get share(): number {
    return this.rules.shares[this.step];
  }

  /** A picture took `frameMs` from the one before, `workMs` of it the game's own calculations. True when `share` is another one now. */
  public frame(frameMs: number, workMs: number): boolean {
    this.clock += frameMs / 1000;
    if (this.clock < this.settleTill) return false;
    this.frames++;
    this.tookMs += frameMs;
    this.workedMs += Math.min(workMs, frameMs);
    if (this.tookMs < this.rules.lookSec * 1000) return false;
    const before = this.step;
    this.judge(this.tookMs / this.frames, (this.tookMs - this.workedMs) / this.frames, this.tookMs / 1000);
    this.forget();
    if (this.step === before) return false;
    this.settleTill = this.clock + this.rules.settleSec;
    return true;
  }

  /** What was seen until now says nothing any more (a menu, another city). */
  public forget(): void {
    this.frames = this.tookMs = this.workedMs = 0;
  }

  private judge(frameMs: number, waitMs: number, sec: number): void {
    const { rules, trial, clock } = this;
    const held = frameMs > rules.slowMs && waitMs >= frameMs * rules.waitShare;
    this.trial = null;
    if (trial) {
      const down = trial.from < this.step;
      const attempt = down ? this.smaller : this.sharper;
      if (down ? frameMs > rules.slowMs && waitMs > trial.waitMs * (1 - rules.gain) : held) {
        attempt.failed(clock);
        this.step = this.proven = trial.from;
        this.calmSec = 0;
        return;
      }
      if (down) attempt.worked();
    }
    this.proven = this.step;
    const room = frameMs <= rules.fastMs || waitMs <= frameMs * rules.roomShare;
    this.calmSec = room ? this.calmSec + sec : 0;
    if (held && this.step < rules.shares.length - 1 && this.smaller.allowed(clock)) this.change('smaller', waitMs);
    else if (this.step > 0 && this.calmSec >= rules.calmSec && this.sharper.allowed(clock)) this.change('sharper', waitMs);
  }

  private change(to: 'smaller' | 'sharper', waitMs: number): void {
    this.trial = { from: this.step, waitMs };
    this.calmSec = 0;
    if (to === 'sharper') {
      this.step--;
      this.sharperAt = this.clock;
      return;
    }
    this.step++;
    // Sharper only worked if it lasted: a device right at the limit would else go up and down all the time.
    if (this.clock - this.sharperAt < this.rules.againMostSec) this.sharper.failed(this.clock);
    else this.sharper.worked();
  }
}

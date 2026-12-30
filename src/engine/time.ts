export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.1;

/** The numbers of `metro-rush/catch-up`. */
export interface CatchUpRules {
  maxSteps: number;
  leastMs: number;
  timesUsual: number;
  learn: number;
}

export type FixedUpdateFn = (dt: number) => void;
export type RenderFn = (alpha: number, fps: number, frameDt: number) => void;

/**
 * How long a frame may step to catch up with the clock. A slow moment (the
 * first chase, code the browser has not compiled yet) would else be made up
 * for by six slow steps at once: a freeze, and the next frame late as well.
 * It goes by what a step usually takes, so a slow phone keeps full speed.
 */
export class CatchUpLimit {
  private usualMs: number | null = null;

  constructor(public readonly rules: CatchUpRules) {}

  /** How long a frame may step, ms. */
  public get allowedMs(): number {
    return Math.max(this.rules.leastMs, (this.usualMs ?? 0) * this.rules.maxSteps * this.rules.timesUsual);
  }

  public took(ms: number): void {
    // A single slow step says little about the usual one.
    this.usualMs = this.usualMs === null ? ms : this.usualMs + (Math.min(ms, this.usualMs * 2 + 1) - this.usualMs) * this.rules.learn;
  }
}

export class FixedTimestepLoop {
  private rafId: number | null = null;
  private lastTimeMs = 0;
  private accumulator = 0;
  private fpsTimer = 0;
  private frameCounter = 0;
  private currentFps = 60;
  private running = false;
  private paused = false;

  private readonly onFixedUpdate: FixedUpdateFn;
  private readonly onRender: RenderFn;

  private readonly limit: CatchUpLimit;
  /** False while others share the clock: the game may not run slower then. */
  private readonly mayRunSlower: () => boolean;

  constructor(onFixedUpdate: FixedUpdateFn, onRender: RenderFn, rules: CatchUpRules, mayRunSlower: () => boolean) {
    this.onFixedUpdate = onFixedUpdate;
    this.onRender = onRender;
    this.limit = new CatchUpLimit(rules);
    this.mayRunSlower = mayRunSlower;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTimeMs = performance.now();
    this.accumulator = 0;
    this.fpsTimer = 0;
    this.frameCounter = 0;
    this.rafId = requestAnimationFrame(this.tick);
  }

  /**
   * While paused the simulation is frozen but frames keep rendering, so the
   * world stays visible behind menus.
   */
  public setPaused(paused: boolean): void {
    this.paused = paused;
    this.accumulator = 0;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private readonly tick = (nowMs: number): void => {
    if (!this.running) return;

    const rawDt = (nowMs - this.lastTimeMs) / 1000;
    this.lastTimeMs = nowMs;
    const clampedDt = rawDt > MAX_FRAME_DT ? MAX_FRAME_DT : rawDt < 0 ? 0 : rawDt;

    if (!this.paused) {
      this.accumulator += clampedDt;
    }
    this.fpsTimer += clampedDt;
    this.frameCounter++;

    if (this.fpsTimer >= 0.5) {
      this.currentFps = Math.round(this.frameCounter / this.fpsTimer);
      this.fpsTimer = 0;
      this.frameCounter = 0;
    }

    const { maxSteps } = this.limit.rules;
    const from = performance.now();
    const until = this.mayRunSlower() ? from + this.limit.allowedMs : Infinity;
    let now = from;
    let substeps = 0;
    while (this.accumulator >= FIXED_DT && substeps < maxSteps && (substeps === 0 || now < until)) {
      this.onFixedUpdate(FIXED_DT);
      this.accumulator -= FIXED_DT;
      substeps++;
      const after = performance.now();
      this.limit.took(after - now);
      now = after;
    }

    if (substeps === maxSteps || this.accumulator >= FIXED_DT) {
      this.accumulator = 0;
    }

    const alpha = this.paused ? 1 : this.accumulator / FIXED_DT;
    this.onRender(alpha, this.currentFps, clampedDt);

    this.rafId = requestAnimationFrame(this.tick);
  };
}

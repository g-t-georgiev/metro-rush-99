export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.1;

export type FixedUpdateFn = (dt: number) => void;
export type RenderFn = (alpha: number, fps: number, frameDt: number) => void;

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

  constructor(onFixedUpdate: FixedUpdateFn, onRender: RenderFn) {
    this.onFixedUpdate = onFixedUpdate;
    this.onRender = onRender;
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

    let substeps = 0;
    const maxSubsteps = 6;
    while (this.accumulator >= FIXED_DT && substeps < maxSubsteps) {
      this.onFixedUpdate(FIXED_DT);
      this.accumulator -= FIXED_DT;
      substeps++;
    }

    if (substeps === maxSubsteps) {
      this.accumulator = 0;
    }

    const alpha = this.paused ? 1 : this.accumulator / FIXED_DT;
    this.onRender(alpha, this.currentFps, clampedDt);

    this.rafId = requestAnimationFrame(this.tick);
  };
}

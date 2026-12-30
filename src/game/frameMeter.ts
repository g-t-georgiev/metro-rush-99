/** What the frames of the last moment cost, for the read-out. */
export interface FrameCost {
  fps: number;
  /** From one frame to the next, on average and the longest, ms. */
  frameMs: number;
  worstMs: number;
  /** The simulation's and the drawing's share of a frame on the processor, ms. */
  simMs: number;
  drawMs: number;
  /** Null where the browser does not tell. */
  gpuMs: number | null;
  triangles: number;
  drawCalls: number;
  width: number;
  height: number;
  quality: string;
}

/** The picture as it was drawn last. */
export type Drawn = Pick<FrameCost, 'triangles' | 'drawCalls' | 'width' | 'height' | 'quality'>;

/** Numbers that can be read come this often. */
export const FRAME_COST_EVERY_MS = 500;

/** Adds up what frames cost. There is only one while the read-out is on, so that it costs nothing else. */
export class FrameMeter {
  private startedAt: number | null = null;
  private lastAt = 0;
  private frames = 0;
  private worst = 0;
  private sim = 0;
  private draw = 0;
  private gpu = 0;
  private gpuFrames = 0;

  public simulated(ms: number): void {
    this.sim += ms;
  }

  public onGpu(times: readonly number[]): void {
    for (const ms of times) this.gpu += ms;
    this.gpuFrames += times.length;
  }

  /** A frame was drawn in `drawMs`; every half second this gives what they cost since. */
  public drew(nowMs: number, drawMs: number, drawn: Drawn): FrameCost | null {
    if (this.startedAt === null) {
      this.restart(nowMs);
      return null;
    }
    this.frames++;
    this.draw += drawMs;
    this.worst = Math.max(this.worst, nowMs - this.lastAt);
    this.lastAt = nowMs;
    const took = nowMs - this.startedAt;
    if (took < FRAME_COST_EVERY_MS) return null;
    const { frames } = this;
    const cost: FrameCost = {
      fps: (frames * 1000) / took,
      frameMs: took / frames,
      worstMs: this.worst,
      simMs: this.sim / frames,
      drawMs: this.draw / frames,
      gpuMs: this.gpuFrames > 0 ? this.gpu / this.gpuFrames : null,
      ...drawn,
    };
    this.restart(nowMs);
    return cost;
  }

  private restart(nowMs: number): void {
    this.startedAt = this.lastAt = nowMs;
    this.frames = this.worst = this.sim = this.draw = this.gpu = this.gpuFrames = 0;
  }
}

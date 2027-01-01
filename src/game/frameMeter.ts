import type { StepProbe } from '@metro/shared';
import type { GpuTime } from '../engine/gpuTimer';

/** What the frames of the last moment cost, for the read-out. */
export interface FrameCost {
  fps: number;
  /** From one frame to the next, on average and the longest, ms. */
  frameMs: number;
  worstMs: number;
  /** The simulation's and the drawing's share of a frame on the processor, ms. */
  simMs: number;
  drawMs: number;
  /** Null while nothing has come in. */
  gpuMs: GpuTime | null;
  /** The graphics card's own time; else the time until it was done with a frame. */
  gpuExact: boolean;
  /** The longest single step, and what took most of it. */
  slowest: SlowStep | null;
  triangles: number;
  drawCalls: number;
  width: number;
  height: number;
  quality: string;
}

export interface SlowStep {
  ms: number;
  /** A system's name, or `rest`: effects and sounds, which come after the systems. */
  part: string;
  partMs: number;
}

/** The picture as it was drawn last. */
export type Drawn = Pick<FrameCost, 'triangles' | 'drawCalls' | 'width' | 'height' | 'quality' | 'gpuExact'>;

/** Numbers that can be read come this often. */
export const FRAME_COST_EVERY_MS = 500;

/** Adds up what frames cost. There is only one while the read-out is on, so that it costs nothing else. */
export class FrameMeter implements StepProbe {
  private startedAt: number | null = null;
  private lastAt = 0;
  private frames = 0;
  private worst = 0;
  private sim = 0;
  private draw = 0;
  private readonly gpu: GpuTime = { least: 0, most: 0 };
  private gpuFrames = 0;
  private stepFrom = 0;
  private markedAt = 0;
  private part = '';
  private partMs = 0;
  private slowest: SlowStep | null = null;

  constructor(private readonly clock: () => number = () => performance.now()) {}

  public beginStep(): void {
    this.stepFrom = this.markedAt = this.clock();
    this.partMs = 0;
  }

  /** A part of the step is done: all since the one before was its work. */
  public ran(part: string): void {
    const now = this.clock();
    if (now - this.markedAt >= this.partMs) {
      this.part = part;
      this.partMs = now - this.markedAt;
    }
    this.markedAt = now;
  }

  public endStep(): void {
    this.ran('rest');
    const ms = this.markedAt - this.stepFrom;
    this.sim += ms;
    if (!this.slowest || ms > this.slowest.ms) this.slowest = { ms, part: this.part, partMs: this.partMs };
  }

  public onGpu(times: readonly GpuTime[]): void {
    for (const { least, most } of times) {
      this.gpu.least += least;
      this.gpu.most += most;
    }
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
      gpuMs: this.gpuFrames > 0 ? { least: this.gpu.least / this.gpuFrames, most: this.gpu.most / this.gpuFrames } : null,
      slowest: this.slowest,
      ...drawn,
    };
    this.restart(nowMs);
    return cost;
  }

  private restart(nowMs: number): void {
    this.startedAt = this.lastAt = nowMs;
    this.frames = this.worst = this.sim = this.draw = this.gpu.least = this.gpu.most = this.gpuFrames = 0;
    this.slowest = null;
  }
}

/** The parts of EXT_disjoint_timer_query_webgl2 used here (not in TypeScript's own WebGL types). */
interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

/** Frames whose time may still be on its way from the graphics card. */
const MOST_WAITING = 4;
/** How often to look whether the card is done, where only that can be asked. */
const LOOK_EVERY_MS = 2;

/**
 * How long the graphics card works on a frame. Where the browser does not
 * tell (many phones), how long after the last draw call the card was done.
 * That can only be seen between two pieces of code, so it is a range: the
 * card was still busy at `least` and was done by `most`. A wide one means
 * that the game's own code was running meanwhile, and not that the card is slow.
 */
export interface GpuTime {
  least: number;
  most: number;
}

export class GpuTimer {
  private readonly ext: TimerExt | null;
  private readonly waiting: WebGLQuery[] = [];
  private open: WebGLQuery | null = null;
  private fence: { sync: WebGLSync; from: number; busyAt: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private readonly seen: GpuTime[] = [];

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
  }

  /** Whether it is the card's own time, and not the time until it was done. */
  public get exact(): boolean {
    return this.ext !== null;
  }

  public begin(): void {
    if (!this.ext || this.open || this.waiting.length >= MOST_WAITING) return;
    this.open = this.gl.createQuery();
    if (this.open) this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.open);
  }

  public end(): void {
    if (!this.ext) return this.watch();
    if (!this.open) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.waiting.push(this.open);
    this.open = null;
  }

  /** The times that have come in since, ms. */
  public take(): GpuTime[] {
    const { gl, ext } = this;
    if (!ext) return this.seen.splice(0);
    const out: GpuTime[] = [];
    // The card was busy with something else in between: the times mean nothing.
    const broken = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (this.waiting.length > 0 && gl.getQueryParameter(this.waiting[0], gl.QUERY_RESULT_AVAILABLE)) {
      const query = this.waiting.shift()!;
      const ms = (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6;
      if (!broken) out.push({ least: ms, most: ms });
      gl.deleteQuery(query);
    }
    return out;
  }

  public dispose(): void {
    if (this.open) this.end();
    for (const query of this.waiting.splice(0)) this.gl.deleteQuery(query);
    this.dropFence();
  }

  /** One frame at a time: those drawn meanwhile are not timed. */
  private watch(): void {
    if (this.fence) return;
    const sync = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    const from = performance.now();
    if (sync) this.fence = { sync, from, busyAt: from, timer: setTimeout(this.look, LOOK_EVERY_MS) };
  }

  /** A browser only finds out between two pieces of code, so this asks again and again and never waits. */
  private readonly look = (): void => {
    const { gl, fence } = this;
    if (!fence) return;
    const state = gl.clientWaitSync(fence.sync, gl.SYNC_FLUSH_COMMANDS_BIT, 0);
    const now = performance.now();
    if (state === gl.TIMEOUT_EXPIRED) {
      fence.busyAt = now;
      fence.timer = setTimeout(this.look, LOOK_EVERY_MS);
      return;
    }
    if (state !== gl.WAIT_FAILED) this.seen.push({ least: fence.busyAt - fence.from, most: now - fence.from });
    this.dropFence();
  };

  private dropFence(): void {
    if (!this.fence) return;
    clearTimeout(this.fence.timer);
    this.gl.deleteSync(this.fence.sync);
    this.fence = null;
  }
}

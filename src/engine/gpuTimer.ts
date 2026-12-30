/** The parts of EXT_disjoint_timer_query_webgl2 used here (not in TypeScript's own WebGL types). */
interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

/** Frames whose time may still be on its way from the graphics card. */
const MOST_WAITING = 4;

/** How long the graphics card works on a frame, where the browser tells (many phones do not). */
export class GpuTimer {
  private readonly ext: TimerExt | null;
  private readonly waiting: WebGLQuery[] = [];
  private open: WebGLQuery | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
  }

  public begin(): void {
    if (!this.ext || this.open || this.waiting.length >= MOST_WAITING) return;
    this.open = this.gl.createQuery();
    if (this.open) this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.open);
  }

  public end(): void {
    if (!this.ext || !this.open) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.waiting.push(this.open);
    this.open = null;
  }

  /** The times that have come in since, ms. */
  public take(): number[] {
    const { gl, ext } = this;
    const out: number[] = [];
    if (!ext) return out;
    // The card was busy with something else in between: the times mean nothing.
    const broken = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (this.waiting.length > 0 && gl.getQueryParameter(this.waiting[0], gl.QUERY_RESULT_AVAILABLE)) {
      const query = this.waiting.shift()!;
      if (!broken) out.push((gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6);
      gl.deleteQuery(query);
    }
    return out;
  }

  public dispose(): void {
    this.end();
    for (const query of this.waiting.splice(0)) this.gl.deleteQuery(query);
  }
}

import type { Steps } from '@metro/sim/engine/steps';

export interface ProgramSource {
  vs: string;
  fs: string;
}

interface Pending extends ProgramSource {
  program: WebGLProgram;
  shaders: WebGLShader[];
  checked: boolean;
}

/**
 * Shader programs, all handed to the driver at once. Asking whether one is
 * ready makes the page wait for it, so that is left until the browser says it
 * is (`KHR_parallel_shader_compile`). Without that extension the wait is per
 * program, with a break after each.
 */
export class ProgramSet {
  private readonly pending: Pending[];

  constructor(
    private readonly gl: WebGL2RenderingContext,
    sources: readonly ProgramSource[],
  ) {
    this.pending = sources.map((s) => this.begin(s));
  }

  /** Waits until all are ready, without holding up the page. */
  public *ready(part: string): Steps<void> {
    const parallel = this.gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
    const { pending } = this;
    if (parallel) {
      for (;;) {
        const done = pending.filter((p) => this.gl.getProgramParameter(p.program, parallel.COMPLETION_STATUS_KHR) !== false).length;
        // A lost context never finishes them: the check below says so.
        if (done === pending.length || this.gl.isContextLost()) break;
        yield { part, done: done / (pending.length + 1), wait: true };
      }
    }
    for (let i = 0; i < pending.length; i++) {
      this.check(pending[i]);
      yield { part, done: (i + 1) / pending.length };
    }
  }

  /** The program made of these sources, which now belongs to the caller. */
  public take(vs: string, fs: string): WebGLProgram {
    const i = this.pending.findIndex((p) => p.vs === vs && p.fs === fs);
    const program = i >= 0 ? this.pending.splice(i, 1)[0] : this.begin({ vs, fs });
    this.check(program);
    return program.program;
  }

  /** Deletes the ones nobody took. */
  public dispose(): void {
    for (const p of this.pending.splice(0)) {
      for (const shader of p.shaders) this.gl.deleteShader(shader);
      this.gl.deleteProgram(p.program);
    }
  }

  private begin(source: ProgramSource): Pending {
    const { gl } = this;
    const program = gl.createProgram();
    if (!program) throw new Error('Unable to create WebGL2 program');
    const shaders = ([[gl.VERTEX_SHADER, source.vs], [gl.FRAGMENT_SHADER, source.fs]] as const).map(([type, text]) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Unable to allocate WebGL2 shader');
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    return { ...source, program, shaders, checked: false };
  }

  private check(p: Pending): void {
    if (p.checked) return;
    const { gl } = this;
    if (!gl.getProgramParameter(p.program, gl.LINK_STATUS)) {
      const logs = [...p.shaders.map((s) => gl.getShaderInfoLog(s)), gl.getProgramInfoLog(p.program)].filter(Boolean);
      throw new Error(`Shader program error: ${logs.join('\n') || 'unknown'}`);
    }
    for (const shader of p.shaders.splice(0)) gl.deleteShader(shader);
    p.checked = true;
  }
}

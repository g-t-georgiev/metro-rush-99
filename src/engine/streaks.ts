import type { Camera } from '@metro/sim/engine/scene';
import type { ProgramSource } from './programs';

/** Per streak: its two ends (x, y, z each), width and opacity. */
export const STREAK_FLOATS = 8;

const STREAK_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aTail;
layout(location = 1) in vec3 aHead;
layout(location = 2) in vec2 aLook;
uniform mat4 uViewProj;
uniform vec3 uCameraPos;
out vec2 vAt;
out float vAlpha;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec3 at = mix(aTail, aHead, corner.y);
  vec3 toEye = uCameraPos - at;
  vec3 side = cross(aHead - aTail, toEye);
  side /= max(length(side), 1e-4);
  vAt = vec2(corner.x * 2.0 - 1.0, corner.y);
  // One right before the eye would fill the picture.
  vAlpha = aLook.y * smoothstep(0.6, 2.5, length(toEye));
  gl_Position = uViewProj * vec4(at + side * vAt.x * aLook.x * 0.5, 1.0);
}
`;

const STREAK_FS = `#version 300 es
precision highp float;
uniform vec3 uColor;
in vec2 vAt;
in float vAlpha;
out vec4 fragColor;
void main() {
  float across = 1.0 - vAt.x * vAt.x;
  float along = smoothstep(0.0, 0.7, vAt.y) * (1.0 - smoothstep(0.85, 1.0, vAt.y));
  fragColor = vec4(uColor, vAlpha * across * along);
}
`;

/** Every program this pass links, to start them early (`ProgramSet`). */
export const STREAK_PROGRAMS: readonly ProgramSource[] = [{ vs: STREAK_VS, fs: STREAK_FS }];

/** Draws thin soft lines through the air, over everything solid. */
export class StreakPass {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private readonly u: Record<'uViewProj' | 'uCameraPos' | 'uColor', WebGLUniformLocation | null>;
  private capacity = 0;
  private count = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    link: (vs: string, fs: string) => WebGLProgram,
  ) {
    this.program = link(STREAK_VS, STREAK_FS);
    const at = (name: string) => gl.getUniformLocation(this.program, name);
    this.u = { uViewProj: at('uViewProj'), uCameraPos: at('uCameraPos'), uColor: at('uColor') };
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) throw new Error('Unable to allocate the streaks');
    this.vao = vao;
    this.buffer = buffer;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [loc, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 2, 24]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STREAK_FLOATS * 4, offset);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
  }

  /** Hands over what the next frames draw. */
  public load({ data, count }: Readonly<{ data: Float32Array; count: number }>): void {
    this.count = count;
    if (count === 0) return;
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (data.byteLength > this.capacity) {
      this.capacity = data.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * STREAK_FLOATS);
  }

  /** Returns whether there was anything to draw. */
  public draw(camera: Camera, color: readonly [number, number, number]): boolean {
    if (this.count === 0) return false;
    const { gl, u } = this;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(u.uViewProj, false, camera.viewProjMatrix);
    gl.uniform3f(u.uCameraPos, camera.position.x, camera.position.y, camera.position.z);
    gl.uniform3f(u.uColor, color[0], color[1], color[2]);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    gl.bindVertexArray(null);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    return true;
  }

  public dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteBuffer(this.buffer);
  }
}

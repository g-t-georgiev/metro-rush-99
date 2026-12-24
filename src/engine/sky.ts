import type { ProgramSource } from './programs';
import { Mat4 } from '@metro/sim/engine/math';

const SKY_VS = `#version 300 es
precision highp float;
out vec2 vNdc;
void main() {
  // One triangle that covers the screen.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  vNdc = p;
  gl_Position = vec4(p, 1.0, 1.0);
}
`;

const SKY_FS = `#version 300 es
precision highp float;
uniform mat4 uInvViewProj;
uniform vec3 uCameraPos;
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunDisc;
uniform float uStars;
in vec2 vNdc;
out vec4 fragColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 far = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(far.xyz / far.w - uCameraPos);
  float h = clamp(dir.y, 0.0, 1.0);
  vec3 color = mix(uHorizon, uZenith, pow(h, 0.5));

  float d = max(dot(dir, uSunDir), 0.0);
  color += uSunColor * uSunDisc * (smoothstep(0.9993, 0.9997, d) * 2.5 + pow(d, 90.0) * 0.45 + pow(d, 8.0) * 0.08);

  if (uStars > 0.0) {
    vec2 cell = floor(dir.xz / (dir.y + 0.25) * 140.0);
    float star = step(0.9965, hash12(cell)) * hash12(cell + 7.1);
    color += vec3(star) * uStars * smoothstep(0.04, 0.3, h);
  }
  fragColor = vec4(color, 1.0);
}
`;

/** Every program this pass links, to start them early (`ProgramSet`). */
export const SKY_PROGRAMS: readonly ProgramSource[] = [{ vs: SKY_VS, fs: SKY_FS }];

/** Sky behind the city (roadmap 4.2): horizon to zenith, the sun's disc and glow, stars at night. */
export class SkyPass {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly u: Record<string, WebGLUniformLocation | null> = {};

  constructor(
    private readonly gl: WebGL2RenderingContext,
    link: (vs: string, fs: string) => WebGLProgram,
  ) {
    this.program = link(SKY_VS, SKY_FS);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Unable to allocate the sky');
    this.vao = vao;
    for (const name of ['uInvViewProj', 'uCameraPos', 'uHorizon', 'uZenith', 'uSunDir', 'uSunColor', 'uSunDisc', 'uStars']) {
      this.u[name] = gl.getUniformLocation(this.program, name);
    }
  }

  public draw(
    invViewProj: Mat4,
    cameraPos: Readonly<{ x: number; y: number; z: number }>,
    horizon: readonly number[],
    zenith: readonly number[],
    sunDir: readonly number[],
    sunColor: readonly number[],
    sunDisc: number,
    stars: number,
  ): void {
    const gl = this.gl;
    const u = this.u;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(u.uInvViewProj, false, invViewProj);
    gl.uniform3f(u.uCameraPos, cameraPos.x, cameraPos.y, cameraPos.z);
    gl.uniform3f(u.uHorizon, horizon[0], horizon[1], horizon[2]);
    gl.uniform3f(u.uZenith, zenith[0], zenith[1], zenith[2]);
    const l = Math.hypot(sunDir[0], sunDir[1], sunDir[2]) || 1;
    gl.uniform3f(u.uSunDir, sunDir[0] / l, sunDir[1] / l, sunDir[2] / l);
    gl.uniform3f(u.uSunColor, sunColor[0], sunColor[1], sunColor[2]);
    gl.uniform1f(u.uSunDisc, sunDisc);
    gl.uniform1f(u.uStars, stars);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
  }

  public dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
  }
}

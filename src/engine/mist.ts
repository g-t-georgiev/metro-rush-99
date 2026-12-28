import type { Camera } from '@metro/sim/engine/scene';
import type { ProgramSource } from './programs';

/** Per puff: middle (x, y, z), size, opacity and a number that sets its shape apart. */
export const MIST_FLOATS = 6;

interface Puff {
  live: boolean;
  /** Where it was thrown up, and how fast it moves from there, m and m/s. */
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  seed: number;
  strength: number;
}

export interface MistShape {
  lifeSec: number;
  /** How wide a puff starts and ends, m. */
  sizeM: readonly [number, number];
  opacity: number;
}

/** Soft puffs that open up and thin out. Where one is follows from its age alone, so time can run either way. */
export class MistPuffs {
  public readonly data: Float32Array;
  public count = 0;
  private readonly puffs: Puff[];
  private next = 0;

  constructor(
    private readonly shape: MistShape,
    public readonly max: number,
  ) {
    this.data = new Float32Array(max * MIST_FLOATS);
    this.puffs = Array.from({ length: max }, () => ({ live: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, seed: 0, strength: 0 }));
  }

  /** `age` is the whole life for one that comes up while time runs back. */
  public add(x: number, y: number, z: number, vx: number, vy: number, vz: number, strength: number, seed: number, age = 0): void {
    Object.assign(this.puffs[this.next], { live: true, x, y, z, vx, vy, vz, age, seed, strength });
    this.next = (this.next + 1) % this.max;
  }

  public clear(): void {
    for (const p of this.puffs) p.live = false;
    this.count = 0;
  }

  /** Moves all of them on by `dt` (back if below 0) and writes what there is to draw. */
  public step(dt: number): void {
    const { lifeSec, sizeM, opacity } = this.shape;
    this.count = 0;
    for (const p of this.puffs) {
      if (!p.live) continue;
      p.age += dt;
      if (p.age < 0 || p.age > lifeSec) {
        p.live = false;
        continue;
      }
      const k = p.age / lifeSec;
      const size = sizeM[0] + (sizeM[1] - sizeM[0]) * Math.sqrt(k);
      const o = this.count++ * MIST_FLOATS;
      this.data[o] = p.x + p.vx * p.age;
      // Its lower edge stays on the road, or the road would cut it off in a straight line.
      this.data[o + 1] = p.y + p.vy * p.age + size * 0.42;
      this.data[o + 2] = p.z + p.vz * p.age;
      this.data[o + 3] = size;
      this.data[o + 4] = opacity * p.strength * Math.min(1, k * 8) * (1 - k) ** 1.4;
      this.data[o + 5] = p.seed;
    }
  }
}

const MIST_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aPuff;
layout(location = 1) in vec2 aLook;
uniform mat4 uViewProj;
uniform mat4 uView;
uniform vec3 uCameraPos;
uniform vec2 uFog;
out vec2 vAt;
out float vAlpha;
out float vSeed;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vec3 right = vec3(uView[0][0], uView[1][0], uView[2][0]);
  vec3 up = vec3(uView[0][1], uView[1][1], uView[2][1]);
  vec3 at = aPuff.xyz + (right * corner.x + up * corner.y) * aPuff.w * 0.5;
  float d = distance(aPuff.xyz, uCameraPos);
  vAt = corner;
  vSeed = aLook.y;
  // Thinner far off in the fog, and right before the eye, where one would fill the picture.
  vAlpha = aLook.x * (1.0 - clamp((d - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0)) * smoothstep(0.8, 3.0, d);
  gl_Position = uViewProj * vec4(at, 1.0);
}
`;

const MIST_FS = `#version 300 es
precision highp float;
uniform vec3 uColor;
in vec2 vAt;
in float vAlpha;
in float vSeed;
out vec4 fragColor;
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  float r = length(vAt);
  float body = 1.0 - smoothstep(0.0, 1.0, r);
  float ragged = 0.55 + 0.45 * noise(vAt * 3.0 + vSeed * 91.0) + 0.2 * noise(vAt * 9.0 + vSeed * 37.0);
  fragColor = vec4(uColor, vAlpha * body * ragged);
}
`;

/** Every program this pass links, to start them early (`ProgramSet`). */
export const MIST_PROGRAMS: readonly ProgramSource[] = [{ vs: MIST_VS, fs: MIST_FS }];

export interface MistLight {
  color: readonly [number, number, number];
  fogNear: number;
  fogFar: number;
}

/** Draws the puffs as soft round pictures that face the camera, over everything solid. */
export class MistPass {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private readonly u: Record<'uViewProj' | 'uView' | 'uCameraPos' | 'uFog' | 'uColor', WebGLUniformLocation | null>;
  private capacity = 0;
  private count = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    link: (vs: string, fs: string) => WebGLProgram,
  ) {
    this.program = link(MIST_VS, MIST_FS);
    const at = (name: string) => gl.getUniformLocation(this.program, name);
    this.u = { uViewProj: at('uViewProj'), uView: at('uView'), uCameraPos: at('uCameraPos'), uFog: at('uFog'), uColor: at('uColor') };
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) throw new Error('Unable to allocate the mist');
    this.vao = vao;
    this.buffer = buffer;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [loc, size, offset] of [[0, 4, 0], [1, 2, 16]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, MIST_FLOATS * 4, offset);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
  }

  /** Hands over what the next frames draw. */
  public load(puffs: Readonly<Pick<MistPuffs, 'data' | 'count'>>): void {
    this.count = puffs.count;
    if (puffs.count === 0) return;
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (puffs.data.byteLength > this.capacity) {
      this.capacity = puffs.data.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, puffs.data, 0, puffs.count * MIST_FLOATS);
  }

  /** Returns whether there was anything to draw. */
  public draw(camera: Camera, light: MistLight): boolean {
    if (this.count === 0) return false;
    const { gl, u } = this;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(u.uViewProj, false, camera.viewProjMatrix);
    gl.uniformMatrix4fv(u.uView, false, camera.viewMatrix);
    gl.uniform3f(u.uCameraPos, camera.position.x, camera.position.y, camera.position.z);
    gl.uniform2f(u.uFog, light.fogNear, light.fogFar);
    gl.uniform3f(u.uColor, light.color[0], light.color[1], light.color[2]);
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

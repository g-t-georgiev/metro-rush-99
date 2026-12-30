import type { SmokeLook } from '@metro/content';
import type { Camera } from '@metro/sim/engine/scene';
import type { ProgramSource } from './programs';
import { SMOKE_FLOATS, type SmokePuffs } from './smoke';

const NOISE_PX = 64;

const SMOKE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aPuff;
layout(location = 1) in vec4 aLook;
layout(location = 2) in vec3 aShade;
uniform mat4 uViewProj;
uniform mat4 uView;
uniform vec3 uCameraPos;
uniform vec2 uFog;
out vec2 vAt;
out float vAlpha;
flat out vec4 vBall;
flat out vec2 vLook;
flat out vec3 vShade;
void main() {
  vAt = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vec3 right = vec3(uView[0][0], uView[1][0], uView[2][0]);
  vec3 up = vec3(uView[0][1], uView[1][1], uView[2][1]);
  float d = distance(aPuff.xyz, uCameraPos);
  vAlpha = aLook.x * (1.0 - clamp((d - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0));
  vBall = vec4(aPuff.y, aPuff.w * 0.5, aLook.w, 0.0);
  vLook = aLook.yz;
  vShade = aShade;
  gl_Position = uViewProj * vec4(aPuff.xyz + (right * vAt.x + up * vAt.y) * aPuff.w * 0.5, 1.0);
}
`;

// Each puff is a ball, worked out per pixel on a square that faces the camera: round from everywhere, with two triangles.
const SMOKE_FS = `#version 300 es
precision highp float;
uniform mat4 uView;
uniform sampler2D uNoise;
uniform vec3 uSun;
uniform vec3 uSunDir;
uniform vec3 uSky;
uniform vec3 uGround;
/** How soft the edge is, how dark the shaded side, how fast the noise moves, how far above the road it fades, m. */
uniform vec4 uLook;
in vec2 vAt;
in float vAlpha;
flat in vec4 vBall;
flat in vec2 vLook;
flat in vec3 vShade;
out vec4 fragColor;
void main() {
  float r2 = dot(vAt, vAt);
  if (r2 >= 1.0) discard;
  float facing = sqrt(1.0 - r2);
  float seed = vLook.x;
  float age = vLook.y;
  vec2 at = vAt * (0.16 + 0.1 * age) + vec2(seed * 7.31, seed * 3.17);
  float cloud = texture(uNoise, at - vec2(0.0, age * uLook.z)).r * 0.65
    + texture(uNoise, at * 2.3 + vec2(age * uLook.z * 0.8, seed)).r * 0.35;
  vec3 n = vec3(vAt + (cloud - 0.5) * 0.9, facing) * mat3(uView);
  n = normalize(n);
  // Smoke lets light through: its shaded side is never as dark as a wall's.
  float lit = mix(1.0, smoothstep(-0.7, 0.9, dot(n, uSunDir)), uLook.y);
  vec3 light = mix(uGround, uSky, n.y * 0.5 + 0.5) * 1.15 + uSun * lit * 0.7;
  float aboveRoad = vBall.x + n.y * vBall.y - vBall.z;
  float holes = smoothstep(0.35 * age, 0.45 + 0.35 * age, cloud);
  float alpha = vAlpha * pow(facing, uLook.x) * holes * smoothstep(0.0, uLook.w, aboveRoad);
  fragColor = vec4(min(vShade * light, vec3(1.0)), alpha);
}
`;

/** Every program this pass links, to start them early (`ProgramSet`). */
export const SMOKE_PROGRAMS: readonly ProgramSource[] = [{ vs: SMOKE_VS, fs: SMOKE_FS }];

/** Soft noise that joins up with itself on all sides, 0..255, the same every time. */
export function smokeNoise(size = NOISE_PX): Uint8Array {
  const hash = (x: number, y: number, seed: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const soft = (t: number) => t * t * (3 - 2 * t);
  const layer = (u: number, v: number, cells: number) => {
    const [x, y] = [Math.floor(u * cells), Math.floor(v * cells)];
    const [fx, fy] = [soft(u * cells - x), soft(v * cells - y)];
    const at = (i: number, j: number) => hash((x + i) % cells, (y + j) % cells, cells);
    return (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy;
  };
  const px = new Uint8Array(size * size);
  for (let i = 0; i < px.length; i++) {
    const [u, v] = [(i % size) / size, Math.floor(i / size) / size];
    px[i] = Math.round(255 * (layer(u, v, 4) * 0.5 + layer(u, v, 8) * 0.3 + layer(u, v, 16) * 0.2));
  }
  return px;
}

export interface SmokeLight {
  sun: ArrayLike<number>;
  /** Toward the sun, one long. */
  sunDir: readonly [number, number, number];
  sky: ArrayLike<number>;
  ground: ArrayLike<number>;
  fogNear: number;
  fogFar: number;
}

/** Draws smoke as soft balls with a lit and a shaded side, over everything solid. */
export class SmokePass {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private readonly noise: WebGLTexture;
  private readonly at: (name: string) => WebGLUniformLocation | null;
  private readonly places = new Map<string, WebGLUniformLocation | null>();
  private capacity = 0;
  private count = 0;
  private look: Readonly<Pick<SmokeLook, 'softness' | 'shadedSide' | 'churn' | 'roadFadeM'>> = { softness: 1, shadedSide: 0, churn: 0, roadFadeM: 0.1 };

  constructor(
    private readonly gl: WebGL2RenderingContext,
    link: (vs: string, fs: string) => WebGLProgram,
  ) {
    this.program = link(SMOKE_VS, SMOKE_FS);
    this.at = (name) => {
      if (!this.places.has(name)) this.places.set(name, gl.getUniformLocation(this.program, name));
      return this.places.get(name)!;
    };
    const [vao, buffer, noise] = [gl.createVertexArray(), gl.createBuffer(), gl.createTexture()];
    if (!vao || !buffer || !noise) throw new Error('Unable to allocate the smoke');
    [this.vao, this.buffer, this.noise] = [vao, buffer, noise];
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [loc, size, offset] of [[0, 4, 0], [1, 4, 16], [2, 3, 32]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, SMOKE_FLOATS * 4, offset);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, noise);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, NOISE_PX, NOISE_PX, 0, gl.RED, gl.UNSIGNED_BYTE, smokeNoise());
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Hands over what the next frames draw, and how. */
  public load(puffs: Readonly<Pick<SmokePuffs, 'data' | 'count'>>, look = this.look): void {
    this.look = look;
    this.count = puffs.count;
    if (puffs.count === 0) return;
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (puffs.data.byteLength > this.capacity) {
      this.capacity = puffs.data.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, puffs.data, 0, puffs.count * SMOKE_FLOATS);
  }

  /** Returns whether there was anything to draw. */
  public draw(camera: Camera, light: SmokeLight): boolean {
    if (this.count === 0) return false;
    const { gl, at, look } = this;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(at('uViewProj'), false, camera.viewProjMatrix);
    gl.uniformMatrix4fv(at('uView'), false, camera.viewMatrix);
    gl.uniform3f(at('uCameraPos'), camera.position.x, camera.position.y, camera.position.z);
    gl.uniform2f(at('uFog'), light.fogNear, light.fogFar);
    gl.uniform3f(at('uSun'), light.sun[0], light.sun[1], light.sun[2]);
    gl.uniform3f(at('uSunDir'), ...light.sunDir);
    gl.uniform3f(at('uSky'), light.sky[0], light.sky[1], light.sky[2]);
    gl.uniform3f(at('uGround'), light.ground[0], light.ground[1], light.ground[2]);
    gl.uniform4f(at('uLook'), look.softness, look.shadedSide, look.churn, look.roadFadeM);
    gl.uniform1i(at('uNoise'), 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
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
    this.gl.deleteTexture(this.noise);
  }
}

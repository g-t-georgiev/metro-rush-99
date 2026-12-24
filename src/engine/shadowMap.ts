import type { ProgramSource } from './programs';
import { createFrustum, extractFrustumPlanes, Frustum, mat4, Mat4, Vec3, vec3 } from '@metro/sim/engine/math';

/**
 * Sun shadows (roadmap 4.1): one shadow map from the sun, an orthographic box
 * that follows the camera. Everything that casts is drawn into a depth
 * texture from the sun's side; the main pass compares each pixel's depth from
 * the sun against it (hardware PCF) and darkens the sun's share of its light.
 *
 * The GPU side lives in `ShadowMap`; the fitting of the box is a pure
 * function (`fitShadowFrustum`) so it can be tested without WebGL.
 */

/** How the sun's light box is placed for one frame. */
export interface ShadowFrustum {
  /** World to the shadow map's clip space. */
  readonly viewProj: Mat4;
  /** Planes of the box, for culling casters. */
  readonly frustum: Frustum;
  /** Half the box's width in metres. */
  radius: number;
  /** One shadow-map texel in metres (for the receivers' normal offset). */
  texelM: number;
}

export function createShadowFrustum(): ShadowFrustum {
  return { viewProj: mat4.create(), frustum: createFrustum(), radius: 0, texelM: 0 };
}

const tmpView = mat4.create();
const tmpProj = mat4.create();
const tmpEye = vec3.create();
const tmpCenter = vec3.create();
const WORLD_UP: Readonly<Vec3> = { x: 0, y: 1, z: 0 };
const WORLD_NORTH: Readonly<Vec3> = { x: 0, y: 0, z: 1 };

/**
 * Fits the sun's box around `center`: `radius` metres either side, seen along
 * `sunDir` (pointing at the sun). The box reaches `depthM` towards the sun so
 * tall buildings far up-sun still cast into it. The centre is snapped to whole
 * shadow-map texels in the sun's view, so shadow edges hold still while the
 * camera moves instead of crawling.
 */
export function fitShadowFrustum(
  out: ShadowFrustum,
  sunDir: Readonly<Vec3>,
  center: Readonly<Vec3>,
  radius: number,
  mapSize: number,
  depthM: number,
): ShadowFrustum {
  const l = Math.hypot(sunDir.x, sunDir.y, sunDir.z) || 1;
  const lx = sunDir.x / l;
  const ly = sunDir.y / l;
  const lz = sunDir.z / l;
  const up = Math.abs(ly) > 0.98 ? WORLD_NORTH : WORLD_UP;

  // The sun's view axes, as lookAt builds them (z = towards the sun).
  let xx = up.y * lz - up.z * ly;
  let xy = up.z * lx - up.x * lz;
  let xz = up.x * ly - up.y * lx;
  const xl = Math.hypot(xx, xy, xz) || 1;
  xx /= xl;
  xy /= xl;
  xz /= xl;
  const yx = ly * xz - lz * xy;
  const yy = lz * xx - lx * xz;
  const yz = lx * xy - ly * xx;

  const texel = (radius * 2) / mapSize;
  const cx = xx * center.x + xy * center.y + xz * center.z;
  const cy = yx * center.x + yy * center.y + yz * center.z;
  const dx = Math.round(cx / texel) * texel - cx;
  const dy = Math.round(cy / texel) * texel - cy;
  vec3.set(tmpCenter, center.x + xx * dx + yx * dy, center.y + xy * dx + yy * dy, center.z + xz * dx + yz * dy);
  vec3.set(tmpEye, tmpCenter.x + lx * depthM, tmpCenter.y + ly * depthM, tmpCenter.z + lz * depthM);

  mat4.lookAt(tmpView, tmpEye, tmpCenter, up);
  mat4.ortho(tmpProj, -radius, radius, -radius, radius, 0, depthM * 2);
  mat4.multiply(out.viewProj, tmpProj, tmpView);
  extractFrustumPlanes(out.frustum, out.viewProj);
  out.radius = radius;
  out.texelM = texel;
  return out;
}

/** Where the box goes: around the camera's target, pushed ahead along the view, wider when the camera is far out. */
export function shadowFocus(
  out: Vec3,
  cameraPos: Readonly<Vec3>,
  cameraTarget: Readonly<Vec3>,
  baseRadius: number,
  maxRadius: number,
): number {
  const fx = cameraTarget.x - cameraPos.x;
  const fz = cameraTarget.z - cameraPos.z;
  const flat = Math.hypot(fx, fz);
  const dist = Math.hypot(fx, cameraTarget.y - cameraPos.y, fz);
  // A chase camera sits a few metres off; an editor orbit can be hundreds.
  const radius = Math.min(maxRadius, Math.max(baseRadius, dist * 1.15));
  const ahead = flat > 1e-3 ? (radius * 0.45 * flat) / Math.max(dist, 1e-3) : 0;
  vec3.set(
    out,
    cameraTarget.x + (flat > 1e-3 ? (fx / flat) * ahead : 0),
    Math.max(0, cameraTarget.y - 1),
    cameraTarget.z + (flat > 1e-3 ? (fz / flat) * ahead : 0),
  );
  return radius;
}

const DEPTH_VS = (instanced: boolean) => `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
${
  instanced
    ? `layout(location = 4) in vec4 aInstanceM0;
layout(location = 5) in vec4 aInstanceM1;
layout(location = 6) in vec4 aInstanceM2;
layout(location = 7) in vec4 aInstanceM3;`
    : 'uniform mat4 uModel;'
}
uniform mat4 uLightViewProj;
void main() {
  ${instanced ? 'mat4 model = mat4(aInstanceM0, aInstanceM1, aInstanceM2, aInstanceM3);' : 'mat4 model = uModel;'}
  gl_Position = uLightViewProj * model * vec4(aPosition, 1.0);
}
`;

const DEPTH_FS = `#version 300 es
precision mediump float;
void main() {}
`;

/** Every program this pass links, to start them early (`ProgramSet`). */
export const SHADOW_PROGRAMS: readonly ProgramSource[] = [false, true].map((instanced) => ({ vs: DEPTH_VS(instanced), fs: DEPTH_FS }));

/** The depth programs and target for one shadow map. */
export class ShadowMap {
  public size: number;
  public texture: WebGLTexture;
  private framebuffer: WebGLFramebuffer;
  public readonly program: WebGLProgram;
  public readonly instancedProgram: WebGLProgram;
  public readonly uModel: WebGLUniformLocation | null;
  public readonly uLightViewProj: WebGLUniformLocation | null;
  public readonly uLightViewProjInstanced: WebGLUniformLocation | null;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    link: (vs: string, fs: string) => WebGLProgram,
    size: number,
  ) {
    this.program = link(DEPTH_VS(false), DEPTH_FS);
    this.instancedProgram = link(DEPTH_VS(true), DEPTH_FS);
    this.uModel = gl.getUniformLocation(this.program, 'uModel');
    this.uLightViewProj = gl.getUniformLocation(this.program, 'uLightViewProj');
    this.uLightViewProjInstanced = gl.getUniformLocation(this.instancedProgram, 'uLightViewProj');
    this.size = size;
    const { texture, framebuffer } = this.createTarget(size);
    this.texture = texture;
    this.framebuffer = framebuffer;
  }

  /** A new map size (a quality change). Size 1 keeps a lit 1×1 map for when shadows are off. */
  public resize(size: number): void {
    if (size === this.size) return;
    this.gl.deleteTexture(this.texture);
    this.gl.deleteFramebuffer(this.framebuffer);
    const { texture, framebuffer } = this.createTarget(size);
    this.texture = texture;
    this.framebuffer = framebuffer;
    this.size = size;
  }

  /** Bind the map as the render target, cleared to "nothing in the way". */
  public begin(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, this.size, this.size);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    // Thin casters (deck tops, signs) have one side: draw both. The offset keeps
    // lit faces from shadowing themselves.
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.6, 3.0);
  }

  public end(): void {
    const gl = this.gl;
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.enable(gl.CULL_FACE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  public dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.texture);
    gl.deleteFramebuffer(this.framebuffer);
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.instancedProgram);
  }

  private createTarget(size: number): { texture: WebGLTexture; framebuffer: WebGLFramebuffer } {
    const gl = this.gl;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) throw new Error('Unable to allocate the shadow map');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    // An empty map reads as "lit everywhere".
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { texture, framebuffer };
  }
}

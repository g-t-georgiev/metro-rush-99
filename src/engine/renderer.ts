import { isSphereInFrustum, mat4, Mat4, Vec3 } from './math';
import { MeshData } from './mesh';
import { WeatherMode } from './particles';
import { GpuResourceTracker } from './gpuResources';
import { Camera } from './scene';
import { createShadowFrustum, fitShadowFrustum, ShadowMap, shadowFocus } from './shadowMap';

export type TimeOfDay = 'morning' | 'noon' | 'evening' | 'night';

/**
 * One switch for the costly effects. Low keeps the 1999 look and cost (blob
 * shadows under cars, no post-processing); medium and high add sun shadow
 * maps and the post-processing pass at two sizes.
 */
export type GraphicsQuality = 'low' | 'medium' | 'high';
export const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ['low', 'medium', 'high'];

/** Shadow map size and the half-width of the sun's box per quality (0 = blob shadows). */
export const SHADOW_SETTINGS: Readonly<Record<GraphicsQuality, { mapSize: number; radiusM: number }>> = {
  low: { mapSize: 0, radiusM: 0 },
  medium: { mapSize: 1024, radiusM: 70 },
  high: { mapSize: 2048, radiusM: 95 },
};
/** How far the sun's box reaches towards the sun: tall towers up-sun still cast into it. */
const SHADOW_DEPTH_M = 600;
const SHADOW_MAX_RADIUS_M = 420;
const SHADOW_TEXTURE_UNIT = 1;

export interface GPUMesh {
  vao: WebGLVertexArrayObject;
  vboPos: WebGLBuffer;
  vboNorm: WebGLBuffer;
  vboUv: WebGLBuffer;
  vboCol: WebGLBuffer;
  ibo: WebGLBuffer;
  indexCount: number;
  boundingRadius: number;
}

export interface InstancedMeshBatch {
  mesh: GPUMesh;
  texture: WebGLTexture;
  instanceBuffer: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  maxInstances: number;
  instanceCount: number;
  data: Float32Array;
  /** Drawn into the sun's shadow map (crates, poles, signals); false for stripes and particles. */
  castShadow: boolean;
}

export interface RenderItem {
  mesh: GPUMesh;
  texture: WebGLTexture;
  worldMatrix: Mat4;
  tint: [number, number, number, number];
  boundingCenter: Vec3;
  boundingScale: number;
  reflectStrength?: number; // 1999 fake spherical chrome gloss pass
  /** Drawn into the sun's shadow map (default true). Flat ground and markers say false. */
  castShadow?: boolean;
  /** Only drawn into the shadow map, not seen (the car's body while in the cockpit view). */
  shadowOnly?: boolean;
}

export interface FogSettings {
  color: [number, number, number];
  near: number;
  far: number;
  density: number;
  useExpFog: boolean;
}

function buildVertexShader(instanced: boolean): string {
  const instanceAttribs = instanced
    ? `
layout(location = 4) in vec4 aInstanceM0;
layout(location = 5) in vec4 aInstanceM1;
layout(location = 6) in vec4 aInstanceM2;
layout(location = 7) in vec4 aInstanceM3;
layout(location = 8) in vec4 aInstanceTint;
`
    : `
uniform mat4 uModel;
uniform vec4 uTint;
`;

  const modelExpr = instanced
    ? `mat4 model = mat4(aInstanceM0, aInstanceM1, aInstanceM2, aInstanceM3);
  vec4 tint = aInstanceTint;`
    : `mat4 model = uModel;
  vec4 tint = uTint;`;

  return `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec3 aColor;

${instanceAttribs}

uniform mat4 uViewProj;
uniform mat4 uView;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform float uReflectStrength;
uniform vec3 uHeadlightPos;
uniform vec3 uHeadlightDir;
uniform float uHeadlightPower;
uniform mat4 uLightViewProj;
uniform float uShadowNormalOffset;

out vec2 vUv;
out vec3 vLightingColor;
out vec3 vSunLight;
out vec3 vShadowPos;
out vec3 vEnvGloss;
out float vViewDist;
out float vAlpha;

void main() {
  ${modelExpr}
  vec4 worldPos = model * vec4(aPosition, 1.0);
  vec3 worldNormal = normalize(mat3(model) * aNormal);

  // Classic 1999 per-vertex Gouraud directional + hemisphere ambient lighting
  float ndotl = max(dot(worldNormal, uSunDir), 0.0);
  float hemi = worldNormal.y * 0.5 + 0.5;
  vec3 ambient = mix(uGroundColor, uSkyColor, hemi);
  vec3 lit = ambient;

  // Dynamic nighttime vehicle headlight vertex cone
  if (uHeadlightPower > 0.01) {
    vec3 toFrag = worldPos.xyz - uHeadlightPos;
    float dist = length(toFrag);
    if (dist < 46.0 && dist > 0.1) {
      vec3 dirToFrag = toFrag / dist;
      float cone = clamp((dot(dirToFrag, uHeadlightDir) - 0.72) / 0.28, 0.0, 1.0);
      float atten = 1.0 - (dist / 46.0);
      lit += vec3(1.0, 0.94, 0.75) * cone * atten * uHeadlightPower;
    }
  }

  // Fake spherical chrome/gloss environment reflection (1999 vehicle body sheen)
  vec3 viewNormal = normalize(mat3(uView) * worldNormal);
  float specBand = pow(clamp(viewNormal.y * 0.5 + 0.5, 0.0, 1.0), 3.0) * 0.65 +
                   pow(clamp(1.0 - abs(viewNormal.x), 0.0, 1.0), 4.0) * 0.35;
  vEnvGloss = uSkyColor * (specBand * uReflectStrength);

  vLightingColor = aColor * tint.rgb * lit;
  // The sun's share is kept apart so the fragment shader can shadow it.
  vSunLight = aColor * tint.rgb * uSunColor * ndotl;
  // Pushed out along the normal by about a texel, so lit faces never shadow themselves.
  vec4 shadowClip = uLightViewProj * vec4(worldPos.xyz + worldNormal * uShadowNormalOffset, 1.0);
  vShadowPos = shadowClip.xyz * 0.5 + 0.5;
  vAlpha = tint.a;
  vUv = aUv;
  vViewDist = length(uCameraPos - worldPos.xyz);

  gl_Position = uViewProj * worldPos;
}
`;
}

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D uTexture;
uniform highp sampler2DShadow uShadowMap;
uniform float uShadowStrength;
uniform float uShadowTexel;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uFogDensity;
uniform int uUseExpFog;

in vec2 vUv;
in vec3 vLightingColor;
in vec3 vSunLight;
in vec3 vShadowPos;
in vec3 vEnvGloss;
in float vViewDist;
in float vAlpha;

out vec4 fragColor;

// 3x3 hardware-filtered taps: soft edges a little wider than a texel.
float sunVisibility() {
  if (uShadowStrength <= 0.0) return 1.0;
  vec3 p = vShadowPos;
  vec2 edge = abs(p.xy * 2.0 - 1.0);
  float reach = max(edge.x, edge.y);
  if (reach >= 1.0 || p.z >= 1.0) return 1.0;
  float sum = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      sum += texture(uShadowMap, vec3(p.xy + vec2(float(x), float(y)) * uShadowTexel, p.z));
    }
  }
  float lit = sum / 9.0;
  // Fade out towards the edge of the sun's box instead of a hard line.
  float fade = smoothstep(0.82, 1.0, reach);
  return mix(1.0 - (1.0 - lit) * uShadowStrength, 1.0, fade);
}

void main() {
  vec4 texel = texture(uTexture, vUv);
  vec3 shaded = texel.rgb * (vLightingColor + vSunLight * sunVisibility()) + vEnvGloss;

  float fogFactor;
  if (uUseExpFog == 1) {
    fogFactor = 1.0 - exp(-uFogDensity * vViewDist);
  } else {
    fogFactor = clamp((vViewDist - uFogNear) / max(uFogFar - uFogNear, 0.001), 0.0, 1.0);
  }

  vec3 finalRgb = mix(shaded, uFogColor, clamp(fogFactor, 0.0, 1.0));
  fragColor = vec4(finalRgb, texel.a * vAlpha);
}
`;

interface ProgramUniforms {
  uViewProj: WebGLUniformLocation | null;
  uView: WebGLUniformLocation | null;
  uCameraPos: WebGLUniformLocation | null;
  uSunDir: WebGLUniformLocation | null;
  uSunColor: WebGLUniformLocation | null;
  uSkyColor: WebGLUniformLocation | null;
  uGroundColor: WebGLUniformLocation | null;
  uReflectStrength: WebGLUniformLocation | null;
  uHeadlightPos: WebGLUniformLocation | null;
  uHeadlightDir: WebGLUniformLocation | null;
  uHeadlightPower: WebGLUniformLocation | null;
  uTexture: WebGLUniformLocation | null;
  uFogColor: WebGLUniformLocation | null;
  uFogNear: WebGLUniformLocation | null;
  uFogFar: WebGLUniformLocation | null;
  uFogDensity: WebGLUniformLocation | null;
  uUseExpFog: WebGLUniformLocation | null;
  uModel: WebGLUniformLocation | null;
  uTint: WebGLUniformLocation | null;
  uLightViewProj: WebGLUniformLocation | null;
  uShadowNormalOffset: WebGLUniformLocation | null;
  uShadowMap: WebGLUniformLocation | null;
  uShadowStrength: WebGLUniformLocation | null;
  uShadowTexel: WebGLUniformLocation | null;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Unable to allocate WebGL2 shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'Unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${log}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Unable to create WebGL2 program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'Unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${log}`);
  }
  return prog;
}

function getUniforms(gl: WebGL2RenderingContext, prog: WebGLProgram): ProgramUniforms {
  return {
    uViewProj: gl.getUniformLocation(prog, 'uViewProj'),
    uView: gl.getUniformLocation(prog, 'uView'),
    uCameraPos: gl.getUniformLocation(prog, 'uCameraPos'),
    uSunDir: gl.getUniformLocation(prog, 'uSunDir'),
    uSunColor: gl.getUniformLocation(prog, 'uSunColor'),
    uSkyColor: gl.getUniformLocation(prog, 'uSkyColor'),
    uGroundColor: gl.getUniformLocation(prog, 'uGroundColor'),
    uReflectStrength: gl.getUniformLocation(prog, 'uReflectStrength'),
    uHeadlightPos: gl.getUniformLocation(prog, 'uHeadlightPos'),
    uHeadlightDir: gl.getUniformLocation(prog, 'uHeadlightDir'),
    uHeadlightPower: gl.getUniformLocation(prog, 'uHeadlightPower'),
    uTexture: gl.getUniformLocation(prog, 'uTexture'),
    uFogColor: gl.getUniformLocation(prog, 'uFogColor'),
    uFogNear: gl.getUniformLocation(prog, 'uFogNear'),
    uFogFar: gl.getUniformLocation(prog, 'uFogFar'),
    uFogDensity: gl.getUniformLocation(prog, 'uFogDensity'),
    uUseExpFog: gl.getUniformLocation(prog, 'uUseExpFog'),
    uModel: gl.getUniformLocation(prog, 'uModel'),
    uTint: gl.getUniformLocation(prog, 'uTint'),
    uLightViewProj: gl.getUniformLocation(prog, 'uLightViewProj'),
    uShadowNormalOffset: gl.getUniformLocation(prog, 'uShadowNormalOffset'),
    uShadowMap: gl.getUniformLocation(prog, 'uShadowMap'),
    uShadowStrength: gl.getUniformLocation(prog, 'uShadowStrength'),
    uShadowTexel: gl.getUniformLocation(prog, 'uShadowTexel'),
  };
}

export class WebGL2Renderer {
  public readonly gl: WebGL2RenderingContext;
  private readonly gpu: GpuResourceTracker;
  private readonly canvas: HTMLCanvasElement;

  private standardProgram: WebGLProgram;
  private instancedProgram: WebGLProgram;
  private stdUniforms: ProgramUniforms;
  private instUniforms: ProgramUniforms;

  public retroResolutionScale = 1.0;
  public fogEnabled = true;
  public fog: FogSettings = {
    color: [0.56, 0.75, 0.94],
    near: 85,
    far: 310,
    density: 0.0085,
    useExpFog: false,
  };

  public sunDirection: [number, number, number] = [0.52, 0.76, 0.39];
  public sunColor: [number, number, number] = [1.05, 0.99, 0.88];
  public skyAmbient: [number, number, number] = [0.48, 0.58, 0.74];
  public groundAmbient: [number, number, number] = [0.24, 0.25, 0.28];

  public headlightPos: [number, number, number] = [0, 1, 0];
  public headlightDir: [number, number, number] = [0, 0, -1];
  public headlightPower = 0;

  public lastDrawCalls = 0;
  public lastCulledCount = 0;

  private quality: GraphicsQuality = 'high';
  private readonly shadowMap: ShadowMap;
  private readonly shadowFrustum = createShadowFrustum();
  private readonly shadowCenter = { x: 0, y: 0, z: 0 };
  /** How dark full shadow is (0..1): set from time of day and weather; clouds soften it. */
  public shadowStrength = 0.72;
  /** Whether a shadow map was drawn this frame (false on low quality or with no sun). */
  private shadowsLive = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 is not supported in this browser.');
    }
    this.gl = gl;
    this.gpu = new GpuResourceTracker(gl);

    this.standardProgram = linkProgram(gl, buildVertexShader(false), FRAGMENT_SHADER);
    this.instancedProgram = linkProgram(gl, buildVertexShader(true), FRAGMENT_SHADER);
    this.stdUniforms = getUniforms(gl, this.standardProgram);
    this.instUniforms = getUniforms(gl, this.instancedProgram);
    this.shadowMap = new ShadowMap(gl, (vs, fs) => linkProgram(gl, vs, fs), SHADOW_SETTINGS[this.quality].mapSize || 1);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  public get graphicsQuality(): GraphicsQuality {
    return this.quality;
  }

  /** Shadows come from a shadow map (medium/high) rather than blobs under the cars (low). */
  public get shadowsMapped(): boolean {
    return SHADOW_SETTINGS[this.quality].mapSize > 0;
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    this.shadowMap.resize(SHADOW_SETTINGS[quality].mapSize || 1);
  }

  public applyEnvironment(timeOfDay: TimeOfDay, weather: WeatherMode): void {
    // 1. Base lighting by Time of Day
    if (timeOfDay === 'morning') {
      this.sunDirection = [0.72, 0.48, 0.45];
      this.sunColor = [1.1, 0.86, 0.68];
      this.skyAmbient = [0.52, 0.56, 0.72];
      this.groundAmbient = [0.26, 0.24, 0.26];
      this.fog.color = [0.84, 0.72, 0.68];
      this.headlightPower = 0.2;
      this.shadowStrength = 0.68;
    } else if (timeOfDay === 'noon') {
      this.sunDirection = [0.52, 0.76, 0.39];
      this.sunColor = [1.05, 0.99, 0.88];
      this.skyAmbient = [0.48, 0.58, 0.74];
      this.groundAmbient = [0.24, 0.25, 0.28];
      this.fog.color = [0.56, 0.75, 0.94];
      this.headlightPower = 0;
      this.shadowStrength = 0.72;
    } else if (timeOfDay === 'evening') {
      this.sunDirection = [-0.75, 0.32, -0.45];
      this.sunColor = [1.15, 0.62, 0.38];
      this.skyAmbient = [0.44, 0.38, 0.56];
      this.groundAmbient = [0.22, 0.18, 0.22];
      this.fog.color = [0.76, 0.48, 0.42];
      this.headlightPower = 0.55;
      this.shadowStrength = 0.7;
    } else {
      // Nighttime vertex-lit Midtown
      this.sunDirection = [0.2, 0.85, 0.3];
      this.sunColor = [0.24, 0.28, 0.42];
      this.skyAmbient = [0.18, 0.22, 0.35];
      this.groundAmbient = [0.1, 0.11, 0.15];
      this.fog.color = [0.07, 0.1, 0.18];
      this.headlightPower = 1.45;
      // Moonlight: faint shadows.
      this.shadowStrength = 0.4;
    }

    // 2. Weather modulation
    let fogNear = 85;
    let fogFar = 310;
    if (weather === 'cloudy') {
      this.sunColor = [this.sunColor[0] * 0.65, this.sunColor[1] * 0.68, this.sunColor[2] * 0.72];
      this.fog.color = [
        this.fog.color[0] * 0.72 + 0.16,
        this.fog.color[1] * 0.72 + 0.17,
        this.fog.color[2] * 0.72 + 0.19,
      ];
      fogNear = 65;
      fogFar = 250;
      this.shadowStrength *= 0.45;
    } else if (weather === 'rain') {
      this.sunColor = [this.sunColor[0] * 0.52, this.sunColor[1] * 0.58, this.sunColor[2] * 0.68];
      this.fog.color = [
        this.fog.color[0] * 0.55 + 0.14,
        this.fog.color[1] * 0.58 + 0.16,
        this.fog.color[2] * 0.65 + 0.19,
      ];
      fogNear = 45;
      fogFar = 205;
      this.shadowStrength *= 0.3;
    } else if (weather === 'snow') {
      this.sunColor = [this.sunColor[0] * 0.72, this.sunColor[1] * 0.76, this.sunColor[2] * 0.84];
      this.fog.color = [
        Math.min(0.92, this.fog.color[0] * 0.5 + 0.38),
        Math.min(0.94, this.fog.color[1] * 0.5 + 0.4),
        Math.min(0.97, this.fog.color[2] * 0.5 + 0.42),
      ];
      fogNear = 36;
      fogFar = 185;
      this.shadowStrength *= 0.5;
    }

    this.fog.near = this.fogEnabled ? fogNear : 900;
    this.fog.far = this.fogEnabled ? fogFar : 1400;
  }

  public resize(widthCss: number, heightCss: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = this.retroResolutionScale;
    const targetW = Math.max(1, Math.floor(widthCss * dpr * scale));
    const targetH = Math.max(1, Math.floor(heightCss * dpr * scale));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.gl.viewport(0, 0, targetW, targetH);
  }

  public uploadMesh(data: MeshData): GPUMesh {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create VAO');
    this.gpu.vao(vao);
    gl.bindVertexArray(vao);

    const vboPos = this.createAttribBuffer(0, 3, data.positions);
    const vboNorm = this.createAttribBuffer(1, 3, data.normals);
    const vboUv = this.createAttribBuffer(2, 2, data.uvs);
    const vboCol = this.createAttribBuffer(3, 3, data.colors);

    const ibo = gl.createBuffer();
    if (!ibo) throw new Error('Failed to create IBO');
    this.gpu.buffer(ibo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);

    return {
      vao,
      vboPos,
      vboNorm,
      vboUv,
      vboCol,
      ibo,
      indexCount: data.indices.length,
      boundingRadius: data.boundingRadius,
    };
  }

  private createAttribBuffer(loc: number, size: number, data: Float32Array): WebGLBuffer {
    const gl = this.gl;
    const buf = gl.createBuffer();
    if (!buf) throw new Error('Failed to create VBO');
    this.gpu.buffer(buf);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    return buf;
  }

  public createInstancedBatch(mesh: GPUMesh, texture: WebGLTexture, maxInstances: number): InstancedMeshBatch {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create instanced VAO');
    this.gpu.vao(vao);
    gl.bindVertexArray(vao);

    const bindMeshAttrib = (loc: number, size: number, buf: WebGLBuffer): void => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };

    bindMeshAttrib(0, 3, mesh.vboPos);
    bindMeshAttrib(1, 3, mesh.vboNorm);
    bindMeshAttrib(2, 2, mesh.vboUv);
    bindMeshAttrib(3, 3, mesh.vboCol);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);

    const strideFloats = 20;
    const strideBytes = strideFloats * 4;
    const data = new Float32Array(maxInstances * strideFloats);
    const instanceBuffer = gl.createBuffer();
    if (!instanceBuffer) throw new Error('Failed to create instance buffer');
    this.gpu.buffer(instanceBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);

    for (let col = 0; col < 4; col++) {
      const loc = 4 + col;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, strideBytes, col * 16);
      gl.vertexAttribDivisor(loc, 1);
    }

    gl.enableVertexAttribArray(8);
    gl.vertexAttribPointer(8, 4, gl.FLOAT, false, strideBytes, 64);
    gl.vertexAttribDivisor(8, 1);

    gl.bindVertexArray(null);

    return {
      mesh,
      texture,
      instanceBuffer,
      vao,
      maxInstances,
      instanceCount: 0,
      data,
      castShadow: true,
    };
  }

  public setInstanceTransform(
    batch: InstancedMeshBatch,
    index: number,
    worldMatrix: Mat4,
    tint: [number, number, number, number] = [1, 1, 1, 1],
  ): void {
    const offset = index * 20;
    batch.data.set(worldMatrix, offset);
    batch.data[offset + 16] = tint[0];
    batch.data[offset + 17] = tint[1];
    batch.data[offset + 18] = tint[2];
    batch.data[offset + 19] = tint[3];
  }

  public uploadInstancedBatch(batch: InstancedMeshBatch, count: number): void {
    const gl = this.gl;
    batch.instanceCount = Math.min(count, batch.maxInstances);
    if (batch.instanceCount === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.instanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.data.subarray(0, batch.instanceCount * 20));
  }

  private applySharedUniforms(u: ProgramUniforms, camera: Camera): void {
    const gl = this.gl;
    gl.uniformMatrix4fv(u.uViewProj, false, camera.viewProjMatrix);
    gl.uniformMatrix4fv(u.uView, false, camera.viewMatrix);
    gl.uniform3f(u.uCameraPos, camera.position.x, camera.position.y, camera.position.z);

    const sx = this.sunDirection[0];
    const sy = this.sunDirection[1];
    const sz = this.sunDirection[2];
    const sl = Math.hypot(sx, sy, sz) || 1;
    gl.uniform3f(u.uSunDir, sx / sl, sy / sl, sz / sl);

    gl.uniform3fv(u.uSunColor, this.sunColor);
    gl.uniform3fv(u.uSkyColor, this.skyAmbient);
    gl.uniform3fv(u.uGroundColor, this.groundAmbient);
    gl.uniform1f(u.uReflectStrength, 0);

    gl.uniform3fv(u.uHeadlightPos, this.headlightPos);
    gl.uniform3fv(u.uHeadlightDir, this.headlightDir);
    gl.uniform1f(u.uHeadlightPower, this.headlightPower);

    gl.uniform3fv(u.uFogColor, this.fog.color);
    gl.uniform1f(u.uFogNear, this.fog.near);
    gl.uniform1f(u.uFogFar, this.fog.far);
    gl.uniform1f(u.uFogDensity, this.fog.density);
    gl.uniform1i(u.uUseExpFog, this.fog.useExpFog ? 1 : 0);
    gl.uniform1i(u.uTexture, 0);

    const shadowsOn = this.shadowsLive;
    gl.uniformMatrix4fv(u.uLightViewProj, false, this.shadowFrustum.viewProj);
    gl.uniform1f(u.uShadowNormalOffset, shadowsOn ? this.shadowFrustum.texelM * 1.5 : 0);
    gl.uniform1f(u.uShadowStrength, shadowsOn ? this.shadowStrength : 0);
    gl.uniform1f(u.uShadowTexel, 1 / this.shadowMap.size);
    gl.uniform1i(u.uShadowMap, SHADOW_TEXTURE_UNIT);
    gl.activeTexture(gl.TEXTURE0 + SHADOW_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMap.texture);
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * Draw every caster into the sun's shadow map, in a box around where the
   * camera looks. Once a frame: the mirror and overlays reuse it.
   */
  private renderShadowMap(camera: Camera, items: readonly RenderItem[], batches: readonly InstancedMeshBatch[]): void {
    const gl = this.gl;
    const sun = this.sunDirection;
    const settings = SHADOW_SETTINGS[this.quality];
    // No map on low quality, with the sun at the horizon, or when shadows would not show.
    this.shadowsLive = settings.mapSize > 0 && sun[1] > 0.08 && this.shadowStrength > 0.02;
    if (!this.shadowsLive) return;

    const radius = shadowFocus(this.shadowCenter, camera.position, camera.target, settings.radiusM, SHADOW_MAX_RADIUS_M);
    const sunDir = { x: sun[0], y: sun[1], z: sun[2] };
    const fr = fitShadowFrustum(this.shadowFrustum, sunDir, this.shadowCenter, radius, this.shadowMap.size, SHADOW_DEPTH_M);
    const sm = this.shadowMap;
    sm.begin();
    let drawCalls = 0;

    gl.useProgram(sm.program);
    gl.uniformMatrix4fv(sm.uLightViewProj, false, fr.viewProj);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.castShadow === false) continue;
      if (!isSphereInFrustum(fr.frustum, item.boundingCenter, item.mesh.boundingRadius * item.boundingScale)) continue;
      gl.uniformMatrix4fv(sm.uModel, false, item.worldMatrix);
      gl.bindVertexArray(item.mesh.vao);
      gl.drawElements(gl.TRIANGLES, item.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
      drawCalls++;
    }

    gl.useProgram(sm.instancedProgram);
    gl.uniformMatrix4fv(sm.uLightViewProjInstanced, false, fr.viewProj);
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      if (!batch.castShadow || batch.instanceCount <= 0) continue;
      gl.bindVertexArray(batch.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, batch.mesh.indexCount, gl.UNSIGNED_SHORT, 0, batch.instanceCount);
      drawCalls++;
    }

    gl.bindVertexArray(null);
    sm.end();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.lastDrawCalls += drawCalls;
  }

  public renderFrame(
    camera: Camera,
    items: readonly RenderItem[],
    batches: readonly InstancedMeshBatch[],
  ): void {
    const gl = this.gl;
    this.lastDrawCalls = 0;
    this.lastCulledCount = 0;
    this.renderShadowMap(camera, items, batches);
    const fc = this.fog.color;
    gl.clearColor(fc[0], fc[1], fc[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawScene(camera, items, batches);
  }

  /** Draw items over what is already on the canvas, never hidden by it (editor gizmos). */
  public renderOverlay(camera: Camera, items: readonly RenderItem[]): void {
    const gl = this.gl;
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.drawScene(camera, items, []);
  }

  /**
   * Draw the scene again into a rectangle of the canvas (a rear-view mirror).
   * `rect` is in fractions of the canvas, measured from the top-left. With
   * `mirrored`, left and right swap like a real mirror.
   */
  public renderInset(
    camera: Camera,
    items: readonly RenderItem[],
    batches: readonly InstancedMeshBatch[],
    rect: Readonly<{ x: number; y: number; w: number; h: number }>,
    mirrored: boolean,
  ): void {
    const gl = this.gl;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const px = Math.round(rect.x * cw);
    const pw = Math.max(1, Math.round(rect.w * cw));
    const ph = Math.max(1, Math.round(rect.h * ch));
    const py = ch - Math.round(rect.y * ch) - ph; // GL's origin is bottom-left
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(px, py, pw, ph);
    gl.viewport(px, py, pw, ph);
    const fc = this.fog.color;
    gl.clearColor(fc[0], fc[1], fc[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // Flipping x reverses triangle winding, so the front faces flip too.
    if (mirrored) gl.frontFace(gl.CW);
    this.drawScene(camera, items, batches);
    if (mirrored) gl.frontFace(gl.CCW);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, cw, ch);
  }

  private drawScene(
    camera: Camera,
    items: readonly RenderItem[],
    batches: readonly InstancedMeshBatch[],
  ): void {
    const gl = this.gl;
    let drawCalls = 0;
    let culled = 0;

    gl.useProgram(this.standardProgram);
    this.applySharedUniforms(this.stdUniforms, camera);
    gl.activeTexture(gl.TEXTURE0);

    let activeTex: WebGLTexture | null = null;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.shadowOnly) continue;
      const radius = item.mesh.boundingRadius * item.boundingScale;
      if (!isSphereInFrustum(camera.frustum, item.boundingCenter, radius)) {
        culled++;
        continue;
      }

      if (item.texture !== activeTex) {
        gl.bindTexture(gl.TEXTURE_2D, item.texture);
        activeTex = item.texture;
      }

      gl.uniformMatrix4fv(this.stdUniforms.uModel, false, item.worldMatrix);
      gl.uniform4fv(this.stdUniforms.uTint, item.tint);
      gl.uniform1f(this.stdUniforms.uReflectStrength, item.reflectStrength ?? 0);

      gl.bindVertexArray(item.mesh.vao);
      gl.drawElements(gl.TRIANGLES, item.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
      drawCalls++;
    }

    if (batches.length > 0) {
      gl.useProgram(this.instancedProgram);
      this.applySharedUniforms(this.instUniforms, camera);
      gl.activeTexture(gl.TEXTURE0);

      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        if (batch.instanceCount <= 0) continue;

        if (batch.texture !== activeTex) {
          gl.bindTexture(gl.TEXTURE_2D, batch.texture);
          activeTex = batch.texture;
        }

        gl.bindVertexArray(batch.vao);
        gl.drawElementsInstanced(
          gl.TRIANGLES,
          batch.mesh.indexCount,
          gl.UNSIGNED_SHORT,
          0,
          batch.instanceCount,
        );
        drawCalls++;
      }
    }

    gl.bindVertexArray(null);
    this.lastDrawCalls += drawCalls;
    this.lastCulledCount += culled;
  }

  /** Hand over textures created elsewhere (e.g. the procedural set) so dispose() frees them too. */
  public adoptTextures(textures: Iterable<WebGLTexture>): void {
    for (const t of textures) this.gpu.texture(t);
  }

  /** Number of GPU buffers, vertex arrays and textures still alive (for leak checks). */
  public get liveGpuObjects(): number {
    return this.gpu.liveCount;
  }

  public dispose(): void {
    const gl = this.gl;
    this.gpu.disposeAll();
    this.shadowMap.dispose();
    gl.deleteProgram(this.standardProgram);
    gl.deleteProgram(this.instancedProgram);
  }
}

export function createIdentityMat4(): Mat4 {
  return mat4.create();
}

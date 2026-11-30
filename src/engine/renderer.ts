import { isSphereInFrustum, mat4, Mat4, Vec3 } from './math';
import { MeshData } from './mesh';
import { Camera } from './scene';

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
  data: Float32Array; // 20 floats per instance: 16 (mat4) + 4 (vec4 rgba tint)
}

export interface RenderItem {
  mesh: GPUMesh;
  texture: WebGLTexture;
  worldMatrix: Mat4;
  tint: [number, number, number, number];
  boundingCenter: Vec3;
  boundingScale: number;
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
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;

out vec2 vUv;
out vec3 vLightingColor;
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
  vec3 lit = ambient + uSunColor * ndotl;

  vLightingColor = aColor * tint.rgb * lit;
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
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uFogDensity;
uniform int uUseExpFog;

in vec2 vUv;
in vec3 vLightingColor;
in float vViewDist;
in float vAlpha;

out vec4 fragColor;

void main() {
  vec4 texel = texture(uTexture, vUv);
  vec3 shaded = texel.rgb * vLightingColor;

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
  uCameraPos: WebGLUniformLocation | null;
  uSunDir: WebGLUniformLocation | null;
  uSunColor: WebGLUniformLocation | null;
  uSkyColor: WebGLUniformLocation | null;
  uGroundColor: WebGLUniformLocation | null;
  uTexture: WebGLUniformLocation | null;
  uFogColor: WebGLUniformLocation | null;
  uFogNear: WebGLUniformLocation | null;
  uFogFar: WebGLUniformLocation | null;
  uFogDensity: WebGLUniformLocation | null;
  uUseExpFog: WebGLUniformLocation | null;
  uModel: WebGLUniformLocation | null;
  uTint: WebGLUniformLocation | null;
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
    uCameraPos: gl.getUniformLocation(prog, 'uCameraPos'),
    uSunDir: gl.getUniformLocation(prog, 'uSunDir'),
    uSunColor: gl.getUniformLocation(prog, 'uSunColor'),
    uSkyColor: gl.getUniformLocation(prog, 'uSkyColor'),
    uGroundColor: gl.getUniformLocation(prog, 'uGroundColor'),
    uTexture: gl.getUniformLocation(prog, 'uTexture'),
    uFogColor: gl.getUniformLocation(prog, 'uFogColor'),
    uFogNear: gl.getUniformLocation(prog, 'uFogNear'),
    uFogFar: gl.getUniformLocation(prog, 'uFogFar'),
    uFogDensity: gl.getUniformLocation(prog, 'uFogDensity'),
    uUseExpFog: gl.getUniformLocation(prog, 'uUseExpFog'),
    uModel: gl.getUniformLocation(prog, 'uModel'),
    uTint: gl.getUniformLocation(prog, 'uTint'),
  };
}

export class WebGL2Renderer {
  public readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;

  private standardProgram: WebGLProgram;
  private instancedProgram: WebGLProgram;
  private stdUniforms: ProgramUniforms;
  private instUniforms: ProgramUniforms;

  public retroResolutionScale = 1.0; // 1.0 = native crisp; 0.5 = 1999 3dfx low-res mode
  public fog: FogSettings = {
    color: [0.56, 0.72, 0.88],
    near: 55,
    far: 225,
    density: 0.0085,
    useExpFog: false,
  };

  public sunDirection: [number, number, number] = [0.52, 0.76, 0.39];
  public sunColor: [number, number, number] = [1.05, 0.99, 0.88];
  public skyAmbient: [number, number, number] = [0.46, 0.56, 0.72];
  public groundAmbient: [number, number, number] = [0.24, 0.25, 0.28];

  public lastDrawCalls = 0;
  public lastCulledCount = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false, // Crisp 1999 hardware edge aesthetic
      alpha: false,
      depth: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 is not supported in this browser.');
    }
    this.gl = gl;

    this.standardProgram = linkProgram(gl, buildVertexShader(false), FRAGMENT_SHADER);
    this.instancedProgram = linkProgram(gl, buildVertexShader(true), FRAGMENT_SHADER);
    this.stdUniforms = getUniforms(gl, this.standardProgram);
    this.instUniforms = getUniforms(gl, this.instancedProgram);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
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
    gl.bindVertexArray(vao);

    const vboPos = this.createAttribBuffer(0, 3, data.positions);
    const vboNorm = this.createAttribBuffer(1, 3, data.normals);
    const vboUv = this.createAttribBuffer(2, 2, data.uvs);
    const vboCol = this.createAttribBuffer(3, 3, data.colors);

    const ibo = gl.createBuffer();
    if (!ibo) throw new Error('Failed to create IBO');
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
    gl.uniform3f(u.uCameraPos, camera.position.x, camera.position.y, camera.position.z);

    // Normalize sun direction
    const sx = this.sunDirection[0];
    const sy = this.sunDirection[1];
    const sz = this.sunDirection[2];
    const sl = Math.hypot(sx, sy, sz) || 1;
    gl.uniform3f(u.uSunDir, sx / sl, sy / sl, sz / sl);

    gl.uniform3fv(u.uSunColor, this.sunColor);
    gl.uniform3fv(u.uSkyColor, this.skyAmbient);
    gl.uniform3fv(u.uGroundColor, this.groundAmbient);

    gl.uniform3fv(u.uFogColor, this.fog.color);
    gl.uniform1f(u.uFogNear, this.fog.near);
    gl.uniform1f(u.uFogFar, this.fog.far);
    gl.uniform1f(u.uFogDensity, this.fog.density);
    gl.uniform1i(u.uUseExpFog, this.fog.useExpFog ? 1 : 0);
    gl.uniform1i(u.uTexture, 0);
  }

  public renderFrame(
    camera: Camera,
    items: readonly RenderItem[],
    batches: readonly InstancedMeshBatch[],
  ): void {
    const gl = this.gl;
    const fc = this.fog.color;
    gl.clearColor(fc[0], fc[1], fc[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    let drawCalls = 0;
    let culled = 0;

    // 1. Standard non-instanced items with frustum culling
    gl.useProgram(this.standardProgram);
    this.applySharedUniforms(this.stdUniforms, camera);
    gl.activeTexture(gl.TEXTURE0);

    let activeTex: WebGLTexture | null = null;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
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

      gl.bindVertexArray(item.mesh.vao);
      gl.drawElements(gl.TRIANGLES, item.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
      drawCalls++;
    }

    // 2. Instanced batches (drawElementsInstanced)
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
    this.lastDrawCalls = drawCalls;
    this.lastCulledCount = culled;
  }

  public dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.standardProgram);
    gl.deleteProgram(this.instancedProgram);
  }
}

export function createIdentityMat4(): Mat4 {
  return mat4.create();
}

import { ProgramSet } from './programs';
import { type Frustum, isSphereInFrustum, mat4, Mat4, Vec3 } from '@metro/sim/engine/math';
import { INSTANCE_FLOATS, type InstanceCell, sortIntoCells, visibleRuns } from './instanceCells';
import { MeshData } from './mesh';
import { WeatherMode } from './particles';
import { GpuResourceTracker } from './gpuResources';
import { bindMesh, InstancedItems } from './instancedItems';
import { Camera } from '@metro/sim/engine/scene';
import { createShadowFrustum, fitShadowFrustum, ShadowMap, shadowFocus, SHADOW_PROGRAMS } from './shadowMap';
import type { BeaconState } from './lampKinds';
import { applyThemeAtmosphere, Environment, environmentFor, ThemeAtmosphere, TimeOfDay } from './environment';
import {
  buildSceneVertexShader,
  getSceneUniforms,
  LAMP_ATTRIB,
  MATERIAL_KIND_ID,
  MaterialKind,
  PAINT_ATTRIB,
  SCENE_FRAGMENT_SHADER,
  SceneUniforms,
} from './sceneShader';
import { ItemUniforms } from './uniformValues';
import { SceneLightSet } from './lights';
import { SkyPass, SKY_PROGRAMS } from './sky';
import { MistPass, MIST_PROGRAMS } from './mist';
import { SMOKE_PROGRAMS, SmokePass } from './smokePass';
import { StreakPass, STREAK_PROGRAMS } from './streaks';
import { ColorGrade, NEUTRAL_GRADE, NO_SPEED_BLUR, PostProcessor, POST_PROGRAMS, SpeedBlur } from './postProcess';

export type { TimeOfDay } from './environment';

/**
 * One switch for the costly effects. Low keeps the 1999 look and cost (blob
 * shadows under cars, a few lights, no post-processing); medium and high add
 * sun shadow maps, more lights and the post-processing pass.
 */
export type GraphicsQuality = 'low' | 'medium' | 'high';
export const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ['low', 'medium', 'high'];

/** What each quality turns on. Shadow map size 0 means blob shadows. */
export const QUALITY_SETTINGS: Readonly<
  Record<GraphicsQuality, { shadowMapSize: number; shadowRadiusM: number; lights: number; post: 'off' | 'medium' | 'high' }>
> = {
  low: { shadowMapSize: 0, shadowRadiusM: 0, lights: 6, post: 'off' },
  medium: { shadowMapSize: 1024, shadowRadiusM: 70, lights: 10, post: 'medium' },
  high: { shadowMapSize: 2048, shadowRadiusM: 95, lights: 16, post: 'high' },
};
const NO_DEFORM: readonly number[] = [0, 0, 0, 0];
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
  /** Which vertices are lamps, on a mesh that has any. */
  vboLamp?: WebGLBuffer;
  /** Which vertices have one of the item's own colors, on a mesh that has any. */
  vboPaint?: WebGLBuffer;
  ibo: WebGLBuffer;
  indexCount: number;
  /** On a car with its four wheels baked in: the indices of each, at the end. */
  wheelIndices?: number;
  /** A simpler one, drawn instead from `DrawLimits.simpleFromM` on. */
  far?: GPUMesh;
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
  /** Which instances stand in which square of the map (`uploadInCells`); without them all are drawn. */
  cells?: InstanceCell[];
  /** The first instance its vertex array points at now. */
  pointedAt: number;
  /** Drawn into the sun's shadow map (crates, poles, signals); false for stripes and particles. */
  castShadow: boolean;
  /** 0..1: glows at its own colour (lamp heads at night). */
  emissive: number;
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
  /** Drawn in one call with all others of its mesh. Only for plain things: of an item's looks just the tint and `colors` count. */
  instanced?: boolean;
  /** The colors for the parts of its mesh that have none of their own (`paint`), for an `instanced` item. */
  colors?: ReadonlyArray<readonly [number, number, number]>;
  /** Only drawn into the shadow map, not seen (the car's body while in the cockpit view). */
  shadowOnly?: boolean;
  /** Office facades: their texture marks windows that light up after dark. */
  litWindows?: boolean;
  /** 0..1: glows at its own colour. */
  emissive?: number;
  /** Modern PBR shader layer selection (Phase 2). */
  materialKind?: MaterialKind;
  /** Localized quadrant vertex deformation [front, rear, left, right] (0..1). */
  deform?: [number, number, number, number];
  /** Thermal brake rotor heat glow (0..1). */
  brakeHeat?: number;
  /** Lower-panel mud & grime accumulation (0..1). */
  mudGrime?: number;
  /** Standing puddle thickness on road surfaces (0..1). */
  puddleDepth?: number;
  /** Bayer 4x4 dithered LOD crossfade opacity (0..1, default 1). */
  lodFade?: number;
  /** Automotive glass tint opacity (0..1, default 0.35). */
  glassTint?: number;
  /** PBR surface roughness override (0.05..0.98). */
  roughness?: number;
  /** PBR surface metallic override (0..1). */
  metallic?: number;
  /** PBR dielectric clearcoat layer strength (0..1). */
  clearcoat?: number;
  /** Skip linear fog max-distance culling (used for horizon vistas and outer terrain rings). */
  noDistanceCull?: boolean;
  /** Per-item taillight braking glow override (0..1; defaults to renderer brakingIntensity). */
  braking?: number;
  /** Per-item amber turn-signal / hazard blinker (-1 left, 0 off, 1 right, 2 hazards). */
  signalState?: number;
  /** Which half of a police roof bar is lit (default none). */
  beacon?: BeaconState;
  /** Per-item headlight/taillight running override (0..1; defaults to renderer headlightPower); -1 for a wreck, whose lamps and light bar are all dead. */
  headlightsOn?: number;
  /** Which of the wheels baked into its mesh is left out (0..3), for a wreck. */
  lostWheel?: number;
}

/** How far things are drawn; the game's own are in the content (`DrawDistance`). */
export interface DrawLimits {
  cellM: number;
  pastHazeM: number;
  joinTriangles: number;
  simpleFromM: number;
  farM: Readonly<Partial<Record<GraphicsQuality, number>>>;
}

/** Draws an item's mesh, but for the wheel it has lost. */
function drawItem(gl: WebGL2RenderingContext, mesh: GPUMesh, lostWheel: number | undefined): void {
  if (lostWheel === undefined || !mesh.wheelIndices) {
    gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0);
    return;
  }
  const from = mesh.indexCount - (4 - lostWheel) * mesh.wheelIndices;
  const after = from + mesh.wheelIndices;
  gl.drawElements(gl.TRIANGLES, from, gl.UNSIGNED_SHORT, 0);
  if (after < mesh.indexCount) gl.drawElements(gl.TRIANGLES, mesh.indexCount - after, gl.UNSIGNED_SHORT, after * Uint16Array.BYTES_PER_ELEMENT);
}

/** `DrawLimits.simpleFromM` goes for this view; one half as wide shows things twice as big. */
const USUAL_VIEW_DEG = 62;

/** The mesh to draw an item with: its simpler one, if it has any and looks small enough in this view. */
export function meshInView({ mesh, boundingCenter: c }: Pick<RenderItem, 'mesh' | 'boundingCenter'>, camera: Pick<Camera, 'position' | 'fovDeg'>, simpleFromM: number): GPUMesh {
  if (!mesh.far) return mesh;
  const p = camera.position;
  const from = (simpleFromM * Math.tan((USUAL_VIEW_DEG * Math.PI) / 360)) / Math.tan((camera.fovDeg * Math.PI) / 360);
  return (c.x - p.x) ** 2 + (c.y - p.y) ** 2 + (c.z - p.z) ** 2 >= from * from ? mesh.far : mesh;
}

export function meshByteSize(data: MeshData): number {
  return (
    data.positions.byteLength +
    data.normals.byteLength +
    data.uvs.byteLength +
    data.colors.byteLength +
    (data.lamps?.byteLength ?? 0) +
    (data.paints?.byteLength ?? 0) +
    data.indices.byteLength
  );
}

export interface FogSettings {
  color: [number, number, number];
  near: number;
  far: number;
  density: number;
  useExpFog: boolean;
}

function sceneContext(canvas: HTMLCanvasElement): WebGL2RenderingContext {
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    alpha: false,
    depth: true,
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 is not supported in this browser.');
  return gl;
}

/** Starts every program the renderer needs, all at once; pass the set to its constructor when they are ready. */
export function startRendererPrograms(canvas: HTMLCanvasElement): ProgramSet {
  const scene = [false, true].map((instanced) => ({ vs: buildSceneVertexShader(instanced), fs: SCENE_FRAGMENT_SHADER }));
  return new ProgramSet(sceneContext(canvas), [...scene, ...SHADOW_PROGRAMS, ...SKY_PROGRAMS, ...MIST_PROGRAMS, ...SMOKE_PROGRAMS, ...STREAK_PROGRAMS, ...POST_PROGRAMS]);
}

export class WebGL2Renderer {
  public readonly gl: WebGL2RenderingContext;
  private readonly gpu: GpuResourceTracker;
  private readonly canvas: HTMLCanvasElement;

  private readonly standardProgram: WebGLProgram;
  private readonly instancedProgram: WebGLProgram;
  private readonly stdUniforms: SceneUniforms;
  private readonly instUniforms: SceneUniforms;
  private readonly stdOwn: ItemUniforms;
  private readonly instOwn: ItemUniforms;

  public retroResolutionScale = 1.0;
  /** The share of the full width and height that is drawn; call `resize` after a change. */
  public sharpness = 1;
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
  /** 0..1 player braking/handbrake intensity for HDR taillight boost. */
  public brakingIntensity = 0;

  /** The current time of day and weather, worked out by `applyEnvironment`. */
  public environment: Environment = environmentFor('noon', 'clear');
  /** The night's lights for this frame: filled by the render system before `renderFrame`. */
  public readonly lights = new SceneLightSet();
  /** The level's theme grade (post-processing). */
  public grade: ColorGrade = { ...NEUTRAL_GRADE, tint: [...NEUTRAL_GRADE.tint], lift: [...NEUTRAL_GRADE.lift] };
  /** The level's theme: its sky and fog tint the time of day's (set before `applyEnvironment`). */
  public atmosphere: ThemeAtmosphere | null = null;
  /** Draw the sky gradient behind the city (the editor's plan-like 3D view may turn it off). */
  public skyEnabled = true;

  /** How far the city is drawn (set before it is built). */
  public drawLimits: DrawLimits = { cellM: Infinity, pastHazeM: 85, joinTriangles: 0, simpleFromM: Infinity, farM: {} };

  public lastDrawCalls = 0;
  public lastTriangles = 0;
  public lastCulledCount = 0;

  private quality: GraphicsQuality;
  private readonly shadowMap: ShadowMap;
  private readonly shadowFrustum = createShadowFrustum();
  private readonly shadowCenter = { x: 0, y: 0, z: 0 };
  /** How dark full shadow is (0..1): set from time of day and weather; clouds soften it. */
  public shadowStrength = 0.72;
  /** Whether a shadow map was drawn this frame (false on low quality or with no sun). */
  private shadowsLive = false;
  private readonly sky: SkyPass;
  /** Road spray: what it was last handed is drawn over the solid things of every view. */
  public readonly mist: MistPass;
  public readonly smoke: SmokePass;
  public readonly streaks: StreakPass;
  private readonly post: PostProcessor;
  /** The frame is being drawn into the post-processing target (shown by `present`). */
  private postActive = false;
  /** Blur toward the edges of the picture (medium and high quality); insets stay sharp. */
  public readonly speedBlur: SpeedBlur = { ...NO_SPEED_BLUR };
  /** Where an inset was drawn this frame: left, bottom, right, top, 0..1 from the bottom left. */
  private readonly insetBox: [number, number, number, number] = [0, 0, 0, 0];
  private readonly invViewProj = mat4.create();
  private readonly runs: number[] = [];
  private readonly instanced: InstancedItems;
  private readonly passInstanced: RenderItem[] = [];
  private readonly passVehicle: RenderItem[] = [];
  private readonly passTransparent: Array<{ item: RenderItem; distSq: number }> = [];

  constructor(canvas: HTMLCanvasElement, programs: ProgramSet = startRendererPrograms(canvas), quality: GraphicsQuality = 'high') {
    this.canvas = canvas;
    this.quality = quality;
    const gl = sceneContext(canvas);
    this.gl = gl;
    this.gpu = new GpuResourceTracker(gl);
    this.instanced = new InstancedItems(gl, this.gpu);

    const link = (vs: string, fs: string) => programs.take(vs, fs);
    this.standardProgram = link(buildSceneVertexShader(false), SCENE_FRAGMENT_SHADER);
    this.instancedProgram = link(buildSceneVertexShader(true), SCENE_FRAGMENT_SHADER);
    this.stdUniforms = getSceneUniforms(gl, this.standardProgram);
    this.instUniforms = getSceneUniforms(gl, this.instancedProgram);
    this.stdOwn = new ItemUniforms(gl, this.stdUniforms);
    this.instOwn = new ItemUniforms(gl, this.instUniforms);
    this.shadowMap = new ShadowMap(gl, link, QUALITY_SETTINGS[this.quality].shadowMapSize || 1);
    this.sky = new SkyPass(gl, link);
    this.mist = new MistPass(gl, link);
    this.smoke = new SmokePass(gl, link);
    this.streaks = new StreakPass(gl, link);
    this.post = new PostProcessor(gl, link);
    this.lights.limit = QUALITY_SETTINGS[this.quality].lights;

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
    return QUALITY_SETTINGS[this.quality].shadowMapSize > 0;
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    const q = QUALITY_SETTINGS[quality];
    this.shadowMap.resize(q.shadowMapSize || 1);
    this.lights.limit = q.lights;
  }

  public applyEnvironment(timeOfDay: TimeOfDay, weather: WeatherMode): void {
    const env = applyThemeAtmosphere(environmentFor(timeOfDay, weather, this.fogEnabled), this.atmosphere);
    this.environment = env;
    this.sunDirection = [...env.sunDirection];
    this.sunColor = [...env.sunColor];
    this.skyAmbient = [...env.skyAmbient];
    this.groundAmbient = [...env.groundAmbient];
    this.fog.color = [...env.fogColor];
    this.fog.near = env.fogNear;
    this.fog.far = env.fogFar;
    this.headlightPower = env.headlightPower;
    this.shadowStrength = env.shadowStrength;
  }

  public resize(widthCss: number, heightCss: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = this.retroResolutionScale * this.sharpness;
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
    const vboLamp = data.lamps ? this.createAttribBuffer(LAMP_ATTRIB, 1, data.lamps) : undefined;
    const vboPaint = data.paints ? this.createAttribBuffer(PAINT_ATTRIB, 1, data.paints) : undefined;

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
      ...(vboLamp ? { vboLamp } : {}),
      ...(vboPaint ? { vboPaint } : {}),
      ibo,
      indexCount: data.indices.length,
      wheelIndices: data.wheelIndices,
      ...(data.far ? { far: this.uploadMesh(data.far) } : {}),
      boundingRadius: data.boundingRadius,
    };
  }

  public releaseMesh(mesh: GPUMesh | null | undefined): void {
    if (!mesh) return;
    this.releaseMesh(mesh.far);
    this.instanced.release(mesh);
    this.gpu.releaseVao(mesh.vao);
    this.gpu.releaseBuffer(mesh.vboPos);
    this.gpu.releaseBuffer(mesh.vboNorm);
    this.gpu.releaseBuffer(mesh.vboUv);
    this.gpu.releaseBuffer(mesh.vboCol);
    if (mesh.vboLamp) this.gpu.releaseBuffer(mesh.vboLamp);
    if (mesh.vboPaint) this.gpu.releaseBuffer(mesh.vboPaint);
    this.gpu.releaseBuffer(mesh.ibo);
  }

  public releaseTexture(texture: WebGLTexture | null | undefined): void {
    this.gpu.releaseTexture(texture);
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

    bindMesh(gl, mesh);

    const data = new Float32Array(maxInstances * INSTANCE_FLOATS);
    const instanceBuffer = gl.createBuffer();
    if (!instanceBuffer) throw new Error('Failed to create instance buffer');
    this.gpu.buffer(instanceBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);

    for (let loc = 4; loc <= 8; loc++) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribDivisor(loc, 1);
    }
    this.pointInstancesAt(0);

    gl.bindVertexArray(null);

    return {
      mesh,
      texture,
      instanceBuffer,
      vao,
      maxInstances,
      instanceCount: 0,
      data,
      pointedAt: 0,
      castShadow: true,
      emissive: 0,
    };
  }

  public setInstanceTransform(
    batch: InstancedMeshBatch,
    index: number,
    worldMatrix: Mat4,
    tint: [number, number, number, number] = [1, 1, 1, 1],
  ): void {
    const offset = index * INSTANCE_FLOATS;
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
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.data.subarray(0, batch.instanceCount * INSTANCE_FLOATS));
  }

  /** Like `uploadInstancedBatch`, for things that stay where they are: sorted by map square, so that each view draws only those it sees. */
  public uploadInCells(batch: InstancedMeshBatch, count: number): void {
    batch.cells = sortIntoCells(batch.data, Math.min(count, batch.maxInstances), batch.mesh.boundingRadius, this.drawLimits.cellM);
    this.uploadInstancedBatch(batch, count);
  }

  /** The bound vertex array reads its instances from `first` on (WebGL2 has no first instance in a draw call). */
  private pointInstancesAt(first: number): void {
    const gl = this.gl;
    const stride = INSTANCE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
    for (let i = 0; i < 5; i++) gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, stride, first * stride + i * 16);
  }

  private drawInstanced(items: readonly RenderItem[], useTexture?: (texture: WebGLTexture) => void): number {
    for (const item of items) this.lastTriangles += item.mesh.indexCount / 3;
    return this.instanced.draw(items, useTexture);
  }

  /** Draws what a view sees of a batch: all of it, or the squares inside `planes` and within `farM` of `eye`. Returns the draw calls. */
  private drawBatch(batch: InstancedMeshBatch, planes: Frustum, eye: Readonly<Vec3> | null, farM: number): number {
    const gl = this.gl;
    const { mesh } = batch;
    const { runs } = this;
    let n = 1;
    runs[0] = 0;
    runs[1] = batch.instanceCount;
    if (batch.cells) n = visibleRuns(batch.cells, planes, eye, farM, (this.drawLimits.joinTriangles * 3) / mesh.indexCount, runs);
    if (n === 0) return 0;
    gl.bindVertexArray(batch.vao);
    for (let i = 0; i < n; i++) {
      const [from, count] = [runs[i * 2], runs[i * 2 + 1]];
      if (from !== batch.pointedAt) {
        gl.bindBuffer(gl.ARRAY_BUFFER, batch.instanceBuffer);
        this.pointInstancesAt(from);
        batch.pointedAt = from;
      }
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0, count);
      this.lastTriangles += (mesh.indexCount / 3) * count;
    }
    return n;
  }

  private applySharedUniforms(u: SceneUniforms, own: ItemUniforms, camera: Camera): void {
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

    const lights = this.lights;
    gl.uniform1i(u.uLightCount, lights.count);
    if (lights.count > 0) {
      gl.uniform4fv(u.uLightPos, lights.positions);
      gl.uniform4fv(u.uLightColor, lights.colors);
      gl.uniform4fv(u.uLightDir, lights.directions);
    }
    const env = this.environment;
    gl.uniform1f(u.uWetness, env.wetness);
    gl.uniform1f(u.uSnowCover, env.snowCover);
    gl.uniform3f(u.uSkyReflect, env.zenithColor[0] * 0.5 + env.fogColor[0] * 0.5, env.zenithColor[1] * 0.5 + env.fogColor[1] * 0.5, env.zenithColor[2] * 0.5 + env.fogColor[2] * 0.5);
    gl.uniform1f(u.uTime, (performance.now() * 0.001) % 3600);

    // Phase 2 modern PBR shared defaults (overridden per RenderItem in standard draw loop).
    gl.uniform1i(u.uPbrEnabled, this.quality === 'low' ? 0 : 1);
    own.reflectStrength.set(0);
    own.emissive.set(0);
    own.windowGlow.set(0);
    own.materialKind.set(MATERIAL_KIND_ID.standard);
    own.deform.set(NO_DEFORM);
    own.brakeHeat.set(0);
    own.mudGrime.set(0);
    own.puddleDepth.set(env.wetness * 0.85);
    own.lodFade.set(1);
    own.glassTint.set(0.35);
    own.roughness.set(0.78);
    own.metallic.set(0);
    own.clearcoat.set(0);
    own.headlightsOn.set(Math.min(1, Math.max(0, this.headlightPower)));
    own.braking.set(Math.min(1, Math.max(0, this.brakingIntensity)));
    own.signalState.set(0);
    own.beacon.set(0);
  }

  /**
   * Draw every caster into the sun's shadow map, in a box around where the
   * camera looks. Once a frame: the mirror and overlays reuse it.
   */
  private renderShadowMap(camera: Camera, items: readonly RenderItem[], batches: readonly InstancedMeshBatch[]): void {
    const gl = this.gl;
    const sun = this.sunDirection;
    const settings = QUALITY_SETTINGS[this.quality];
    // No map on low quality, with the sun at the horizon, or when shadows would not show.
    this.shadowsLive = settings.shadowMapSize > 0 && sun[1] > 0.08 && this.shadowStrength > 0.02;
    if (!this.shadowsLive) return;

    const radius = shadowFocus(this.shadowCenter, camera.position, camera.target, settings.shadowRadiusM, SHADOW_MAX_RADIUS_M);
    const sunDir = { x: sun[0], y: sun[1], z: sun[2] };
    const fr = fitShadowFrustum(this.shadowFrustum, sunDir, this.shadowCenter, radius, this.shadowMap.size, SHADOW_DEPTH_M);
    const sm = this.shadowMap;
    sm.begin();
    let drawCalls = 0;

    gl.useProgram(sm.program);
    gl.uniformMatrix4fv(sm.uLightViewProj, false, fr.viewProj);
    const instanced = this.passInstanced;
    instanced.length = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.castShadow === false) continue;
      if (!isSphereInFrustum(fr.frustum, item.boundingCenter, item.mesh.boundingRadius * item.boundingScale)) continue;
      if (item.instanced) {
        instanced.push(item);
        continue;
      }
      gl.uniformMatrix4fv(sm.uModel, false, item.worldMatrix);
      const mesh = meshInView(item, camera, this.drawLimits.simpleFromM);
      gl.bindVertexArray(mesh.vao);
      drawItem(gl, mesh, item.lostWheel);
      this.lastTriangles += mesh.indexCount / 3;
      drawCalls++;
    }

    gl.useProgram(sm.instancedProgram);
    gl.uniformMatrix4fv(sm.uLightViewProjInstanced, false, fr.viewProj);
    drawCalls += this.drawInstanced(instanced);
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      if (!batch.castShadow || batch.instanceCount <= 0) continue;
      // By the light's box alone: what is out of view can still throw a shadow into it.
      drawCalls += this.drawBatch(batch, fr.frustum, null, Infinity);
    }

    gl.bindVertexArray(null);
    sm.end();
    this.lastDrawCalls += drawCalls;
  }

  /** Sky gradient, sun and stars behind everything in the current viewport. */
  private drawSky(camera: Camera): void {
    if (!this.skyEnabled) return;
    if (!mat4.invert(this.invViewProj, camera.viewProjMatrix)) return;
    const env = this.environment;
    this.sky.draw(
      this.invViewProj,
      camera.position,
      this.fog.color,
      env.zenithColor,
      this.sunDirection,
      env.sunColor,
      env.sunDisc,
      env.stars,
    );
  }

  /**
   * Draw the world: the sun's shadow map, then sky and scene into the
   * post-processing target (or straight onto the canvas on low quality).
   * Call `present()` once everything for the frame is drawn (mirror, overlays).
   */
  public renderFrame(
    camera: Camera,
    items: readonly RenderItem[],
    batches: readonly InstancedMeshBatch[],
  ): void {
    const gl = this.gl;
    this.lastDrawCalls = 0;
    this.lastTriangles = 0;
    this.lastCulledCount = 0;
    this.insetBox.fill(0);
    this.instanced.beginFrame();
    this.renderShadowMap(camera, items, batches);
    this.postActive = QUALITY_SETTINGS[this.quality].post !== 'off';
    if (this.postActive) {
      this.post.begin(this.canvas.width, this.canvas.height);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
    const fc = this.fog.color;
    gl.clearColor(fc[0], fc[1], fc[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawSky(camera);
    this.drawScene(camera, items, batches);
    this.drawMist(camera);
  }

  private drawMist(camera: Camera): void {
    const { skyAmbient: sky, sunColor: sun, fog } = this;
    const lit = (i: 0 | 1 | 2) => Math.min(1, sky[i] * 1.15 + sun[i] * 0.3);
    if (this.mist.draw(camera, { color: [lit(0), lit(1), lit(2)], fogNear: fog.near, fogFar: fog.far })) this.lastDrawCalls++;
    const [sx, sy, sz] = this.sunDirection;
    const far = Math.hypot(sx, sy, sz) || 1;
    if (this.smoke.draw(camera, { sun, sunDir: [sx / far, sy / far, sz / far], sky, ground: this.groundAmbient, fogNear: fog.near, fogFar: fog.far })) this.lastDrawCalls++;
    // Never darker than the air behind it, or it would not show at night.
    if (this.streaks.draw(camera, [0.55 + 0.45 * lit(0), 0.55 + 0.45 * lit(1), 0.55 + 0.45 * lit(2)])) this.lastDrawCalls++;
  }

  /** Put the frame on the canvas: bloom, the theme's grade and anti-aliasing (nothing on low quality). */
  public present(): void {
    if (!this.postActive) return;
    this.postActive = false;
    const env = this.environment;
    this.post.present(QUALITY_SETTINGS[this.quality].post, this.grade, env.bloom, env.bloomThreshold, this.speedBlur, this.insetBox);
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
    [this.insetBox[0], this.insetBox[1], this.insetBox[2], this.insetBox[3]] = [px / cw, py / ch, (px + pw) / cw, (py + ph) / ch];
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(px, py, pw, ph);
    gl.viewport(px, py, pw, ph);
    const fc = this.fog.color;
    gl.clearColor(fc[0], fc[1], fc[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawSky(camera);
    // Flipping x reverses triangle winding, so the front faces flip too.
    if (mirrored) gl.frontFace(gl.CW);
    this.drawScene(camera, items, batches);
    this.drawMist(camera);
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
    const hazeEndM = this.fog.far + this.drawLimits.pastHazeM;
    const u = this.stdUniforms;
    const own = this.stdOwn;
    const windowGlow = this.environment.windowGlow;

    gl.useProgram(this.standardProgram);
    this.applySharedUniforms(u, own, camera);
    gl.activeTexture(gl.TEXTURE0);

    let activeTex: WebGLTexture | null = null;
    const defaultBraking = Math.min(1, Math.max(0, this.brakingIntensity));
    const defaultHeadlights = Math.min(1, Math.max(0, this.headlightPower));
    const vehicleItems = this.passVehicle;
    const transparentItems = this.passTransparent;
    vehicleItems.length = 0;
    transparentItems.length = 0;
    const instanced = this.passInstanced;
    instanced.length = 0;
    const useTexture = (texture: WebGLTexture): void => {
      if (texture !== activeTex) gl.bindTexture(gl.TEXTURE_2D, (activeTex = texture));
    };
    let instancedReady = false;
    const useInstanced = (): void => {
      gl.useProgram(this.instancedProgram);
      if (!instancedReady) this.applySharedUniforms(this.instUniforms, this.instOwn, camera);
      instancedReady = true;
    };

    const bindAndDraw = (item: RenderItem): void => {
      useTexture(item.texture);

      gl.uniformMatrix4fv(u.uModel, false, item.worldMatrix);
      own.tint.set(item.tint);
      own.reflectStrength.set(item.reflectStrength ?? 0);
      own.windowGlow.set(item.litWindows ? windowGlow : 0);
      own.emissive.set(item.emissive ?? 0);

      const kind = MATERIAL_KIND_ID[item.materialKind ?? 'standard'];
      const isPaint = kind === MATERIAL_KIND_ID.car_paint;
      own.materialKind.set(kind);
      own.deform.set(item.deform ?? NO_DEFORM);
      own.brakeHeat.set(item.brakeHeat ?? 0);
      own.mudGrime.set(item.mudGrime ?? 0);
      own.puddleDepth.set(item.puddleDepth ?? this.environment.wetness * 0.85);
      own.lodFade.set(item.lodFade ?? 1);
      own.glassTint.set(item.glassTint ?? 0.35);
      own.roughness.set(item.roughness ?? (isPaint ? 0.24 : 0.78));
      own.metallic.set(item.metallic ?? (isPaint ? 0.48 : 0));
      own.clearcoat.set(item.clearcoat ?? (isPaint ? 0.95 : 0));
      own.braking.set(item.braking !== undefined ? Math.min(1, Math.max(0, item.braking)) : defaultBraking);
      own.headlightsOn.set(item.headlightsOn !== undefined ? Math.min(1, Math.max(-1, item.headlightsOn)) : defaultHeadlights);
      own.signalState.set(item.signalState ?? 0);
      own.beacon.set(item.beacon ?? 0);

      const mesh = meshInView(item, camera, this.drawLimits.simpleFromM);
      gl.bindVertexArray(mesh.vao);
      drawItem(gl, mesh, item.lostWheel);
      this.lastTriangles += mesh.indexCount / 3;
      drawCalls++;
    };

    // Pass 0: World & standard opaque geometry; collect vehicles & blended glass/see-throughs.
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.shadowOnly) continue;
      const radius = item.mesh.boundingRadius * item.boundingScale;
      const dx = item.boundingCenter.x - camera.position.x;
      const dy = item.boundingCenter.y - camera.position.y;
      const dz = item.boundingCenter.z - camera.position.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (!item.noDistanceCull && !this.fog.useExpFog && this.fog.far < 800) {
        const maxD = hazeEndM + radius;
        if (distSq > maxD * maxD) {
          culled++;
          continue;
        }
      }
      if (!isSphereInFrustum(camera.frustum, item.boundingCenter, radius)) {
        culled++;
        continue;
      }

      if (item.tint[3] < 0.99 || item.materialKind === 'glass') {
        transparentItems.push({ item, distSq });
      } else if (item.materialKind === 'car_paint' || item.materialKind === 'brake_rotor') {
        vehicleItems.push(item);
      } else if (item.instanced) {
        instanced.push(item);
      } else {
        bindAndDraw(item);
      }
    }

    // Pass 1: Clearcoat vehicles, brake rotors, and articulated parts.
    for (let i = 0; i < vehicleItems.length; i++) {
      bindAndDraw(vehicleItems[i]);
    }

    if (instanced.length > 0) {
      useInstanced();
      drawCalls += this.drawInstanced(instanced, useTexture);
      gl.useProgram(this.standardProgram);
    }

    // Pass 2: Blended transmissive glass, blob shadows & transparent ghosts (back-to-front).
    if (transparentItems.length > 0) {
      if (transparentItems.length > 1) {
        transparentItems.sort((a, b) => b.distSq - a.distSq);
      }
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      // Round shadows first: they lie on the ground, under all else that is seen through.
      instanced.length = 0;
      for (const { item } of transparentItems) if (item.instanced) instanced.push(item);
      if (instanced.length > 0) {
        useInstanced();
        drawCalls += this.drawInstanced(instanced, useTexture);
        gl.useProgram(this.standardProgram);
      }
      for (const { item } of transparentItems) if (!item.instanced) bindAndDraw(item);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }

    if (batches.length > 0) {
      useInstanced();
      const batchFarM = Math.min(this.fog.useExpFog ? Infinity : hazeEndM, this.drawLimits.farM[this.quality] ?? Infinity);

      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        if (batch.instanceCount <= 0) continue;

        useTexture(batch.texture);
        this.instOwn.emissive.set(batch.emissive);

        drawCalls += this.drawBatch(batch, camera.frustum, camera.position, batchFarM);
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
    this.sky.dispose();
    this.mist.dispose();
    this.smoke.dispose();
    this.streaks.dispose();
    this.post.dispose();
    gl.deleteProgram(this.standardProgram);
    gl.deleteProgram(this.instancedProgram);
  }
}

export function createIdentityMat4(): Mat4 {
  return mat4.create();
}

import { runSteps, type Steps } from '@metro/sim/engine/steps';
import { Material } from '@metro/content';
import { mat4, Mat4, quat, Vec3 } from '@metro/sim/engine/math';
import { CityBake, CityRoadGraph, StaticPiece } from '@metro/sim/game/cityBake';
import {
  CoarseSectorData,
  evaluateLodCrossfade,
  FINE_SECTOR_SIZE_M,
  FineSectorData,
  HierarchicalSectorGrid,
  ObjectPool,
  SectorTransitionStats,
  StreamingPace,
  WorldStreamingStateMachine,
} from '@metro/sim/game/worldStreaming';
import { GpuBudgetFrameStats, GpuUploadBudget } from '../engine/gpuUploadBudget';
import { createBoxMesh, createBuilder, createCylinderMesh, createRampMesh, mergePlacedMeshes, MeshData, PlacedMesh } from '../engine/mesh';
import { TextureMipStreamer } from '../engine/mipStreamer';
import { GPUMesh, meshByteSize, RenderItem, WebGL2Renderer } from '../engine/renderer';
import { StreamingWorkerClient } from '../engine/streamingWorker';
import { ProceduralTextureSet } from '../engine/textures';
import { DRAW_DISTANCE } from './content/drawDistance';

const FACADE_MATERIALS: ReadonlySet<Material> = new Set(['glass', 'brick', 'limestone']);

export function materialTextureForStreaming(textures: ProceduralTextureSet, material: Material): WebGLTexture {
  const table: Record<Material, WebGLTexture> = {
    limestone: textures.buildingLimestone,
    brick: textures.buildingBrick,
    glass: textures.buildingGlass,
    concrete: textures.concreteWall,
    steel: textures.concreteWall,
    asphalt: textures.asphaltRoad,
    grass: textures.grassPark,
    water: textures.waterRiver,
    paving: textures.sidewalkTile,
    hazard: textures.rampHazard,
  };
  return table[material];
}

function makeTransformMat(x: number, y: number, z: number, yawRad = 0): Mat4 {
  const m = mat4.create();
  const q = quat.identity();
  if (yawRad !== 0) quat.fromEulerYXZ(q, yawRad, 0, 0);
  mat4.fromPositionQuatScale(m, { x, y, z }, q, { x: 1, y: 1, z: 1 });
  return m;
}

export function buildDetailedBuildingMesh(w: number, h: number, d: number, uvScale: number, seed: number): MeshData {
  const parts: PlacedMesh[] = [];
  const trimCol: [number, number, number] = [0.3, 0.32, 0.36];
  const steelCol: [number, number, number] = [0.44, 0.48, 0.54];
  const darkCol: [number, number, number] = [0.22, 0.24, 0.28];

  const hasSetback = h >= 28 && w >= 12 && d >= 12;
  let topW = w;
  let topD = d;
  if (hasSetback) {
    const lowH = h * 0.68;
    const crownH = h - lowH;
    topW = w * 0.72;
    topD = d * 0.72;
    parts.push({ mesh: createBoxMesh(w, lowH, d, [1, 1, 1], uvScale), x: 0, y: lowH * 0.5, z: 0 });
    parts.push({ mesh: createBoxMesh(w + 0.35, 0.55, d + 0.35, trimCol, 0), x: 0, y: lowH, z: 0 });
    parts.push({ mesh: createBoxMesh(topW, crownH, topD, [1, 1, 1], Math.max(2, Math.round(uvScale * 0.7))), x: 0, y: lowH + crownH * 0.5, z: 0 });
  } else {
    parts.push({ mesh: createBoxMesh(w, h, d, [1, 1, 1], uvScale), x: 0, y: h * 0.5, z: 0 });
  }

  if (h >= 12) {
    parts.push({ mesh: createBoxMesh(w + 0.35, 0.48, d + 0.35, trimCol, 0), x: 0, y: 3.9, z: 0 });
  }
  parts.push({ mesh: createBoxMesh(topW + 0.35, 0.65, topD + 0.35, darkCol, 0), x: 0, y: h + 0.15, z: 0 });

  if (topW >= 8 && topD >= 8) {
    const ox = ((seed % 3) - 1) * topW * 0.15;
    const oz = (((seed >> 2) % 3) - 1) * topD * 0.15;
    parts.push({
      mesh: createBoxMesh(Math.min(7, topW * 0.3), 2.1, Math.min(7, topD * 0.3), trimCol, 0),
      x: ox,
      y: h + 1.1,
      z: oz,
    });
    if (h >= 36 && seed % 3 === 0) {
      parts.push({ mesh: createBoxMesh(0.32, 6.2, 0.32, steelCol, 0), x: 0, y: h + 4.1, z: 0 });
    }
  }
  return mergePlacedMeshes(parts, 0, 0);
}

export function buildPieceCpuMesh(piece: StaticPiece): { mesh: MeshData; y: number; isFacade: boolean } {
  const [w, h, d] = piece.size;
  const isFacade = FACADE_MATERIALS.has(piece.material);
  const isBuilding = isFacade && piece.builder === 'box' && h >= 7;
  let y = piece.y;
  let mesh: MeshData;
  switch (piece.builder) {
    case 'ramp':
      mesh = createRampMesh(w, h, d, [1, 1, 1]);
      break;
    case 'fountain':
      mesh = createCylinderMesh(w * 0.5 - 0.3, w * 0.5 + 0.7, h, 14, [0.85, 0.87, 0.9]);
      y += h * 0.5;
      break;
    default: {
      if (isBuilding) {
        const uvScale = Math.max(2, Math.round(Math.max(w, h) / 10));
        const seed = Math.abs(Math.round(piece.x * 7.3 + piece.z * 13.7));
        mesh = buildDetailedBuildingMesh(w, h, d, uvScale, seed);
      } else {
        const uvScale = isFacade ? Math.max(2, Math.round(Math.max(w, h) / 10)) : 4;
        mesh = createBoxMesh(w, h, d, [1, 1, 1], uvScale);
        y += h * 0.5;
      }
      break;
    }
  }
  return { mesh, y, isFacade };
}

/**
 * Merges a coarse 320m x 320m sector's buildings into a single low-poly HLOD
 * cluster mesh with baked vertex tints, cutting draw calls & triangle counts far
 * ahead of the vehicle.
 */
export function buildHlodClusterMesh(
  pieces: readonly StaticPiece[],
  centerX: number,
  centerZ: number,
): MeshData | null {
  const placed: PlacedMesh[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.circuitOnly || p.builder !== 'box') continue;
    const [w, h, d] = p.size;
    if (h < 5) continue;
    const col: [number, number, number] = [
      p.tint[0] * 0.78,
      p.tint[1] * 0.8,
      p.tint[2] * 0.84,
    ];
    placed.push({
      mesh: createBoxMesh(w, h, d, col, Math.max(1, Math.round(h / 18))),
      x: p.x,
      y: p.y + h * 0.5,
      z: p.z,
      yaw: p.yawRad,
    });
  }
  if (placed.length === 0) return null;
  // Boxes are as simple as it gets: merging their corners any further joins one building to the
  // next with walls that aren't there.
  return mergePlacedMeshes(placed, centerX, centerZ);
}

function createSubdividedPlaneMesh(
  width: number,
  depth: number,
  segments: number,
  uvScaleX: number,
  uvScaleZ: number,
  color: [number, number, number],
): MeshData {
  const b = createBuilder();
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const stride = segments + 1;

  for (let iz = 0; iz <= segments; iz++) {
    const tz = iz / segments;
    const z = hd - tz * depth;
    const v = tz * uvScaleZ;
    for (let ix = 0; ix <= segments; ix++) {
      const tx = ix / segments;
      const x = -hw + tx * width;
      const u = tx * uvScaleX;
      b.pos.push(x, 0, z);
      b.norm.push(0, 1, 0);
      b.uv.push(u, v);
      b.col.push(color[0], color[1], color[2]);
    }
  }

  for (let iz = 0; iz < segments; iz++) {
    for (let ix = 0; ix < segments; ix++) {
      const i00 = iz * stride + ix;
      const i10 = i00 + 1;
      const i01 = i00 + stride;
      const i11 = i01 + 1;
      b.idx.push(i00, i10, i11, i00, i11, i01);
    }
  }

  return b.build();
}

/**
 * Builds concentric Clipmap-style ground tiers with decreasing mesh density:
 *   - Inner dense city grid (16x16 tessellation)
 *   - Mid suburban apron ring (8x8 tessellation)
 *   - Outer coarse horizon terrain skirt (4x4 tessellation)
 */
export function buildClipmapGroundMeshes(
  halfExtent: number,
  outskirtsM: number,
): { inner: MeshData; mid: MeshData; outer: MeshData } {
  const innerSize = halfExtent * 2;
  const midSize = (halfExtent + outskirtsM) * 2;
  const outerSize = (halfExtent + outskirtsM + 520) * 2;
  return {
    inner: createSubdividedPlaneMesh(innerSize, innerSize, 16, 64, 64, [0.92, 0.94, 0.96]),
    mid: createSubdividedPlaneMesh(midSize, midSize, 8, 24, 24, [0.82, 0.87, 0.78]),
    outer: createSubdividedPlaneMesh(outerSize, outerSize, 4, 12, 12, [0.68, 0.74, 0.72]),
  };
}

/** How far the ground and the roads out of town reach past the map edge (into the fog). */
export const OUTSKIRTS_M = 280;
/** From the ground past the map walls (where the roads that leave the map end) to the skyline. */
const SKYLINE_GAP_M = 120;
/** How deep a piece of the skyline is; less than twice the gap, so it never reaches that ground. */
const SKYLINE_DEPTH_M = 65;

/**
 * The distant skyline beyond the map walls, so long straights look out onto a
 * horizon without loading props miles away. The map is a square, so this is
 * one too: a ring would cut across its corners.
 */
export function buildHorizonSkylineMesh(halfExtent: number, outskirtsM: number, segments = 48): MeshData {
  const b = createBuilder();
  const reach = halfExtent + outskirtsM + SKYLINE_GAP_M;
  const depth = SKYLINE_DEPTH_M;
  const perSide = Math.ceil(segments / 4);

  for (let i = 0; i < perSide * 4; i++) {
    const side = Math.floor(i / perSide);
    // Outwards: east, south, west, north; the pieces of a side run across that.
    const nx = [1, 0, -1, 0][side];
    const nz = [0, 1, 0, -1][side];
    const along = (((i % perSide) + 0.5) / perSide) * 2 * reach - reach;
    const rx = reach * nx - along * nz;
    const rz = reach * nz + along * nx;
    // Deterministic layered ridge + distant skyscraper cluster silhouette
    const hHash = Math.abs(Math.sin(i * 12.9898 + 0.5) * 43758.5453) % 1;
    const clusterPeak = i % 6 === 0 || i % 7 === 0 ? 55 + hHash * 72 : 16 + hHash * 32;
    const width = ((2 * reach) / perSide) * 1.12;
    const yaw = Math.atan2(-nx, -nz);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);

    const hw = width * 0.5;
    const hd = depth * 0.5;
    const tint = 0.52 + hHash * 0.16;
    const col: [number, number, number] = [tint * 0.9, tint * 0.95, tint * 1.05];

    const rotPt = (lx: number, ly: number, lz: number) => ({
      x: rx + lx * cy + lz * sy,
      y: ly,
      z: rz - lx * sy + lz * cy,
    });

    // Inward-facing billboarded skyline prism + roof cap
    b.addQuad(
      rotPt(-hw, -2, hd),
      rotPt(hw, -2, hd),
      rotPt(hw, clusterPeak, hd),
      rotPt(-hw, clusterPeak, hd),
      { x: -nx, y: 0.15, z: -nz },
      col,
      1,
      1,
    );
    b.addQuad(
      rotPt(-hw, clusterPeak, hd),
      rotPt(hw, clusterPeak, hd),
      rotPt(hw, clusterPeak, -hd),
      rotPt(-hw, clusterPeak, -hd),
      { x: 0, y: 1, z: 0 },
      [col[0] * 0.9, col[1] * 0.9, col[2] * 0.95],
      1,
      1,
    );
  }
  return b.build();
}

interface SectorGpuSlot {
  key: string;
  tier: 'fine' | 'coarse_hlod';
  centerX: number;
  centerZ: number;
  items: RenderItem[];
  meshes: GPUMesh[];
  token: number;
}

interface FineSectorCpuSpec {
  data: FineSectorData;
  pieces: StaticPiece[];
}

interface CoarseSectorCpuSpec {
  data: CoarseSectorData;
  pieces: StaticPiece[];
}

export interface StreamingDirectorMetrics {
  lastStats: SectorTransitionStats | null;
  lastBudgetStats: GpuBudgetFrameStats | null;
  poolInUse: number;
  poolCapacity: number;
  poolPeakInUse: number;
  activeFineSectors: number;
  activeHlodSectors: number;
  renderedFineItems: number;
  renderedHlodItems: number;
}

/**
 * Runtime open-world sector streamer bridging `WorldStreamingStateMachine`
 * (lookahead + hysteresis), `StreamingWorkerClient` (off-thread mesh decode/HLOD),
 * `GpuUploadBudget` (VRAM upload/unmap caps), `ObjectPool` (zero-GC slot tracking),
 * `TextureMipStreamer`, and Bayer 4x4 dithered LOD/HLOD cross-fading.
 */
export class CityStreamingDirector {
  public readonly grid: HierarchicalSectorGrid;
  public readonly stateMachine: WorldStreamingStateMachine;
  public readonly worker = new StreamingWorkerClient();
  public readonly budget: GpuUploadBudget;
  public readonly slotPool: ObjectPool<SectorGpuSlot>;

  private readonly fineSpecs = new Map<string, FineSectorCpuSpec>();
  private readonly coarseSpecs = new Map<string, CoarseSectorCpuSpec>();
  private readonly activeSlots = new Map<string, { index: number; slot: SectorGpuSlot }>();
  private readonly activeHlodItems = new Map<string, RenderItem>();
  private readonly activeFineByCoarse = new Map<string, Set<string>>();
  private readonly inflightTokens = new Map<string, number>();
  private readonly pace = new StreamingPace(DRAW_DISTANCE.planEveryFrames, DRAW_DISTANCE.planEveryM);
  private nextToken = 1;
  private disposed = false;

  public metrics: StreamingDirectorMetrics = {
    lastStats: null,
    lastBudgetStats: null,
    poolInUse: 0,
    poolCapacity: 0,
    poolPeakInUse: 0,
    activeFineSectors: 0,
    activeHlodSectors: 0,
    renderedFineItems: 0,
    renderedHlodItems: 0,
  };

  constructor(
    private readonly renderer: WebGL2Renderer,
    private readonly textures: ProceduralTextureSet,
    bake: CityBake,
    private readonly mipStreamer?: TextureMipStreamer,
    budgetConfig?: ConstructorParameters<typeof GpuUploadBudget>[0],
  ) {
    this.grid = HierarchicalSectorGrid.fromBake(bake, FINE_SECTOR_SIZE_M);
    this.stateMachine = new WorldStreamingStateMachine(this.grid);
    this.budget = new GpuUploadBudget(budgetConfig);

    const totalSectors = Math.max(32, this.grid.fine.size + this.grid.coarse.size + 16);
    this.slotPool = new ObjectPool<SectorGpuSlot>(
      totalSectors,
      () => ({
        key: '',
        tier: 'fine',
        centerX: 0,
        centerZ: 0,
        items: [],
        meshes: [],
        token: 0,
      }),
      (slot) => {
        slot.key = '';
        slot.items.length = 0;
        slot.meshes.length = 0;
        slot.token = 0;
      },
    );
    this.metrics.poolCapacity = totalSectors;

    for (const f of this.grid.fine.values()) {
      const pieces = f.pieceIndices.map((idx) => bake.pieces[idx]);
      this.fineSpecs.set(f.key, { data: f, pieces });
    }
    for (const c of this.grid.coarse.values()) {
      const pieces = c.pieceIndices.map((idx) => bake.pieces[idx]);
      this.coarseSpecs.set(c.key, { data: c, pieces });
    }
  }

  /** Warms and activates sectors within `radiusM` of `focusPos` (Infinity = full city), at once. */
  public warmRadiusImmediate(focusPos: Readonly<Vec3>, radiusM = Infinity): void {
    runSteps(this.warmRadiusSteps(focusPos, radiusM));
  }

  /** `warmRadiusImmediate`, with places to take a break. */
  public *warmRadiusSteps(focusPos: Readonly<Vec3>, radiusM = Infinity): Steps<void> {
    let seen = 0;
    for (const [key, spec] of this.fineSpecs) {
      seen++;
      const d = Math.hypot(spec.data.centerX - focusPos.x, spec.data.centerZ - focusPos.z);
      if (d > radiusM) continue;
      if (this.activeSlots.has(key)) continue;
      const entry = this.stateMachine.entries.get(key);
      if (entry) {
        entry.desiredActive = true;
        if (entry.stage === 'unloaded') this.stateMachine.advanceStage(key, 'reading');
        if (entry.stage === 'reading') this.stateMachine.advanceStage(key, 'ramReady');
        if (entry.stage === 'ramReady') this.stateMachine.advanceStage(key, 'vramBudgeted');
      }
      this.uploadFineSectorImmediate(key, spec);
      yield { part: 'blocks', done: seen / this.fineSpecs.size };
      if (entry && entry.stage === 'vramBudgeted') this.stateMachine.advanceStage(key, 'active');
    }
  }

  private uploadFineSectorImmediate(key: string, spec: FineSectorCpuSpec): void {
    const acquired = this.slotPool.acquire();
    if (!acquired) return;
    const { index, item: slot } = acquired;
    slot.key = key;
    slot.tier = 'fine';
    slot.centerX = spec.data.centerX;
    slot.centerZ = spec.data.centerZ;
    slot.token = this.nextToken++;

    for (let i = 0; i < spec.pieces.length; i++) {
      const piece = spec.pieces[i];
      const { mesh: cpuMesh, y, isFacade } = buildPieceCpuMesh(piece);
      const gpuMesh = this.renderer.uploadMesh(cpuMesh);
      slot.meshes.push(gpuMesh);
      slot.items.push({
        mesh: gpuMesh,
        texture: materialTextureForStreaming(this.textures, piece.material),
        worldMatrix: makeTransformMat(piece.x, y, piece.z, piece.yawRad),
        tint: piece.tint,
        boundingCenter: { x: piece.x, y: piece.y + piece.size[1] * 0.5, z: piece.z },
        boundingScale: 1.2,
        litWindows: isFacade,
      });
    }
    this.activeSlots.set(key, { index, slot });
    let fineSet = this.activeFineByCoarse.get(spec.data.coarseKey);
    if (!fineSet) this.activeFineByCoarse.set(spec.data.coarseKey, (fineSet = new Set()));
    fineSet.add(key);
  }

  private scheduleFineSectorRead(key: string, spec: FineSectorCpuSpec): void {
    const entry = this.stateMachine.entries.get(key);
    if (!entry) return;
    if (spec.pieces.length === 0) {
      this.stateMachine.advanceStage(key, 'ramReady');
      this.stateMachine.advanceStage(key, 'vramBudgeted');
      this.stateMachine.advanceStage(key, 'active');
      return;
    }

    const token = this.nextToken++;
    this.inflightTokens.set(key, token);
    const decodedList: Array<{ piece: StaticPiece; cpuMesh: MeshData; y: number; isFacade: boolean }> = [];

    const promises = spec.pieces.map((piece) => {
      const built = buildPieceCpuMesh(piece);
      return this.worker.decodeMeshAsync(built.mesh, 1.0).then((res) => {
        decodedList.push({ piece, cpuMesh: res.mesh, y: built.y, isFacade: built.isFacade });
      });
    });

    void Promise.all(promises).then(() => {
      if (this.disposed || this.inflightTokens.get(key) !== token || !entry.desiredActive) {
        return;
      }
      if (entry.stage === 'reading') this.stateMachine.advanceStage(key, 'ramReady');
      let totalBytes = 0;
      for (let i = 0; i < decodedList.length; i++) totalBytes += meshByteSize(decodedList[i].cpuMesh);

      this.budget.enqueueUpload({
        id: `sector:${key}:${token}`,
        priority: entry.priority,
        byteSize: Math.max(1024, totalBytes),
        isStillWanted: () => !this.disposed && entry.desiredActive && this.inflightTokens.get(key) === token,
        execute: () => {
          if (entry.stage === 'ramReady') this.stateMachine.advanceStage(key, 'vramBudgeted');
          const acquired = this.slotPool.acquire();
          if (!acquired) return;
          const { index, item: slot } = acquired;
          slot.key = key;
          slot.tier = 'fine';
          slot.centerX = spec.data.centerX;
          slot.centerZ = spec.data.centerZ;
          slot.token = token;

          for (let i = 0; i < decodedList.length; i++) {
            const d = decodedList[i];
            const gpuMesh = this.renderer.uploadMesh(d.cpuMesh);
            slot.meshes.push(gpuMesh);
            slot.items.push({
              mesh: gpuMesh,
              texture: materialTextureForStreaming(this.textures, d.piece.material),
              worldMatrix: makeTransformMat(d.piece.x, d.y, d.piece.z, d.piece.yawRad),
              tint: d.piece.tint,
              boundingCenter: { x: d.piece.x, y: d.piece.y + d.piece.size[1] * 0.5, z: d.piece.z },
              boundingScale: 1.2,
              litWindows: d.isFacade,
            });
          }
          this.activeSlots.set(key, { index, slot });
          let fineSet = this.activeFineByCoarse.get(spec.data.coarseKey);
          if (!fineSet) this.activeFineByCoarse.set(spec.data.coarseKey, (fineSet = new Set()));
          fineSet.add(key);
          if (entry.stage === 'vramBudgeted') this.stateMachine.advanceStage(key, 'active');
        },
      });
    });
  }

  private scheduleCoarseHlodRead(key: string, spec: CoarseSectorCpuSpec): void {
    const entry = this.stateMachine.entries.get(key);
    if (!entry) return;
    const clusterCpu = buildHlodClusterMesh(spec.pieces, spec.data.centerX, spec.data.centerZ);
    if (!clusterCpu) {
      this.stateMachine.advanceStage(key, 'ramReady');
      this.stateMachine.advanceStage(key, 'vramBudgeted');
      this.stateMachine.advanceStage(key, 'active');
      return;
    }

    const token = this.nextToken++;
    this.inflightTokens.set(key, token);
    void this.worker.decodeMeshAsync(clusterCpu).then((res) => {
      if (this.disposed || this.inflightTokens.get(key) !== token || !entry.desiredActive) {
        return;
      }
      if (entry.stage === 'reading') this.stateMachine.advanceStage(key, 'ramReady');
      this.budget.enqueueUpload({
        id: `hlod:${key}:${token}`,
        priority: 'hlod_terrain',
        byteSize: Math.max(1024, meshByteSize(res.mesh)),
        isStillWanted: () => !this.disposed && entry.desiredActive && this.inflightTokens.get(key) === token,
        execute: () => {
          if (entry.stage === 'ramReady') this.stateMachine.advanceStage(key, 'vramBudgeted');
          const acquired = this.slotPool.acquire();
          if (!acquired) return;
          const { index, item: slot } = acquired;
          slot.key = key;
          slot.tier = 'coarse_hlod';
          slot.centerX = spec.data.centerX;
          slot.centerZ = spec.data.centerZ;
          slot.token = token;

          const gpuMesh = this.renderer.uploadMesh(res.mesh);
          slot.meshes.push(gpuMesh);
          const item: RenderItem = {
            mesh: gpuMesh,
            texture: this.textures.buildingLimestone,
            worldMatrix: makeTransformMat(spec.data.centerX, 0, spec.data.centerZ, 0),
            tint: [0.95, 0.96, 0.99, 1],
            boundingCenter: { x: spec.data.centerX, y: 18, z: spec.data.centerZ },
            boundingScale: 1.4,
            litWindows: false,
            castShadow: false,
          };
          slot.items.push(item);
          this.activeSlots.set(key, { index, slot });
          this.activeHlodItems.set(key, item);
          if (entry.stage === 'vramBudgeted') this.stateMachine.advanceStage(key, 'active');
        },
      });
    });
  }

  private evictSector(key: string): void {
    const entry = this.stateMachine.entries.get(key);
    if (!entry || entry.stage === 'unloaded') return;

    const prevToken = this.inflightTokens.get(key);
    this.inflightTokens.delete(key);
    if (prevToken !== undefined) {
      this.budget.cancelUpload(`sector:${key}:${prevToken}`);
      this.budget.cancelUpload(`hlod:${key}:${prevToken}`);
    }

    this.stateMachine.advanceStage(key, 'unloaded');

    const active = this.activeSlots.get(key);
    if (!active) return;
    this.activeSlots.delete(key);

    if (active.slot.tier === 'coarse_hlod') {
      this.activeHlodItems.delete(key);
    } else {
      const f = this.grid.fine.get(key);
      if (f) this.activeFineByCoarse.get(f.coarseKey)?.delete(key);
    }

    const meshesToFree = [...active.slot.meshes];
    const poolIdx = active.index;
    this.slotPool.release(poolIdx);

    this.budget.enqueueUnmap({
      id: `unmap:${key}:${this.nextToken++}`,
      execute: () => {
        for (let i = 0; i < meshesToFree.length; i++) {
          this.renderer.releaseMesh(meshesToFree[i]);
        }
      },
    });
  }

  /** Works out which sectors are wanted now, starts reading the new ones and lets go of those left behind. */
  private plan(
    playerPos: Readonly<Vec3>,
    playerVel: Readonly<Vec3>,
    playerFwd: Readonly<Vec3>,
    roadGraph: Pick<CityRoadGraph, 'nodes'>,
    frames: number,
  ): void {
    const stats = this.stateMachine.evaluate(playerPos, playerVel, playerFwd, roadGraph, frames);

    for (let i = 0; i < stats.requestedReads.length; i++) {
      const key = stats.requestedReads[i];
      const fine = this.fineSpecs.get(key);
      if (fine) {
        this.scheduleFineSectorRead(key, fine);
        continue;
      }
      const coarse = this.coarseSpecs.get(key);
      if (coarse) this.scheduleCoarseHlodRead(key, coarse);
    }

    for (let i = 0; i < stats.evictions.length; i++) {
      this.evictSector(stats.evictions[i]);
    }

    if (this.mipStreamer) {
      const nearDist = Math.hypot(playerVel.x, playerVel.z) > 35 ? 100 : 140;
      this.mipStreamer.requestDistanceTier('asphaltRoad', nearDist, this.budget);
      this.mipStreamer.requestDistanceTier('buildingGlass', nearDist + 30, this.budget);
      this.mipStreamer.requestDistanceTier('buildingBrick', nearDist + 30, this.budget);
      this.mipStreamer.requestDistanceTier('buildingLimestone', nearDist + 30, this.budget);
    }
    this.metrics.lastStats = stats;
  }

  /**
   * Advances velocity/road-spline lookahead, schedules async worker reads,
   * enforces VRAM upload/unmap budgets, updates mip-tier promotions, and outputs
   * active fine & HLOD render items with smooth Bayer 4x4 dithered cross-fades.
   */
  public step(
    playerPos: Readonly<Vec3>,
    playerVel: Readonly<Vec3>,
    playerFwd: Readonly<Vec3>,
    cameraPos: Readonly<Vec3>,
    roadGraph: Pick<CityRoadGraph, 'nodes'>,
    useDither: boolean,
    outItems: RenderItem[],
  ): void {
    outItems.length = 0;
    if (this.disposed) return;

    // The blocks themselves, their uploads and their fades go on in every picture.
    const frames = this.pace.due(playerPos.x, playerPos.z);
    if (frames > 0) this.plan(playerPos, playerVel, playerFwd, roadGraph, frames);

    const budgetStats = this.budget.processFrame();

    let fineDrawn = 0;
    let hlodDrawn = 0;
    let activeFine = 0;
    let activeHlod = 0;

    // Coordinate LOD transitions per 320m coarse cluster using the nearest active fine
    // sector distance so an HLOD cluster never overlaps/dithers over near fine siblings.
    const minFineDistByCoarse = new Map<string, number>();
    for (const { slot } of this.activeSlots.values()) {
      if (slot.tier !== 'fine') {
        activeHlod++;
        continue;
      }
      activeFine++;
      const f = this.grid.fine.get(slot.key);
      if (!f) continue;
      const dist = Math.hypot(slot.centerX - cameraPos.x, slot.centerZ - cameraPos.z);
      const prev = minFineDistByCoarse.get(f.coarseKey);
      if (prev === undefined || dist < prev) {
        minFineDistByCoarse.set(f.coarseKey, dist);
      }
    }

    const crossByCoarse = new Map<string, ReturnType<typeof evaluateLodCrossfade>>();
    for (const [coarseKey, minDist] of minFineDistByCoarse) {
      crossByCoarse.set(coarseKey, evaluateLodCrossfade(minDist, useDither));
    }

    for (const { slot } of this.activeSlots.values()) {
      if (slot.tier !== 'fine') continue;
      const f = this.grid.fine.get(slot.key);
      const cross = f
        ? crossByCoarse.get(f.coarseKey)!
        : evaluateLodCrossfade(Math.hypot(slot.centerX - cameraPos.x, slot.centerZ - cameraPos.z), useDither);

      if (cross.drawFine) {
        for (let i = 0; i < slot.items.length; i++) {
          const item = slot.items[i];
          item.lodFade = cross.fineFade;
          outItems.push(item);
          fineDrawn++;
        }
      }
    }

    // Emit Coarse HLOD Clusters only at medium/far range (never as a close-range uncollidable gray wall).
    for (const [coarseKey, hlodItem] of this.activeHlodItems) {
      const coarseDist = Math.hypot(
        hlodItem.boundingCenter.x - cameraPos.x,
        hlodItem.boundingCenter.z - cameraPos.z,
      );
      if (coarseDist < 190) continue;
      const activeFines = this.activeFineByCoarse.get(coarseKey);
      const hasAnyActiveFine = activeFines !== undefined && activeFines.size > 0;
      const cross = crossByCoarse.get(coarseKey);
      if (!hasAnyActiveFine || !cross) {
        hlodItem.lodFade = 1;
        outItems.push(hlodItem);
        hlodDrawn++;
      } else if (cross.drawHlod) {
        hlodItem.lodFade = cross.hlodFade;
        outItems.push(hlodItem);
        hlodDrawn++;
      }
    }

    this.metrics.lastBudgetStats = budgetStats;
    this.metrics.poolInUse = this.slotPool.inUseCount;
    this.metrics.poolPeakInUse = this.slotPool.peakInUse;
    this.metrics.activeFineSectors = activeFine;
    this.metrics.activeHlodSectors = activeHlod;
    this.metrics.renderedFineItems = fineDrawn;
    this.metrics.renderedHlodItems = hlodDrawn;
  }

  /**
   * Early hover/cursor prefetch while browsing the World Map: marks nearby road &
   * base sectors as desired, schedules async worker reads, and primes low/medium
   * road surface mips in the background.
   */
  public prefetchTarget(x: number, z: number, radiusM = 220, persistent = false): void {
    if (this.disposed) return;
    const requested = this.stateMachine.prefetchTarget(x, z, radiusM, persistent);
    for (let i = 0; i < requested.length; i++) {
      const key = requested[i];
      const fine = this.fineSpecs.get(key);
      if (fine) {
        this.scheduleFineSectorRead(key, fine);
        continue;
      }
      const coarse = this.coarseSpecs.get(key);
      if (coarse) this.scheduleCoarseHlodRead(key, coarse);
    }
    if (this.mipStreamer) {
      this.mipStreamer.requestDistanceTier('asphaltRoad', 150, this.budget);
      this.mipStreamer.requestDistanceTier('buildingLimestone', 260, this.budget);
    }
    this.budget.processFrame();
  }

  public clearPrefetchPin(): void {
    this.stateMachine.clearPrefetchPin();
  }

  /**
   * Minimum-Viable Spawn Readiness Gate: drains a slice of the GPU upload queue and
   * returns true as soon as target road/collision sectors + base/medium road mips
   * are ready, without waiting for distant buildings or highest-res prop textures.
   */
  public isMinimumViableReady(x: number, z: number): {
    ready: boolean;
    progress: number;
    roadReady: boolean;
    mipReady: boolean;
    pendingRoadKeys: string[];
  } {
    if (!this.disposed) {
      this.budget.processFrame();
    }
    const gate = this.stateMachine.isMinimumViableReady(x, z);
    const minMip = this.renderer.graphicsQuality === 'low' ? 0 : 1;
    const currentMip = this.mipStreamer?.getTier('asphaltRoad');
    const mipReady = currentMip === undefined || currentMip >= minMip;

    const roadFraction =
      gate.totalRoadSectors > 0
        ? gate.activeRoadSectors / gate.totalRoadSectors
        : 1;
    const progress = Math.max(0, Math.min(1, roadFraction * 0.78 + (mipReady ? 0.22 : 0)));

    return {
      ready: gate.ready && mipReady,
      progress,
      roadReady: gate.ready,
      mipReady,
      pendingRoadKeys: gate.pendingRoadKeys,
    };
  }

  public dispose(): void {
    this.disposed = true;
    this.budget.clear();
    this.worker.dispose();
    for (const { slot } of this.activeSlots.values()) {
      for (let i = 0; i < slot.meshes.length; i++) {
        this.renderer.releaseMesh(slot.meshes[i]);
      }
    }
    this.activeSlots.clear();
    this.activeHlodItems.clear();
    this.activeFineByCoarse.clear();
    this.inflightTokens.clear();
    this.slotPool.resetAll();
  }
}

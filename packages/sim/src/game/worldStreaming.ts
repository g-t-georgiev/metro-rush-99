import type { Vec3 } from '../engine/math';
import type { CityBake, CityRoadGraph, CityRoadNode, StaticPiece } from './cityBake';

/**
 * Pure simulation-side Phase 3 Open-World Streaming & Memory Pool module.
 * Zero DOM/WebGL imports so it stays 100% compatible with headless `@metro/sim`
 * server simulation and Bun tests.
 */

export const FINE_SECTOR_SIZE_M = 160;
export const COARSE_SECTOR_FACTOR = 2;
export const COARSE_SECTOR_SIZE_M = FINE_SECTOR_SIZE_M * COARSE_SECTOR_FACTOR;

/** Explicit 5-stage asset streaming lifecycle (PDF 03). */
export type StreamingAssetStage = 'unloaded' | 'reading' | 'ramReady' | 'vramBudgeted' | 'active';

/** Strict upload & activation priority tiers: road/collision > HLOD/terrain > props/buildings > high-res mips. */
export type StreamingAssetPriority = 'collision_road' | 'hlod_terrain' | 'building_prop' | 'high_res_mip';

export const STREAMING_PRIORITY_ORDER: Readonly<Record<StreamingAssetPriority, number>> = {
  collision_road: 0,
  hlod_terrain: 1,
  building_prop: 2,
  high_res_mip: 3,
};

export interface StreamingRadiusConfig {
  fineLoadM: number;
  fineUnloadM: number;
  hlodLoadM: number;
  hlodUnloadM: number;
  collisionLoadM: number;
  collisionUnloadM: number;
}

/** Strict R_load < R_unload hysteresis margins to prevent sector-boundary thrashing. */
export const DEFAULT_STREAMING_RADII: Readonly<StreamingRadiusConfig> = {
  fineLoadM: 320,
  fineUnloadM: 460,
  hlodLoadM: 760,
  hlodUnloadM: 960,
  collisionLoadM: 380,
  collisionUnloadM: 520,
};

/**
 * Fixed-capacity pre-allocated circular ring buffer with zero runtime allocations
 * during push/iteration (used for decals, streaming history, and telemetry).
 */
export class RingBuffer<T> {
  private readonly items: T[];
  private head = 0;
  private count = 0;
  public totalPushes = 0;
  public overwrites = 0;

  constructor(
    public readonly capacity: number,
    factory: (index: number) => T,
  ) {
    if (capacity < 1) throw new Error('RingBuffer capacity must be >= 1');
    this.items = new Array<T>(capacity);
    for (let i = 0; i < capacity; i++) {
      this.items[i] = factory(i);
    }
  }

  public get length(): number {
    return this.count;
  }

  /** Acquires the next slot to overwrite in-place (zero allocation). */
  public allocateSlot(): T {
    const slot = this.items[this.head];
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    } else {
      this.overwrites++;
    }
    this.totalPushes++;
    return slot;
  }

  public getOldest(index: number): T | undefined {
    if (index < 0 || index >= this.count) return undefined;
    const start = this.count < this.capacity ? 0 : this.head;
    return this.items[(start + index) % this.capacity];
  }

  public getNewest(offsetFromLatest = 0): T | undefined {
    if (offsetFromLatest < 0 || offsetFromLatest >= this.count) return undefined;
    const idx = (this.head - 1 - offsetFromLatest + this.capacity * 2) % this.capacity;
    return this.items[idx];
  }

  public forEach(fn: (item: T, orderedIndex: number) => void): void {
    const start = this.count < this.capacity ? 0 : this.head;
    for (let i = 0; i < this.count; i++) {
      fn(this.items[(start + i) % this.capacity], i);
    }
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
  }
}

/**
 * Pre-allocated fixed-memory object pool using an O(1) index free-stack.
 * Zero GC allocations during steady-state acquire/release cycles.
 */
export class ObjectPool<T> {
  private readonly slots: T[];
  private readonly freeIndices: Int32Array;
  private freeTop: number;
  public peakInUse = 0;

  constructor(
    public readonly capacity: number,
    factory: (index: number) => T,
    private readonly onReset?: (item: T) => void,
  ) {
    if (capacity < 1) throw new Error('ObjectPool capacity must be >= 1');
    this.slots = new Array<T>(capacity);
    this.freeIndices = new Int32Array(capacity);
    for (let i = 0; i < capacity; i++) {
      this.slots[i] = factory(i);
      this.freeIndices[i] = capacity - 1 - i;
    }
    this.freeTop = capacity;
  }

  public get inUseCount(): number {
    return this.capacity - this.freeTop;
  }

  public get freeCount(): number {
    return this.freeTop;
  }

  public acquire(): { index: number; item: T } | null {
    if (this.freeTop <= 0) return null;
    const index = this.freeIndices[--this.freeTop];
    const used = this.capacity - this.freeTop;
    if (used > this.peakInUse) this.peakInUse = used;
    return { index, item: this.slots[index] };
  }

  public release(index: number): void {
    if (index < 0 || index >= this.capacity || this.freeTop >= this.capacity) return;
    if (this.onReset) this.onReset(this.slots[index]);
    this.freeIndices[this.freeTop++] = index;
  }

  public getAt(index: number): T {
    return this.slots[index];
  }

  public resetAll(): void {
    this.freeTop = this.capacity;
    for (let i = 0; i < this.capacity; i++) {
      this.freeIndices[i] = this.capacity - 1 - i;
      if (this.onReset) this.onReset(this.slots[i]);
    }
  }
}

export type SectorKind = 'fine' | 'coarse_hlod' | 'collision_road';

export interface StreamingSectorCoord {
  tx: number;
  tz: number;
  key: string;
}

export interface FineSectorData {
  key: string;
  tx: number;
  tz: number;
  centerX: number;
  centerZ: number;
  coarseKey: string;
  pieceIndices: number[];
  roadNodeIds: number[];
  colliderCount: number;
  estimatedBytes: number;
}

export interface CoarseSectorData {
  key: string;
  cx: number;
  cz: number;
  centerX: number;
  centerZ: number;
  fineKeys: string[];
  pieceIndices: number[];
  estimatedBytes: number;
}

export function fineSectorCoords(x: number, z: number, cellSize = FINE_SECTOR_SIZE_M): StreamingSectorCoord {
  const tx = Math.floor(x / cellSize);
  const tz = Math.floor(z / cellSize);
  return { tx, tz, key: `${tx},${tz}` };
}

export function coarseSectorCoords(tx: number, tz: number): { cx: number; cz: number; key: string } {
  const cx = Math.floor(tx / COARSE_SECTOR_FACTOR);
  const cz = Math.floor(tz / COARSE_SECTOR_FACTOR);
  return { cx, cz, key: `H:${cx},${cz}` };
}

/**
 * Hierarchical 2-tier world spatial partition:
 *   - Tier 0 (Fine 160m x 160m): local roads, collision pieces, high-detail buildings/props.
 *   - Tier 1 (Coarse 320m x 320m): merged HLOD building clusters for distant silhouettes.
 */
export class HierarchicalSectorGrid {
  public readonly fine = new Map<string, FineSectorData>();
  public readonly coarse = new Map<string, CoarseSectorData>();

  constructor(public readonly fineCellM = FINE_SECTOR_SIZE_M) {}

  public static fromBake(bake: Pick<CityBake, 'pieces' | 'roadGraph' | 'baseColliders'>, fineCellM = FINE_SECTOR_SIZE_M): HierarchicalSectorGrid {
    const grid = new HierarchicalSectorGrid(fineCellM);
    const ensureFine = (x: number, z: number): FineSectorData => {
      const { tx, tz, key } = fineSectorCoords(x, z, fineCellM);
      const { cx, cz, key: coarseKey } = coarseSectorCoords(tx, tz);
      let c = grid.coarse.get(coarseKey);
      if (!c) {
        c = {
          key: coarseKey,
          cx,
          cz,
          centerX: (cx + 0.5) * fineCellM * COARSE_SECTOR_FACTOR,
          centerZ: (cz + 0.5) * fineCellM * COARSE_SECTOR_FACTOR,
          fineKeys: [],
          pieceIndices: [],
          estimatedBytes: 0,
        };
        grid.coarse.set(coarseKey, c);
      }
      let f = grid.fine.get(key);
      if (!f) {
        f = {
          key,
          tx,
          tz,
          centerX: (tx + 0.5) * fineCellM,
          centerZ: (tz + 0.5) * fineCellM,
          coarseKey,
          pieceIndices: [],
          roadNodeIds: [],
          colliderCount: 0,
          estimatedBytes: 0,
        };
        grid.fine.set(key, f);
        c.fineKeys.push(key);
      }
      return f;
    };

    for (let i = 0; i < bake.pieces.length; i++) {
      const p: StaticPiece = bake.pieces[i];
      if (p.circuitOnly) continue;
      const f = ensureFine(p.x, p.z);
      f.pieceIndices.push(i);
      f.estimatedBytes += 4096;
      const c = grid.coarse.get(f.coarseKey)!;
      c.pieceIndices.push(i);
      c.estimatedBytes += 768;
    }

    for (let i = 0; i < bake.roadGraph.nodes.length; i++) {
      const n = bake.roadGraph.nodes[i];
      const f = ensureFine(n.x, n.z);
      f.roadNodeIds.push(n.id);
      f.estimatedBytes += 1024;
    }

    for (let i = 0; i < bake.baseColliders.length; i++) {
      const col = bake.baseColliders[i];
      const cx = col.kind === 'box' ? (col.min.x + col.max.x) * 0.5 : col.center.x;
      const cz = col.kind === 'box' ? (col.min.z + col.max.z) * 0.5 : col.center.z;
      const f = ensureFine(cx, cz);
      f.colliderCount++;
    }

    return grid;
  }

  public getFineAt(x: number, z: number): FineSectorData | undefined {
    return this.fine.get(fineSectorCoords(x, z, this.fineCellM).key);
  }
}

export interface LookaheadPrediction {
  predictedPos: Vec3;
  lookaheadHorizonSec: number;
  lookaheadDistanceM: number;
  /** Fine sector keys prioritized along the velocity vector & road splines ahead. */
  priorityFineSectors: Set<string>;
  /** Coarse HLOD sector keys along the extended trajectory. */
  priorityCoarseSectors: Set<string>;
  /** Road node IDs visited by the road-spline lookahead walk. */
  lookaheadRoadNodes: number[];
}

export interface LookaheadOptions {
  fineCellM?: number;
  maxHorizonSec?: number;
  minRoadLookaheadM?: number;
}

/**
 * Predicts upcoming sectors using BOTH velocity/heading extrapolation and
 * connected road-graph spline traversal so 200+ mph highway sprints prefetch
 * corners and straightaways seconds before arrival.
 */
export function computeStreamingLookahead(
  position: Readonly<Vec3>,
  velocity: Readonly<Vec3>,
  forward: Readonly<Vec3>,
  roadGraph: Pick<CityRoadGraph, 'nodes'>,
  options: LookaheadOptions = {},
): LookaheadPrediction {
  const fineCellM = options.fineCellM ?? FINE_SECTOR_SIZE_M;
  const maxHorizonSec = options.maxHorizonSec ?? 3.4;
  const minRoadLookaheadM = options.minRoadLookaheadM ?? 140;

  const speedHoriz = Math.hypot(velocity.x, velocity.z);
  // Look further ahead at high speed (at 200 mph = ~89.4 m/s, look ~300+ m ahead).
  const lookaheadHorizonSec = Math.min(maxHorizonSec, 1.1 + speedHoriz * 0.026);
  const lookaheadDistanceM = Math.max(minRoadLookaheadM, speedHoriz * lookaheadHorizonSec);

  // Use velocity direction when moving fast, otherwise vehicle forward heading.
  let dirX = forward.x;
  let dirZ = forward.z;
  if (speedHoriz > 3.5) {
    dirX = velocity.x / speedHoriz;
    dirZ = velocity.z / speedHoriz;
  } else {
    const fl = Math.hypot(dirX, dirZ) || 1;
    dirX /= fl;
    dirZ /= fl;
  }

  const predictedPos: Vec3 = {
    x: position.x + dirX * lookaheadDistanceM,
    y: position.y,
    z: position.z + dirZ * lookaheadDistanceM,
  };

  const priorityFineSectors = new Set<string>();
  const priorityCoarseSectors = new Set<string>();

  const markPoint = (x: number, z: number, includeNeighbors: boolean): void => {
    const { tx, tz, key } = fineSectorCoords(x, z, fineCellM);
    priorityFineSectors.add(key);
    priorityCoarseSectors.add(coarseSectorCoords(tx, tz).key);
    if (includeNeighbors) {
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          priorityFineSectors.add(`${tx + ox},${tz + oz}`);
          priorityCoarseSectors.add(coarseSectorCoords(tx + ox, tz + oz).key);
        }
      }
    }
  };

  // Sample velocity extrapolation corridor in steps up to lookaheadDistanceM.
  const steps = Math.max(3, Math.ceil(lookaheadDistanceM / (fineCellM * 0.45)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const sx = position.x + dirX * lookaheadDistanceM * t;
    const sz = position.z + dirZ * lookaheadDistanceM * t;
    markPoint(sx, sz, i === 0 || i === steps);
  }

  // Road-spline graph BFS walk aligned with heading/velocity forward cone.
  const lookaheadRoadNodes: number[] = [];
  const nodes = roadGraph.nodes;
  if (nodes.length > 0) {
    let startNode: CityRoadNode | null = null;
    let bestD2 = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const dx = n.x - position.x;
      const dz = n.z - position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        startNode = n;
      }
    }

    if (startNode && bestD2 <= 220 * 220) {
      const visitedDist = new Map<number, number>();
      const queue: Array<{ node: CityRoadNode; dist: number }> = [{ node: startNode, dist: Math.sqrt(bestD2) }];
      visitedDist.set(startNode.id, Math.sqrt(bestD2));

      while (queue.length > 0) {
        // Pop shallowest distance node (small local graph, bounded queue).
        let bestIdx = 0;
        for (let q = 1; q < queue.length; q++) {
          if (queue[q].dist < queue[bestIdx].dist) bestIdx = q;
        }
        const curr = queue[bestIdx];
        queue[bestIdx] = queue[queue.length - 1];
        queue.pop();

        lookaheadRoadNodes.push(curr.node.id);
        markPoint(curr.node.x, curr.node.z, false);

        if (curr.dist >= lookaheadDistanceM) continue;

        for (let ni = 0; ni < curr.node.neighbors.length; ni++) {
          const nbr = nodes[curr.node.neighbors[ni]];
          if (!nbr) continue;
          const ex = nbr.x - curr.node.x;
          const ez = nbr.z - curr.node.z;
          const elen = Math.hypot(ex, ez);
          if (elen < 0.5) continue;

          // Follow forward highway splits and moderate turns, skip direct U-turns behind car.
          const align = (ex * dirX + ez * dirZ) / elen;
          if (curr.node !== startNode && align < -0.25) continue;
          if (curr.node === startNode && speedHoriz > 12 && align < -0.1) continue;

          // Rasterize midpoint along long road segments so intervening tiles always prefetch.
          if (elen > fineCellM * 0.6) {
            const segSamples = Math.ceil(elen / (fineCellM * 0.5));
            for (let s = 1; s < segSamples; s++) {
              const f = s / segSamples;
              markPoint(curr.node.x + ex * f, curr.node.z + ez * f, false);
            }
          }

          const nextDist = curr.dist + elen;
          const prev = visitedDist.get(nbr.id);
          if (prev === undefined || nextDist < prev) {
            visitedDist.set(nbr.id, nextDist);
            queue.push({ node: nbr, dist: nextDist });
          }
        }
      }
    }
  }

  return {
    predictedPos,
    lookaheadHorizonSec,
    lookaheadDistanceM,
    priorityFineSectors,
    priorityCoarseSectors,
    lookaheadRoadNodes,
  };
}

export interface SectorStreamEntry {
  key: string;
  tier: 'fine' | 'coarse_hlod';
  centerX: number;
  centerZ: number;
  priority: StreamingAssetPriority;
  stage: StreamingAssetStage;
  desiredActive: boolean;
  distanceM: number;
  etaSec: number;
  lastActiveFrame: number;
  loadCount: number;
  unloadCount: number;
  estimatedBytes: number;
}

export interface SectorTransitionStats {
  requestedReads: string[];
  evictions: string[];
  lookahead: LookaheadPrediction;
  activeFineCount: number;
  activeHlodCount: number;
  readingCount: number;
  ramReadyCount: number;
  vramBudgetedCount: number;
}

const VALID_STAGE_STEPS: Readonly<Record<StreamingAssetStage, readonly StreamingAssetStage[]>> = {
  unloaded: ['reading'],
  reading: ['ramReady', 'unloaded'],
  ramReady: ['vramBudgeted', 'unloaded'],
  vramBudgeted: ['active', 'unloaded'],
  active: ['unloaded'],
};

/**
 * When to work out again which sectors are wanted: it takes a good part of a
 * picture's time on a phone, and in a few pictures the car hardly moves.
 */
export class StreamingPace {
  private waited = 0;
  private x = NaN;
  private z = NaN;

  constructor(private readonly everyFrames: number, private readonly everyM: number) {}

  /** Asked once a picture: how many pictures have gone by since the last plan if a new one is due, else 0. */
  public due(x: number, z: number): number {
    this.waited++;
    // Also true the first time, with no place yet.
    const moved = !(Math.hypot(x - this.x, z - this.z) < this.everyM);
    if (!moved && this.waited < this.everyFrames) return 0;
    const frames = this.waited;
    this.waited = 0;
    this.x = x;
    this.z = z;
    return frames;
  }
}

/**
 * Pure 5-stage sector streaming state machine with strict eviction hysteresis
 * (R_load < R_unload) and ahead-of-time road/collision priority ordering.
 */
export class WorldStreamingStateMachine {
  public readonly entries = new Map<string, SectorStreamEntry>();
  public readonly radii: StreamingRadiusConfig;
  private frameCounter = 0;
  private pinnedTarget: {
    x: number;
    z: number;
    radiusM: number;
    centerCoarseKey: string;
    expiresAtFrame: number | null;
  } | null = null;

  constructor(
    public readonly grid: HierarchicalSectorGrid,
    radii: Partial<StreamingRadiusConfig> = {},
  ) {
    this.radii = { ...DEFAULT_STREAMING_RADII, ...radii };
    if (this.radii.fineUnloadM <= this.radii.fineLoadM) {
      throw new Error('Hysteresis violation: fineUnloadM must be > fineLoadM');
    }
    if (this.radii.hlodUnloadM <= this.radii.hlodLoadM) {
      throw new Error('Hysteresis violation: hlodUnloadM must be > hlodLoadM');
    }
    if (this.radii.collisionUnloadM <= this.radii.collisionLoadM) {
      throw new Error('Hysteresis violation: collisionUnloadM must be > collisionLoadM');
    }

    for (const f of grid.fine.values()) {
      const hasRoadOrCollision = f.roadNodeIds.length > 0 || f.colliderCount > 0;
      this.entries.set(f.key, {
        key: f.key,
        tier: 'fine',
        centerX: f.centerX,
        centerZ: f.centerZ,
        priority: hasRoadOrCollision ? 'collision_road' : 'building_prop',
        stage: 'unloaded',
        desiredActive: false,
        distanceM: Infinity,
        etaSec: Infinity,
        lastActiveFrame: -1,
        loadCount: 0,
        unloadCount: 0,
        estimatedBytes: f.estimatedBytes,
      });
    }
    for (const c of grid.coarse.values()) {
      this.entries.set(c.key, {
        key: c.key,
        tier: 'coarse_hlod',
        centerX: c.centerX,
        centerZ: c.centerZ,
        priority: 'hlod_terrain',
        stage: 'unloaded',
        desiredActive: false,
        distanceM: Infinity,
        etaSec: Infinity,
        lastActiveFrame: -1,
        loadCount: 0,
        unloadCount: 0,
        estimatedBytes: c.estimatedBytes,
      });
    }
  }

  public advanceStage(key: string, next: StreamingAssetStage): boolean {
    const entry = this.entries.get(key);
    if (!entry || entry.stage === next) return false;
    if (!VALID_STAGE_STEPS[entry.stage].includes(next)) {
      throw new Error(`Invalid streaming stage transition for ${key}: ${entry.stage} -> ${next}`);
    }
    const prev = entry.stage;
    entry.stage = next;
    if (next === 'active') {
      entry.loadCount++;
      entry.lastActiveFrame = this.frameCounter;
    } else if (next === 'unloaded' && prev !== 'unloaded') {
      entry.unloadCount++;
    }
    return true;
  }

  /**
   * Evaluates distances + velocity/road lookahead with strict hysteresis.
   * Returns sectors that should begin background reading and sectors safe to evict.
   * `frames`: how many pictures have gone by since the last time.
   */
  public evaluate(
    playerPos: Readonly<Vec3>,
    playerVel: Readonly<Vec3>,
    playerFwd: Readonly<Vec3>,
    roadGraph: Pick<CityRoadGraph, 'nodes'>,
    frames = 1,
  ): SectorTransitionStats {
    this.frameCounter += frames;
    if (this.pinnedTarget?.expiresAtFrame !== null && this.pinnedTarget && this.frameCounter > this.pinnedTarget.expiresAtFrame) {
      this.pinnedTarget = null;
    }
    const lookahead = computeStreamingLookahead(playerPos, playerVel, playerFwd, roadGraph, {
      fineCellM: this.grid.fineCellM,
    });
    const speed = Math.max(1, Math.hypot(playerVel.x, playerVel.z));

    const requestedReads: string[] = [];
    const evictions: string[] = [];
    let activeFineCount = 0;
    let activeHlodCount = 0;
    let readingCount = 0;
    let ramReadyCount = 0;
    let vramBudgetedCount = 0;

    for (const entry of this.entries.values()) {
      const dist = Math.hypot(entry.centerX - playerPos.x, entry.centerZ - playerPos.z);
      entry.distanceM = dist;
      entry.etaSec = dist / speed;

      const isFine = entry.tier === 'fine';
      const inLookahead = isFine
        ? lookahead.priorityFineSectors.has(entry.key)
        : lookahead.priorityCoarseSectors.has(entry.key);

      let inPinnedTarget = false;
      if (this.pinnedTarget) {
        const pDist = Math.hypot(entry.centerX - this.pinnedTarget.x, entry.centerZ - this.pinnedTarget.z);
        inPinnedTarget = isFine
          ? pDist <= this.pinnedTarget.radiusM
          : entry.key === this.pinnedTarget.centerCoarseKey || pDist <= this.radii.hlodLoadM * 0.65;
      }

      const loadR =
        !isFine
          ? this.radii.hlodLoadM
          : entry.priority === 'collision_road'
            ? this.radii.collisionLoadM
            : this.radii.fineLoadM;
      const unloadR =
        !isFine
          ? this.radii.hlodUnloadM
          : entry.priority === 'collision_road'
            ? this.radii.collisionUnloadM
            : this.radii.fineUnloadM;

      if (inLookahead || inPinnedTarget || dist <= loadR) {
        entry.desiredActive = true;
      } else if (dist > unloadR) {
        entry.desiredActive = false;
      }
      // Inside hysteresis band [loadR, unloadR]: keep current desiredActive untouched!

      if (entry.desiredActive) {
        if (entry.stage === 'unloaded') {
          this.advanceStage(entry.key, 'reading');
          requestedReads.push(entry.key);
        }
      } else if (entry.stage !== 'unloaded') {
        evictions.push(entry.key);
      }

      if (entry.stage === 'active') {
        entry.lastActiveFrame = this.frameCounter;
        if (isFine) activeFineCount++;
        else activeHlodCount++;
      } else if (entry.stage === 'reading') readingCount++;
      else if (entry.stage === 'ramReady') ramReadyCount++;
      else if (entry.stage === 'vramBudgeted') vramBudgetedCount++;
    }

    // Sort requested reads strictly by priority tier, then nearest ETA/distance.
    requestedReads.sort((ka, kb) => {
      const a = this.entries.get(ka)!;
      const b = this.entries.get(kb)!;
      const pDiff = STREAMING_PRIORITY_ORDER[a.priority] - STREAMING_PRIORITY_ORDER[b.priority];
      if (pDiff !== 0) return pDiff;
      return a.distanceM - b.distanceM;
    });

    // Sort evictions furthest-first so outer chunks free VRAM first.
    evictions.sort((ka, kb) => this.entries.get(kb)!.distanceM - this.entries.get(ka)!.distanceM);

    return {
      requestedReads,
      evictions,
      lookahead,
      activeFineCount,
      activeHlodCount,
      readingCount,
      ramReadyCount,
      vramBudgetedCount,
    };
  }

  /** Checks whether every road/collision sector along the vehicle's immediate lookahead is active. */
  public isCollisionPathReady(
    playerPos: Readonly<Vec3>,
    playerVel: Readonly<Vec3>,
    playerFwd: Readonly<Vec3>,
    roadGraph: Pick<CityRoadGraph, 'nodes'>,
  ): { ready: boolean; pendingKeys: string[] } {
    const pred = computeStreamingLookahead(playerPos, playerVel, playerFwd, roadGraph, {
      fineCellM: this.grid.fineCellM,
    });
    const pendingKeys: string[] = [];
    for (const key of pred.priorityFineSectors) {
      const e = this.entries.get(key);
      if (!e) continue;
      if (e.priority === 'collision_road' && e.stage !== 'active') {
        pendingKeys.push(key);
      }
    }
    return { ready: pendingKeys.length === 0, pendingKeys };
  }

  /**
   * Marks fine & coarse sectors around a fast-travel target `(x, z)` for
   * background prefetch while the player hovers or confirms on the world map.
   * Returns newly transitioned sector keys ordered collision_road -> hlod_terrain -> building_prop.
   */
  public prefetchTarget(x: number, z: number, radiusM = 220, persistent = false): string[] {
    const requestedReads: string[] = [];
    const { tx, tz } = fineSectorCoords(x, z, this.grid.fineCellM);
    const centerCoarseKey = coarseSectorCoords(tx, tz).key;
    this.pinnedTarget = {
      x,
      z,
      radiusM,
      centerCoarseKey,
      expiresAtFrame: persistent ? null : this.frameCounter + 180,
    };

    for (const entry of this.entries.values()) {
      const dist = Math.hypot(entry.centerX - x, entry.centerZ - z);
      const shouldPrefetch =
        entry.tier === 'fine'
          ? dist <= radiusM
          : entry.key === centerCoarseKey || dist <= this.radii.hlodLoadM * 0.65;
      if (!shouldPrefetch) continue;

      entry.desiredActive = true;
      if (entry.stage === 'unloaded') {
        this.advanceStage(entry.key, 'reading');
        requestedReads.push(entry.key);
      }
    }

    requestedReads.sort((ka, kb) => {
      const a = this.entries.get(ka)!;
      const b = this.entries.get(kb)!;
      const pDiff = STREAMING_PRIORITY_ORDER[a.priority] - STREAMING_PRIORITY_ORDER[b.priority];
      if (pDiff !== 0) return pDiff;
      return Math.hypot(a.centerX - x, a.centerZ - z) - Math.hypot(b.centerX - x, b.centerZ - z);
    });
    return requestedReads;
  }

  public clearPrefetchPin(): void {
    this.pinnedTarget = null;
  }

  /**
   * Minimum-Viable Spawn Readiness Gate (PDF 04):
   * Blocks fast-travel drop ONLY until target road/collision sectors immediately around
   * `(x, z)` are active. Far buildings and high-res peripheral clutter never block spawning.
   */
  public isMinimumViableReady(
    x: number,
    z: number,
  ): { ready: boolean; pendingRoadKeys: string[]; totalRoadSectors: number; activeRoadSectors: number } {
    const checkRadiusM = this.grid.fineCellM * 1.15;
    const pendingRoadKeys: string[] = [];
    let totalRoadSectors = 0;
    let activeRoadSectors = 0;

    for (const entry of this.entries.values()) {
      if (entry.tier !== 'fine' || entry.priority !== 'collision_road') continue;
      const dist = Math.hypot(entry.centerX - x, entry.centerZ - z);
      if (dist > checkRadiusM) continue;
      totalRoadSectors++;
      if (entry.stage === 'active') activeRoadSectors++;
      else pendingRoadKeys.push(entry.key);
    }

    return {
      ready: pendingRoadKeys.length === 0,
      pendingRoadKeys,
      totalRoadSectors,
      activeRoadSectors,
    };
  }
}

/**
 * Computes Bayer 4x4 crossfade opacity values for smooth LOD0 -> LOD1 -> HLOD transitions.
 * Positive lodFade [0..1] fades an item smoothly in/out; negative (-threshold) instructs
 * the complementary pixel dither discard (`bayer4x4 <= -uLodFade`) so two LOD levels trade
 * pixels seamlessly with zero screen-door holes or Z-fighting.
 */
export interface LodCrossfadeBand {
  nearStartM: number;
  nearEndM: number;
  farStartM: number;
  farEndM: number;
}

export const DEFAULT_LOD_CROSSFADE: Readonly<LodCrossfadeBand> = {
  nearStartM: 250,
  nearEndM: 300,
  farStartM: 340,
  farEndM: 420,
};

export function evaluateLodCrossfade(
  distM: number,
  useDither: boolean,
  band: Readonly<LodCrossfadeBand> = DEFAULT_LOD_CROSSFADE,
): { drawFine: boolean; fineFade: number; drawHlod: boolean; hlodFade: number } {
  if (distM <= band.farStartM) {
    return { drawFine: true, fineFade: 1, drawHlod: false, hlodFade: 0 };
  }
  if (distM >= band.farEndM) {
    return { drawFine: false, fineFade: 0, drawHlod: true, hlodFade: 1 };
  }
  const t = (distM - band.farStartM) / Math.max(1e-4, band.farEndM - band.farStartM);
  if (!useDither) {
    return t < 0.5
      ? { drawFine: true, fineFade: 1, drawHlod: false, hlodFade: 0 }
      : { drawFine: false, fineFade: 0, drawHlod: true, hlodFade: 1 };
  }
  const fineAlpha = Math.max(0.02, Math.min(0.98, 1 - t));
  return {
    drawFine: true,
    fineFade: fineAlpha,
    drawHlod: true,
    hlodFade: -fineAlpha,
  };
}

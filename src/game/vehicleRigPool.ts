import type { DetachablePartKey } from '@metro/sim/engine/physics';
import type { GPUMesh, WebGL2Renderer } from '../engine/renderer';

export interface ModularGpuRig {
  body: GPUMesh;
  glass: GPUMesh | null;
  cockpit: GPUMesh;
  wheel: GPUMesh;
  rotor: GPUMesh;
  caliper: GPUMesh;
  suspensionArm: GPUMesh;
  kits: Record<DetachablePartKey, GPUMesh>;
  windowTint: number;
}

export interface VehicleRigPoolMetrics {
  liveCount: number;
  capacity: number;
  evictions: number;
  prewarmHits: number;
}

const KIT_KEYS: readonly DetachablePartKey[] = ['frontBumper', 'rearBumper', 'spoiler', 'hood'];

/**
 * Releases every GPU mesh belonging to a `ModularGpuRig` via `renderer.releaseMesh`.
 */
export function releaseModularGpuRig(renderer: Pick<WebGL2Renderer, 'releaseMesh'>, rig: ModularGpuRig): void {
  renderer.releaseMesh(rig.body);
  if (rig.glass) renderer.releaseMesh(rig.glass);
  renderer.releaseMesh(rig.cockpit);
  renderer.releaseMesh(rig.wheel);
  renderer.releaseMesh(rig.rotor);
  renderer.releaseMesh(rig.caliper);
  renderer.releaseMesh(rig.suspensionArm);
  for (let i = 0; i < KIT_KEYS.length; i++) {
    renderer.releaseMesh(rig.kits[KIT_KEYS[i]]);
  }
}

/**
 * Bounded LRU pool for modular player vehicle GPU rigs (default cap = 4 rigs).
 * Supports garage hover pre-warming and explicit GPU mesh eviction when swapping
 * cars on the fly, while protecting the currently mounted active rig.
 */
export class VehicleRigPool<TRig = ModularGpuRig> {
  private readonly entries = new Map<string, TRig>();
  private readonly prewarmedKeys = new Set<string>();
  public readonly capacity: number;
  public evictions = 0;
  public prewarmHits = 0;

  constructor(
    capacity = 4,
    private readonly onEvict: (rig: TRig, key: string) => void = () => {},
  ) {
    this.capacity = Math.max(2, Math.floor(capacity));
  }

  public get liveCount(): number {
    return this.entries.size;
  }

  public has(key: string): boolean {
    return this.entries.has(key);
  }

  /**
   * Ensures `key` is resident and bumped to MRU position without making it active yet.
   */
  public prewarm(key: string, buildFn: () => TRig, protectedKey?: string): TRig {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.touch(key, existing);
      return existing;
    }
    const built = buildFn();
    this.prewarmedKeys.add(key);
    this.entries.set(key, built);
    this.evictIfNeeded(protectedKey, key);
    return built;
  }

  /**
   * Acquires `key` for active rendering, updating LRU recency and counting
   * prewarm hits if it was already staged during garage browsing.
   */
  public acquire(key: string, buildFn: () => TRig, protectedKey?: string): TRig {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      if (this.prewarmedKeys.delete(key)) {
        this.prewarmHits++;
      }
      this.touch(key, existing);
      return existing;
    }
    const built = buildFn();
    this.entries.set(key, built);
    this.evictIfNeeded(protectedKey, key);
    return built;
  }

  public getMetrics(): VehicleRigPoolMetrics {
    return {
      liveCount: this.entries.size,
      capacity: this.capacity,
      evictions: this.evictions,
      prewarmHits: this.prewarmHits,
    };
  }

  public disposeAll(): void {
    for (const [key, rig] of this.entries) {
      this.onEvict(rig, key);
    }
    this.entries.clear();
    this.prewarmedKeys.clear();
  }

  private touch(key: string, rig: TRig): void {
    this.entries.delete(key);
    this.entries.set(key, rig);
  }

  private evictIfNeeded(protectedKey?: string, justInsertedKey?: string): void {
    while (this.entries.size > this.capacity) {
      let victimKey: string | null = null;
      for (const candidate of this.entries.keys()) {
        if (candidate === protectedKey || candidate === justInsertedKey) continue;
        victimKey = candidate;
        break;
      }
      if (victimKey === null) {
        // Fallback if only protected/justInserted remain (capacity >= 2 avoids this)
        for (const candidate of this.entries.keys()) {
          if (candidate !== justInsertedKey) {
            victimKey = candidate;
            break;
          }
        }
      }
      if (victimKey === null) break;
      const rig = this.entries.get(victimKey);
      this.entries.delete(victimKey);
      this.prewarmedKeys.delete(victimKey);
      if (rig !== undefined) {
        this.evictions++;
        this.onEvict(rig, victimKey);
      }
    }
  }
}

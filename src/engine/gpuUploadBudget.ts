import { STREAMING_PRIORITY_ORDER, StreamingAssetPriority } from '@metro/sim/game/worldStreaming';

export interface GpuBudgetConfig {
  /** Maximum bytes uploaded to GPU VRAM per render frame (default 384 KiB). */
  maxUploadBytesPerFrame: number;
  /** Maximum upload operations per frame (default 6). */
  maxUploadOpsPerFrame: number;
  /** Maximum GPU resource unmap/release operations per frame (default 8). */
  maxUnmapOpsPerFrame: number;
}

export const DEFAULT_GPU_BUDGET: Readonly<GpuBudgetConfig> = {
  maxUploadBytesPerFrame: 384 * 1024,
  maxUploadOpsPerFrame: 6,
  maxUnmapOpsPerFrame: 8,
};

export interface GpuUploadTask {
  id: string;
  priority: StreamingAssetPriority;
  byteSize: number;
  /** Runs when budgeted for GPU upload (typically uploads buffers/mips & activates sector). */
  execute: () => void;
  /** Optional cancellation check: if false, skipped & discarded before consuming budget. */
  isStillWanted?: () => boolean;
}

export interface GpuUnmapTask {
  id: string;
  execute: () => void;
}

export interface GpuBudgetFrameStats {
  bytesUploaded: number;
  uploadsExecuted: number;
  unmapsExecuted: number;
  remainingUploadQueue: number;
  remainingUnmapQueue: number;
}

/**
 * Enforces hard per-frame VRAM upload and eviction budgets so large sectors,
 * HLOD clusters, and high-res texture mips trickle smoothly across frames while
 * road/collision geometry always gets immediate top priority.
 */
export class GpuUploadBudget {
  public readonly config: GpuBudgetConfig;
  private readonly uploadQueue: GpuUploadTask[] = [];
  private readonly uploadIds = new Set<string>();
  private readonly unmapQueue: GpuUnmapTask[] = [];
  private readonly unmapIds = new Set<string>();

  public totalBytesUploaded = 0;
  public totalUploads = 0;
  public totalUnmaps = 0;

  constructor(config: Partial<GpuBudgetConfig> = {}) {
    this.config = { ...DEFAULT_GPU_BUDGET, ...config };
  }

  public enqueueUpload(task: GpuUploadTask): boolean {
    if (this.uploadIds.has(task.id)) return false;
    this.uploadIds.add(task.id);
    this.uploadQueue.push(task);
    return true;
  }

  public cancelUpload(id: string): boolean {
    if (!this.uploadIds.delete(id)) return false;
    const idx = this.uploadQueue.findIndex((t) => t.id === id);
    if (idx >= 0) this.uploadQueue.splice(idx, 1);
    return true;
  }

  public enqueueUnmap(task: GpuUnmapTask): boolean {
    if (this.unmapIds.has(task.id)) return false;
    this.unmapIds.add(task.id);
    this.unmapQueue.push(task);
    return true;
  }

  public get pendingUploads(): number {
    return this.uploadQueue.length;
  }

  public get pendingUnmaps(): number {
    return this.unmapQueue.length;
  }

  /**
   * Drains highest-priority upload and unmap queues within this frame's budgets.
   * Note: even if a single `collision_road` chunk exceeds `maxUploadBytesPerFrame`,
   * the first critical item is allowed through so physics roads never starve.
   */
  public processFrame(
    overrideBytesBudget?: number,
    overrideOpsBudget?: number,
  ): GpuBudgetFrameStats {
    const maxBytes = overrideBytesBudget ?? this.config.maxUploadBytesPerFrame;
    const maxOps = overrideOpsBudget ?? this.config.maxUploadOpsPerFrame;

    if (this.uploadQueue.length > 1) {
      this.uploadQueue.sort(
        (a, b) => STREAMING_PRIORITY_ORDER[a.priority] - STREAMING_PRIORITY_ORDER[b.priority],
      );
    }

    let bytesUploaded = 0;
    let uploadsExecuted = 0;

    while (this.uploadQueue.length > 0 && uploadsExecuted < maxOps) {
      const next = this.uploadQueue[0];
      if (next.isStillWanted && !next.isStillWanted()) {
        this.uploadQueue.shift();
        this.uploadIds.delete(next.id);
        continue;
      }

      const fitsBudget = bytesUploaded + next.byteSize <= maxBytes;
      const criticalFirstOp = uploadsExecuted === 0 && next.priority === 'collision_road';
      if (!fitsBudget && !criticalFirstOp && uploadsExecuted > 0) {
        break;
      }
      if (!fitsBudget && !criticalFirstOp && next.byteSize > maxBytes && uploadsExecuted === 0) {
        // Allow one oversized item through when nothing else ran this frame to prevent head-of-line deadlock,
        // unless budget is explicitly 0 (paused/frozen).
        if (maxBytes <= 0) break;
      }

      this.uploadQueue.shift();
      this.uploadIds.delete(next.id);
      next.execute();
      bytesUploaded += next.byteSize;
      uploadsExecuted++;
      this.totalBytesUploaded += next.byteSize;
      this.totalUploads++;
    }

    let unmapsExecuted = 0;
    while (this.unmapQueue.length > 0 && unmapsExecuted < this.config.maxUnmapOpsPerFrame) {
      const task = this.unmapQueue.shift()!;
      this.unmapIds.delete(task.id);
      task.execute();
      unmapsExecuted++;
      this.totalUnmaps++;
    }

    return {
      bytesUploaded,
      uploadsExecuted,
      unmapsExecuted,
      remainingUploadQueue: this.uploadQueue.length,
      remainingUnmapQueue: this.unmapQueue.length,
    };
  }

  public clear(): void {
    this.uploadQueue.length = 0;
    this.uploadIds.clear();
    this.unmapQueue.length = 0;
    this.unmapIds.clear();
  }
}

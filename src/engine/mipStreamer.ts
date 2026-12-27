import { GpuUploadBudget } from './gpuUploadBudget';

/**
 * Coarse-to-fine mip streaming tiers (0 = coarse 1/4 res, 1 = medium 1/2 res, 2 = full resolution).
 */
export type MipTier = 0 | 1 | 2;

export function desiredMipTierForDistance(distanceM: number): MipTier {
  if (distanceM <= 180) return 2;
  if (distanceM <= 420) return 1;
  return 0;
}

export interface StreamedTextureSlot {
  id: string;
  texture: WebGLTexture;
  fullCanvas: HTMLCanvasElement;
  currentTier: MipTier;
  targetTier: MipTier;
  queued: boolean;
}

function downsampleCanvas(src: HTMLCanvasElement, factor: number): HTMLCanvasElement {
  const w = Math.max(4, Math.floor(src.width / factor));
  const h = Math.max(4, Math.floor(src.height / factor));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(src, 0, 0, w, h);
  }
  return c;
}

function uploadCanvasAtTier(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture,
  fullCanvas: HTMLCanvasElement,
  tier: MipTier,
): number {
  const source =
    tier === 2
      ? fullCanvas
      : downsampleCanvas(fullCanvas, tier === 1 ? 2 : 4);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return source.width * source.height * 4;
}

/**
 * Streams high-resolution texture mips progressively into VRAM behind critical
 * collision/road and geometry uploads via `GpuUploadBudget` (`high_res_mip` tier).
 */
export class TextureMipStreamer {
  private readonly slots = new Map<string, StreamedTextureSlot>();

  constructor(private readonly gl: WebGL2RenderingContext) {}

  public register(id: string, texture: WebGLTexture, fullCanvas: HTMLCanvasElement, initialTier: MipTier = 0): void {
    const existing = this.slots.get(id);
    if (existing) {
      existing.texture = texture;
      existing.fullCanvas = fullCanvas;
      existing.currentTier = initialTier;
      existing.targetTier = initialTier;
      existing.queued = false;
      return;
    }
    this.slots.set(id, {
      id,
      texture,
      fullCanvas,
      currentTier: initialTier,
      targetTier: initialTier,
      queued: false,
    });
  }

  public requestDistanceTier(id: string, distanceM: number, budget: GpuUploadBudget): void {
    const slot = this.slots.get(id);
    if (!slot) return;
    const desired = desiredMipTierForDistance(distanceM);
    if (desired > slot.targetTier) slot.targetTier = desired;
    if (slot.currentTier < slot.targetTier && !slot.queued) {
      slot.queued = true;
      const nextTier: MipTier = slot.currentTier === 0 ? 1 : 2;
      const div = nextTier === 1 ? 2 : 1;
      const bytes = Math.max(
        1024,
        Math.floor((slot.fullCanvas.width / div) * (slot.fullCanvas.height / div) * 4),
      );
      budget.enqueueUpload({
        id: `mip:${slot.id}:${nextTier}`,
        priority: 'high_res_mip',
        byteSize: bytes,
        execute: () => {
          slot.queued = false;
          uploadCanvasAtTier(this.gl, slot.texture, slot.fullCanvas, nextTier);
          slot.currentTier = nextTier;
          if (slot.currentTier < slot.targetTier) {
            this.requestDistanceTier(slot.id, 0, budget);
          }
        },
      });
    }
  }

  public promoteAllImmediate(budget: GpuUploadBudget): void {
    for (const slot of this.slots.values()) {
      slot.targetTier = 2;
      this.requestDistanceTier(slot.id, 0, budget);
    }
  }

  public getTier(id: string): MipTier | undefined {
    return this.slots.get(id)?.currentTier;
  }

  public clear(): void {
    this.slots.clear();
  }
}

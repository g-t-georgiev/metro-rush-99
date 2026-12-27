import { mat4, Mat4, quat, Quat, vec3 } from '@metro/sim/engine/math';
import { RingBuffer } from '@metro/sim/game/worldStreaming';
import { createBoxMesh } from './mesh';
import { InstancedMeshBatch, WebGL2Renderer } from './renderer';

export interface SkidDecalSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  yawRad: number;
  lengthM: number;
  widthM: number;
  tint: [number, number, number, number];
}

/**
 * Fixed-capacity pre-allocated ring buffer for persistent tire skid-marks and
 * off-road tread tracks. Emits decals without runtime heap allocations and
 * overwrites the oldest strip smoothly when full.
 */
export class DecalRingBuffer {
  public readonly ring: RingBuffer<SkidDecalSlot>;
  public readonly batch: InstancedMeshBatch;
  private dirty = false;

  private readonly tmpPos = vec3.create();
  private readonly tmpRot: Quat = quat.identity();
  private readonly tmpScale = vec3.create();
  private readonly tmpMat: Mat4 = mat4.create();

  constructor(renderer: WebGL2Renderer, whiteTexture: WebGLTexture, maxDecals = 240) {
    this.ring = new RingBuffer<SkidDecalSlot>(maxDecals, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      yawRad: 0,
      lengthM: 1,
      widthM: 0.25,
      tint: [0.08, 0.08, 0.09, 0.65],
    }));

    const quadMesh = renderer.uploadMesh(createBoxMesh(1, 0.015, 1, [1, 1, 1]));
    this.batch = renderer.createInstancedBatch(quadMesh, whiteTexture, maxDecals);
    this.batch.castShadow = false;
  }

  public addTrack(
    x: number,
    y: number,
    z: number,
    yawRad: number,
    lengthM: number,
    widthM: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
  ): void {
    const slot = this.ring.allocateSlot();
    slot.active = true;
    slot.x = x;
    slot.y = y + 0.025;
    slot.z = z;
    slot.yawRad = yawRad;
    slot.lengthM = Math.max(0.35, Math.min(4.5, lengthM));
    slot.widthM = Math.max(0.18, Math.min(0.65, widthM));
    slot.tint[0] = r;
    slot.tint[1] = g;
    slot.tint[2] = b;
    slot.tint[3] = Math.max(0.1, Math.min(0.95, alpha));
    this.dirty = true;
  }

  public clear(): void {
    this.ring.clear();
    this.batch.instanceCount = 0;
    this.dirty = false;
  }

  public upload(renderer: WebGL2Renderer): void {
    if (!this.dirty) return;
    this.dirty = false;
    let count = 0;
    this.ring.forEach((slot) => {
      if (!slot.active) return;
      vec3.set(this.tmpPos, slot.x, slot.y, slot.z);
      quat.fromEulerYXZ(this.tmpRot, slot.yawRad, 0, 0);
      vec3.set(this.tmpScale, slot.widthM, 1, slot.lengthM);
      mat4.fromPositionQuatScale(this.tmpMat, this.tmpPos, this.tmpRot, this.tmpScale);
      renderer.setInstanceTransform(this.batch, count++, this.tmpMat, slot.tint);
    });
    renderer.uploadInstancedBatch(this.batch, count);
  }
}

/**
 * Pure non-GL helper for testing zero-allocation skid decal ring rotation without WebGL.
 */
export function createHeadlessDecalRing(maxDecals = 240): RingBuffer<SkidDecalSlot> {
  return new RingBuffer<SkidDecalSlot>(maxDecals, () => ({
    active: false,
    x: 0,
    y: 0,
    z: 0,
    yawRad: 0,
    lengthM: 1,
    widthM: 0.25,
    tint: [0.08, 0.08, 0.09, 0.65],
  }));
}

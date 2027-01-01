import type { GpuResourceTracker } from './gpuResources';
import type { GPUMesh, RenderItem } from './renderer';
import { COLOR_ATTRIB, PAINT_ATTRIB } from './sceneShader';

/** How many colors of its own an item can have. */
export const ITEM_COLORS = 3;

/** A matrix, a tint and the colors. */
export const ITEM_FLOATS = 16 + 4 + ITEM_COLORS * 3;
const STRIDE = ITEM_FLOATS * Float32Array.BYTES_PER_ELEMENT;

/** Items that share a mesh, one after another in the instance data. */
export interface ItemRun {
  item: RenderItem;
  first: number;
  count: number;
}

/** Writes the items' instance data, those of one mesh together and otherwise in the order given. Returns how many runs there are. */
export function packItems(items: readonly RenderItem[], data: Float32Array, runs: ItemRun[]): number {
  let n = 0;
  for (const item of items) {
    let r = 0;
    while (r < n && runs[r].item.mesh !== item.mesh) r++;
    if (r < n) runs[r].count++;
    else if (runs[n]) Object.assign(runs[n++], { item, count: 1 });
    else runs[n++] = { item, first: 0, count: 1 };
  }
  for (let r = 0, at = 0; r < n; r++) {
    const run = runs[r];
    run.first = at;
    for (const item of items) {
      if (item.mesh !== run.item.mesh) continue;
      const o = at++ * ITEM_FLOATS;
      data.set(item.worldMatrix, o);
      data.set(item.tint, o + 16);
      for (let c = 0; c < ITEM_COLORS; c++) {
        const color = item.colors?.[c];
        for (let k = 0; k < 3; k++) data[o + 20 + c * 3 + k] = color ? color[k] : 1;
      }
    }
  }
  return n;
}

/**
 * Draws the items marked `instanced` (people, round shadows): one draw call
 * per mesh, however many there are and whatever each one's place, size, tint
 * and colors. Which are drawn is up to the caller, for each view anew.
 */
export class InstancedItems {
  private data = new Float32Array(64 * ITEM_FLOATS);
  private readonly runs: ItemRun[] = [];
  /** One for each time a frame draws, so that none is written again while the frame still reads it. */
  private readonly buffers: Array<{ buffer: WebGLBuffer; floats: number }> = [];
  private next = 0;
  private readonly vaos = new Map<GPUMesh, WebGLVertexArrayObject>();

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly gpu: GpuResourceTracker,
  ) {}

  public beginFrame(): void {
    this.next = 0;
  }

  /** Draws them with the program in use. Returns the draw calls. */
  public draw(items: readonly RenderItem[], useTexture?: (texture: WebGLTexture) => void): number {
    if (items.length === 0) return 0;
    const { gl } = this;
    const floats = items.length * ITEM_FLOATS;
    if (floats > this.data.length) this.data = new Float32Array(floats * 2);
    const n = packItems(items, this.data, this.runs);
    const buffer = this.load(floats);
    for (let i = 0; i < n; i++) {
      const { item, first, count } = this.runs[i];
      useTexture?.(item.texture);
      gl.bindVertexArray(this.vaoOf(item.mesh));
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (let k = 0; k < 5; k++) gl.vertexAttribPointer(4 + k, 4, gl.FLOAT, false, STRIDE, first * STRIDE + k * 16);
      for (let k = 0; k < ITEM_COLORS; k++) gl.vertexAttribPointer(COLOR_ATTRIB + k, 3, gl.FLOAT, false, STRIDE, first * STRIDE + 80 + k * 12);
      gl.drawElementsInstanced(gl.TRIANGLES, item.mesh.indexCount, gl.UNSIGNED_SHORT, 0, count);
    }
    return n;
  }

  public release(mesh: GPUMesh): void {
    const vao = this.vaos.get(mesh);
    if (!vao) return;
    this.gpu.releaseVao(vao);
    this.vaos.delete(mesh);
  }

  private load(floats: number): WebGLBuffer {
    const { gl } = this;
    let slot = this.buffers[this.next];
    if (!slot) {
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error('Failed to create instance buffer');
      this.buffers.push((slot = { buffer: this.gpu.buffer(buffer), floats: 0 }));
    }
    this.next++;
    gl.bindBuffer(gl.ARRAY_BUFFER, slot.buffer);
    if (slot.floats < floats) {
      slot.floats = this.data.length;
      gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, floats);
    return slot.buffer;
  }

  private vaoOf(mesh: GPUMesh): WebGLVertexArrayObject {
    const known = this.vaos.get(mesh);
    if (known) return known;
    const { gl } = this;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create instanced VAO');
    this.gpu.vao(vao);
    gl.bindVertexArray(vao);
    bindMesh(gl, mesh);
    for (const loc of [4, 5, 6, 7, 8, ...Array.from({ length: ITEM_COLORS }, (_, k) => COLOR_ATTRIB + k)]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribDivisor(loc, 1);
    }
    this.vaos.set(mesh, vao);
    return vao;
  }
}

/** Has the bound vertex array read a mesh's own buffers. */
export function bindMesh(gl: WebGL2RenderingContext, mesh: GPUMesh): void {
  const attrib = (loc: number, size: number, buffer: WebGLBuffer): void => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  };
  attrib(0, 3, mesh.vboPos);
  attrib(1, 3, mesh.vboNorm);
  attrib(2, 2, mesh.vboUv);
  attrib(3, 3, mesh.vboCol);
  if (mesh.vboPaint) attrib(PAINT_ATTRIB, 1, mesh.vboPaint);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
}

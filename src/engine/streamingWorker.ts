import { MeshData } from './mesh';
import { simplifyMeshForLod } from './lodGenerator';

export interface WorkerDecodeRequest {
  id: number;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint16Array;
  /** Target triangle retention ratio (1.0 = unpack/validate only; < 0.99 = cluster-decimate off-thread). */
  simplifyRatio: number;
}

export interface WorkerDecodeResponse {
  id: number;
  mesh: MeshData;
  ranInWorkerThread: boolean;
}

/**
 * Pure synchronous kernel shared with the fallback path so headless Bun tests
 * and environments without Web Workers execute identical geometry packing/decimation.
 */
export function processSectorMeshDecodeSync(req: WorkerDecodeRequest): MeshData {
  const src: MeshData = {
    positions: req.positions,
    normals: req.normals,
    uvs: req.uvs,
    colors: req.colors,
    indices: req.indices,
    boundingRadius: 0,
  };
  let maxSq = 0;
  for (let i = 0; i < src.positions.length; i += 3) {
    const x = src.positions[i];
    const y = src.positions[i + 1];
    const z = src.positions[i + 2];
    const d = x * x + y * y + z * z;
    if (d > maxSq) maxSq = d;
  }
  src.boundingRadius = Math.sqrt(maxSq);
  if (req.simplifyRatio >= 0.99 || src.indices.length <= 36) {
    return src;
  }
  return simplifyMeshForLod(src, req.simplifyRatio);
}

// Self-contained ES module-free background Web Worker script using zero-copy Transferable ArrayBuffers.
const WORKER_SCRIPT_SOURCE = `
self.onmessage = function(ev) {
  var d = ev.data;
  var pos = new Float32Array(d.positions);
  var norm = new Float32Array(d.normals);
  var uv = new Float32Array(d.uvs);
  var col = new Float32Array(d.colors);
  var idx = new Uint16Array(d.indices);
  var ratio = d.simplifyRatio;

  var vertCount = (pos.length / 3) | 0;
  var maxSq = 0;
  var minX = Infinity, minY = Infinity, minZ = Infinity;
  var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (var i = 0; i < vertCount; i++) {
    var x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    var dSq = x * x + y * y + z * z;
    if (dSq > maxSq) maxSq = dSq;
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  var boundingRadius = Math.sqrt(maxSq);

  if (ratio < 0.99 && idx.length > 36 && vertCount > 0) {
    var span = Math.max(0.1, maxX - minX, maxY - minY, maxZ - minZ);
    var gridSteps = Math.max(3, Math.round(6 + 22 * Math.sqrt(Math.max(0.05, ratio))));
    var cell = span / gridSteps;
    var buckets = new Map();
    var remap = new Uint32Array(vertCount);
    var ordered = [];
    for (var vi = 0; vi < vertCount; vi++) {
      var px = pos[vi * 3], py = pos[vi * 3 + 1], pz = pos[vi * 3 + 2];
      var gx = Math.floor((px - minX) / cell);
      var gy = Math.floor((py - minY) / cell);
      var gz = Math.floor((pz - minZ) / cell);
      var qnx = ratio > 0.35 ? Math.round(norm[vi * 3] * 1.5) : 0;
      var qny = ratio > 0.35 ? Math.round(norm[vi * 3 + 1] * 1.5) : 0;
      var qnz = ratio > 0.35 ? Math.round(norm[vi * 3 + 2] * 1.5) : 0;
      var key = gx + ',' + gy + ',' + gz + '|' + qnx + ',' + qny + ',' + qnz;
      var b = buckets.get(key);
      if (!b) {
        b = { c: 0, px: 0, py: 0, pz: 0, nx: 0, ny: 0, nz: 0, u: 0, v: 0, r: 0, g: 0, b: 0, outIdx: ordered.length };
        buckets.set(key, b);
        ordered.push(b);
      }
      b.c++;
      b.px += px; b.py += py; b.pz += pz;
      b.nx += norm[vi * 3]; b.ny += norm[vi * 3 + 1]; b.nz += norm[vi * 3 + 2];
      b.u += uv[vi * 2]; b.v += uv[vi * 2 + 1];
      b.r += col[vi * 3]; b.g += col[vi * 3 + 1]; b.b += col[vi * 3 + 2];
      remap[vi] = b.outIdx;
    }

    var outIdx = [];
    var used = new Int32Array(ordered.length);
    for (var ui = 0; ui < used.length; ui++) used[ui] = -1;
    var nextVert = 0;
    for (var t = 0; t + 2 < idx.length; t += 3) {
      var a = remap[idx[t]], bb = remap[idx[t + 1]], cc = remap[idx[t + 2]];
      if (a === bb || bb === cc || a === cc) continue;
      if (used[a] < 0) used[a] = nextVert++;
      if (used[bb] < 0) used[bb] = nextVert++;
      if (used[cc] < 0) used[cc] = nextVert++;
      outIdx.push(used[a], used[bb], used[cc]);
    }

    if (outIdx.length > 0 && nextVert <= 65535) {
      pos = new Float32Array(nextVert * 3);
      norm = new Float32Array(nextVert * 3);
      uv = new Float32Array(nextVert * 2);
      col = new Float32Array(nextVert * 3);
      for (var oi = 0; oi < ordered.length; oi++) {
        var dst = used[oi];
        if (dst < 0) continue;
        var bk = ordered[oi];
        var inv = 1 / bk.c;
        pos[dst * 3] = bk.px * inv;
        pos[dst * 3 + 1] = bk.py * inv;
        pos[dst * 3 + 2] = bk.pz * inv;
        var nl = Math.hypot(bk.nx, bk.ny, bk.nz) || 1;
        norm[dst * 3] = bk.nx / nl;
        norm[dst * 3 + 1] = bk.ny / nl;
        norm[dst * 3 + 2] = bk.nz / nl;
        uv[dst * 2] = bk.u * inv;
        uv[dst * 2 + 1] = bk.v * inv;
        col[dst * 3] = bk.r * inv;
        col[dst * 3 + 1] = bk.g * inv;
        col[dst * 3 + 2] = bk.b * inv;
      }
      idx = new Uint16Array(outIdx);
      maxSq = 0;
      for (var mi = 0; mi < pos.length; mi += 3) {
        var md = pos[mi] * pos[mi] + pos[mi + 1] * pos[mi + 1] + pos[mi + 2] * pos[mi + 2];
        if (md > maxSq) maxSq = md;
      }
      boundingRadius = Math.sqrt(maxSq);
    }
  }

  self.postMessage(
    {
      id: d.id,
      positions: pos.buffer,
      normals: norm.buffer,
      uvs: uv.buffer,
      colors: col.buffer,
      indices: idx.buffer,
      boundingRadius: boundingRadius,
    },
    [pos.buffer, norm.buffer, uv.buffer, col.buffer, idx.buffer]
  );
};
`;

/**
 * Background Web Worker bridge for asynchronous off-thread geometry unpacking
 * & LOD/HLOD clustering with graceful microtask fallback in headless test environments.
 */
export class StreamingWorkerClient {
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (res: WorkerDecodeResponse) => void; reject: (err: unknown) => void }
  >();
  public readonly usesRealWorker: boolean;

  constructor() {
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        const blob = new Blob([WORKER_SCRIPT_SOURCE], { type: 'application/javascript' });
        this.workerUrl = URL.createObjectURL(blob);
        this.worker = new Worker(this.workerUrl);
        this.worker.onmessage = (ev: MessageEvent<{
          id: number;
          positions: ArrayBuffer;
          normals: ArrayBuffer;
          uvs: ArrayBuffer;
          colors: ArrayBuffer;
          indices: ArrayBuffer;
          boundingRadius: number;
        }>) => {
          const msg = ev.data;
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          entry.resolve({
            id: msg.id,
            ranInWorkerThread: true,
            mesh: {
              positions: new Float32Array(msg.positions),
              normals: new Float32Array(msg.normals),
              uvs: new Float32Array(msg.uvs),
              colors: new Float32Array(msg.colors),
              indices: new Uint16Array(msg.indices),
              boundingRadius: msg.boundingRadius,
            },
          });
        };
        this.worker.onerror = (err) => {
          for (const [, p] of this.pending) p.reject(err);
          this.pending.clear();
        };
        this.usesRealWorker = true;
        return;
      } catch {
        this.disposeWorkerHandles();
      }
    }
    this.usesRealWorker = false;
  }

  public decodeMeshAsync(mesh: MeshData, simplifyRatio = 1.0): Promise<WorkerDecodeResponse> {
    const id = this.nextId++;
    if (this.worker) {
      // Copy typed buffers before Transferable transfer so source references remain safe if needed.
      const posCopy = new Float32Array(mesh.positions);
      const normCopy = new Float32Array(mesh.normals);
      const uvCopy = new Float32Array(mesh.uvs);
      const colCopy = new Float32Array(mesh.colors);
      const idxCopy = new Uint16Array(mesh.indices);
      return new Promise<WorkerDecodeResponse>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.worker!.postMessage(
          {
            id,
            positions: posCopy.buffer,
            normals: normCopy.buffer,
            uvs: uvCopy.buffer,
            colors: colCopy.buffer,
            indices: idxCopy.buffer,
            simplifyRatio,
          },
          [posCopy.buffer, normCopy.buffer, uvCopy.buffer, colCopy.buffer, idxCopy.buffer],
        );
      });
    }

    return new Promise<WorkerDecodeResponse>((resolve) => {
      queueMicrotask(() => {
        const result = processSectorMeshDecodeSync({
          id,
          positions: mesh.positions,
          normals: mesh.normals,
          uvs: mesh.uvs,
          colors: mesh.colors,
          indices: mesh.indices,
          simplifyRatio,
        });
        resolve({ id, mesh: result, ranInWorkerThread: false });
      });
    });
  }

  private disposeWorkerHandles(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
  }

  public dispose(): void {
    this.pending.clear();
    this.disposeWorkerHandles();
  }
}

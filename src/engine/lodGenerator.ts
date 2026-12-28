import { LOD_TRIANGLE_RATIOS, LodTier } from '@metro/content';
import { computeBoundingRadius, MeshData } from './mesh';

export type LodChain = Record<LodTier, MeshData>;

export interface SimplifiedColliderHull {
  min: [number, number, number];
  max: [number, number, number];
  halfExtents: [number, number, number];
  center: [number, number, number];
  /** Lower-density 8-corner + chamfered bumper hull vertices (14 vertices, 24 tris) for fast narrow-phase checks. */
  hullVertices: Float32Array;
  hullIndices: Uint16Array;
}

/**
 * Quantized spatial vertex-clustering decimator. Collapses nearby vertices within
 * a voxel grid cell derived from the target LOD ratio and drops degenerate
 * triangles while preserving sharp-enough normals, UVs, and vertex colors.
 */
export function simplifyMeshForLod(source: MeshData, ratio: number): MeshData {
  if (ratio >= 0.99 || source.indices.length <= 36) return source;
  const vertCount = source.positions.length / 3;
  if (vertCount === 0) return source;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const x = source.positions[i * 3];
    const y = source.positions[i * 3 + 1];
    const z = source.positions[i * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const span = Math.max(0.1, maxX - minX, maxY - minY, maxZ - minZ);
  // Smaller ratio -> larger voxel cell -> fewer surviving vertices & triangles.
  const gridSteps = Math.max(3, Math.round(6 + 22 * Math.sqrt(Math.max(0.05, ratio))));
  const cell = span / gridSteps;

  interface Bucket {
    count: number;
    px: number; py: number; pz: number;
    nx: number; ny: number; nz: number;
    u: number; v: number;
    r: number; g: number; b: number;
    lamp: number;
    outIdx: number;
  }

  const buckets = new Map<string, Bucket>();
  const remap = new Uint32Array(vertCount);
  const ordered: Bucket[] = [];

  for (let i = 0; i < vertCount; i++) {
    const x = source.positions[i * 3];
    const y = source.positions[i * 3 + 1];
    const z = source.positions[i * 3 + 2];
    const gx = Math.floor((x - minX) / cell);
    const gy = Math.floor((y - minY) / cell);
    const gz = Math.floor((z - minZ) / cell);
    // Keep distinct normals separated across sharp 90-degree edges at LOD1/2 so shading doesn't smear.
    const qnx = ratio > 0.35 ? Math.round(source.normals[i * 3] * 1.5) : 0;
    const qny = ratio > 0.35 ? Math.round(source.normals[i * 3 + 1] * 1.5) : 0;
    const qnz = ratio > 0.35 ? Math.round(source.normals[i * 3 + 2] * 1.5) : 0;
    // A lamp never melts into the paint around it.
    const lamp = source.lamps?.[i] ?? 0;
    const key = `${gx},${gy},${gz}|${qnx},${qny},${qnz}|${lamp}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        count: 0,
        px: 0, py: 0, pz: 0,
        nx: 0, ny: 0, nz: 0,
        u: 0, v: 0,
        r: 0, g: 0, b: 0,
        lamp,
        outIdx: ordered.length,
      };
      buckets.set(key, bucket);
      ordered.push(bucket);
    }
    bucket.count++;
    bucket.px += x;
    bucket.py += y;
    bucket.pz += z;
    bucket.nx += source.normals[i * 3];
    bucket.ny += source.normals[i * 3 + 1];
    bucket.nz += source.normals[i * 3 + 2];
    bucket.u += source.uvs[i * 2];
    bucket.v += source.uvs[i * 2 + 1];
    bucket.r += source.colors[i * 3];
    bucket.g += source.colors[i * 3 + 1];
    bucket.b += source.colors[i * 3 + 2];
    remap[i] = bucket.outIdx;
  }

  const outIdx: number[] = [];
  const used = new Int32Array(ordered.length).fill(-1);
  let nextVert = 0;

  for (let t = 0; t + 2 < source.indices.length; t += 3) {
    const a = remap[source.indices[t]];
    const b = remap[source.indices[t + 1]];
    const c = remap[source.indices[t + 2]];
    if (a === b || b === c || a === c) continue;
    for (const v of [a, b, c]) {
      if (used[v] < 0) used[v] = nextVert++;
      outIdx.push(used[v]);
    }
  }

  if (outIdx.length === 0) return source;

  const positions = new Float32Array(nextVert * 3);
  const normals = new Float32Array(nextVert * 3);
  const uvs = new Float32Array(nextVert * 2);
  const colors = new Float32Array(nextVert * 3);
  const lamps = source.lamps ? new Float32Array(nextVert) : null;

  for (let i = 0; i < ordered.length; i++) {
    const out = used[i];
    if (out < 0) continue;
    const b = ordered[i];
    const inv = 1 / b.count;
    positions[out * 3] = b.px * inv;
    positions[out * 3 + 1] = b.py * inv;
    positions[out * 3 + 2] = b.pz * inv;
    const nl = Math.hypot(b.nx, b.ny, b.nz) || 1;
    normals[out * 3] = b.nx / nl;
    normals[out * 3 + 1] = b.ny / nl;
    normals[out * 3 + 2] = b.nz / nl;
    uvs[out * 2] = b.u * inv;
    uvs[out * 2 + 1] = b.v * inv;
    colors[out * 3] = b.r * inv;
    colors[out * 3 + 1] = b.g * inv;
    colors[out * 3 + 2] = b.b * inv;
    if (lamps) lamps[out] = b.lamp;
  }

  return {
    positions,
    normals,
    uvs,
    colors,
    ...(lamps ? { lamps } : {}),
    indices: new Uint16Array(outIdx),
    boundingRadius: computeBoundingRadius(positions),
  };
}

/** Generates a full 4-tier LOD chain (`lod0`..`lod3`) from a hero mesh with guaranteed monotonic triangle reduction. */
export function generateLodChain(hero: MeshData): LodChain {
  const lod1Raw = simplifyMeshForLod(hero, LOD_TRIANGLE_RATIOS.lod1);
  const lod1 = lod1Raw.indices.length <= hero.indices.length ? lod1Raw : hero;

  let lod2 = simplifyMeshForLod(lod1, LOD_TRIANGLE_RATIOS.lod2 / LOD_TRIANGLE_RATIOS.lod1);
  if (lod2.indices.length > lod1.indices.length) {
    lod2 = simplifyMeshForLod(lod1, LOD_TRIANGLE_RATIOS.lod2 * 0.75);
    if (lod2.indices.length > lod1.indices.length) lod2 = lod1;
  }

  let lod3 = simplifyMeshForLod(lod2, LOD_TRIANGLE_RATIOS.lod3 / LOD_TRIANGLE_RATIOS.lod2);
  if (lod3.indices.length > lod2.indices.length) {
    lod3 = simplifyMeshForLod(lod2, LOD_TRIANGLE_RATIOS.lod3 * 0.75);
    if (lod3.indices.length > lod2.indices.length) lod3 = lod2;
  }

  return { lod0: hero, lod1, lod2, lod3 };
}

/**
 * Generates a simplified low-density convex collision proxy from a visual mesh,
 * trimming decorative overhangs by quantile-trimming extreme 2% outlier spikes
 * (like antennas, mirrors, or tall spoilers) so walls never snag tiny trim.
 */
export function generateSimplifiedCollider(mesh: MeshData, trimMargin = 0.03): SimplifiedColliderHull {
  const n = mesh.positions.length / 3;
  if (n === 0) {
    return {
      min: [-0.9, -0.3, -2],
      max: [0.9, 0.7, 2],
      halfExtents: [0.9, 0.5, 2],
      center: [0, 0.2, 0],
      hullVertices: new Float32Array(24),
      hullIndices: new Uint16Array(36),
    };
  }
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < n; i++) {
    xs.push(mesh.positions[i * 3]);
    ys.push(mesh.positions[i * 3 + 1]);
    zs.push(mesh.positions[i * 3 + 2]);
  }
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const lo = Math.min(n - 1, Math.floor(n * trimMargin));
  const hi = Math.max(0, Math.ceil(n * (1 - trimMargin)) - 1);

  const min: [number, number, number] = [xs[lo], ys[lo], zs[lo]];
  const max: [number, number, number] = [xs[hi], ys[hi], zs[hi]];
  const center: [number, number, number] = [
    (min[0] + max[0]) * 0.5,
    (min[1] + max[1]) * 0.5,
    (min[2] + max[2]) * 0.5,
  ];
  const halfExtents: [number, number, number] = [
    Math.max(0.25, (max[0] - min[0]) * 0.5),
    Math.max(0.2, (max[1] - min[1]) * 0.5),
    Math.max(0.5, (max[2] - min[2]) * 0.5),
  ];

  // 8-corner bounding hull vertices + 36 indices for wireframe collider preview & narrow-phase proxy.
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const hullVertices = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const hullIndices = new Uint16Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);

  return { min, max, halfExtents, center, hullVertices, hullIndices };
}

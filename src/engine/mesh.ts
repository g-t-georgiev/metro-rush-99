import { Vec3 } from '@metro/sim/engine/math';

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint16Array;
  boundingRadius: number;
}

export type RGB = [number, number, number];

export function computeBoundingRadius(positions: Float32Array): number {
  let maxSq = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    const d = x * x + y * y + z * z;
    if (d > maxSq) maxSq = d;
  }
  return Math.sqrt(maxSq);
}

export interface MeshBuilder {
  pos: number[];
  norm: number[];
  uv: number[];
  col: number[];
  idx: number[];
  addQuad(
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    n: Vec3,
    c: RGB,
    uvScaleU?: number,
    uvScaleV?: number,
  ): void;
  addTri(p0: Vec3, p1: Vec3, p2: Vec3, n: Vec3, c: RGB): void;
  addSubBox(
    cx: number,
    cy: number,
    cz: number,
    w: number,
    h: number,
    d: number,
    topCol: RGB,
    sideCol: RGB,
    frontCol?: RGB,
    backCol?: RGB,
    bottomCol?: RGB,
  ): void;
  build(): MeshData;
}

export function createBuilder(): MeshBuilder {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  const pushVertex = (p: Vec3, n: Vec3, u: number, v: number, c: RGB): void => {
    pos.push(p.x, p.y, p.z);
    norm.push(n.x, n.y, n.z);
    uv.push(u, v);
    col.push(c[0], c[1], c[2]);
  };

  const builder: MeshBuilder = {
    pos,
    norm,
    uv,
    col,
    idx,
    addQuad(p0, p1, p2, p3, n, c, uvScaleU = 1, uvScaleV = 1) {
      const base = pos.length / 3;
      pushVertex(p0, n, 0, 0, c);
      pushVertex(p1, n, uvScaleU, 0, c);
      pushVertex(p2, n, uvScaleU, uvScaleV, c);
      pushVertex(p3, n, 0, uvScaleV, c);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    },
    addTri(p0, p1, p2, n, c) {
      const base = pos.length / 3;
      pushVertex(p0, n, 0, 0, c);
      pushVertex(p1, n, 1, 0, c);
      pushVertex(p2, n, 0.5, 1, c);
      idx.push(base, base + 1, base + 2);
    },
    addSubBox(
      cx,
      cy,
      cz,
      w,
      h,
      d,
      topCol,
      sideCol,
      frontCol = sideCol,
      backCol = sideCol,
      bottomCol = [0.15, 0.16, 0.19],
    ) {
      const hx = w * 0.5;
      const hy = h * 0.5;
      const hz = d * 0.5;

      // Front (-Z)
      builder.addQuad(
        { x: cx + hx, y: cy - hy, z: cz - hz },
        { x: cx - hx, y: cy - hy, z: cz - hz },
        { x: cx - hx, y: cy + hy, z: cz - hz },
        { x: cx + hx, y: cy + hy, z: cz - hz },
        { x: 0, y: 0, z: -1 },
        frontCol,
      );
      // Back (+Z)
      builder.addQuad(
        { x: cx - hx, y: cy - hy, z: cz + hz },
        { x: cx + hx, y: cy - hy, z: cz + hz },
        { x: cx + hx, y: cy + hy, z: cz + hz },
        { x: cx - hx, y: cy + hy, z: cz + hz },
        { x: 0, y: 0, z: 1 },
        backCol,
      );
      // Right (+X)
      builder.addQuad(
        { x: cx + hx, y: cy - hy, z: cz + hz },
        { x: cx + hx, y: cy - hy, z: cz - hz },
        { x: cx + hx, y: cy + hy, z: cz - hz },
        { x: cx + hx, y: cy + hy, z: cz + hz },
        { x: 1, y: 0, z: 0 },
        sideCol,
      );
      // Left (-X)
      builder.addQuad(
        { x: cx - hx, y: cy - hy, z: cz - hz },
        { x: cx - hx, y: cy - hy, z: cz + hz },
        { x: cx - hx, y: cy + hy, z: cz + hz },
        { x: cx - hx, y: cy + hy, z: cz - hz },
        { x: -1, y: 0, z: 0 },
        sideCol,
      );
      // Top (+Y)
      builder.addQuad(
        { x: cx - hx, y: cy + hy, z: cz + hz },
        { x: cx + hx, y: cy + hy, z: cz + hz },
        { x: cx + hx, y: cy + hy, z: cz - hz },
        { x: cx - hx, y: cy + hy, z: cz - hz },
        { x: 0, y: 1, z: 0 },
        topCol,
      );
      // Bottom (-Y)
      builder.addQuad(
        { x: cx - hx, y: cy - hy, z: cz - hz },
        { x: cx + hx, y: cy - hy, z: cz - hz },
        { x: cx + hx, y: cy - hy, z: cz + hz },
        { x: cx - hx, y: cy - hy, z: cz + hz },
        { x: 0, y: -1, z: 0 },
        bottomCol,
      );
    },
    build(): MeshData {
      const positions = new Float32Array(pos);
      return {
        positions,
        normals: new Float32Array(norm),
        uvs: new Float32Array(uv),
        colors: new Float32Array(col),
        indices: new Uint16Array(idx),
        boundingRadius: computeBoundingRadius(positions),
      };
    },
  };

  return builder;
}

export function createPlaneMesh(
  width: number,
  depth: number,
  uvScaleX = 1,
  uvScaleZ = 1,
  color: RGB = [1, 1, 1],
): MeshData {
  const b = createBuilder();
  const hw = width * 0.5;
  const hd = depth * 0.5;
  b.addQuad(
    { x: -hw, y: 0, z: hd },
    { x: hw, y: 0, z: hd },
    { x: hw, y: 0, z: -hd },
    { x: -hw, y: 0, z: -hd },
    { x: 0, y: 1, z: 0 },
    color,
    uvScaleX,
    uvScaleZ,
  );
  return b.build();
}

export interface DeckRailMaskSpan {
  t0: number;
  t1: number;
  left: boolean;
  right: boolean;
}

/**
 * A flat-topped polygonal apron for raised bends and multi-way interchanges
 * (`outline` in world XZ relative to origin `0,0`, top at `y = 0`, thickness down).
 * Returns separate `top` (asphalt) and `body` (concrete skirt + underside) meshes.
 */
export function createJunctionPadMesh(
  outline: ReadonlyArray<{ x: number; z: number }>,
  thickness: number,
): { top: MeshData; body: MeshData } {
  const top = createBuilder();
  const body = createBuilder();
  const white: RGB = [1, 1, 1];
  const n = outline.length;
  if (n < 3) return { top: top.build(), body: body.build() };

  // Ensure consistent CCW winding in XZ (signed area > 0 when viewing from +Y down in right-handed Y-up: x*z cross).
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    area2 += a.x * b.z - b.x * a.z;
  }
  const ring = area2 > 0 ? [...outline].reverse() : [...outline];

  let cx = 0;
  let cz = 0;
  for (const p of ring) {
    cx += p.x;
    cz += p.z;
  }
  cx /= n;
  cz /= n;

  const up: Vec3 = { x: 0, y: 1, z: 0 };
  const down: Vec3 = { x: 0, y: -1, z: 0 };

  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    top.addTri({ x: cx, y: 0, z: cz }, { x: a.x, y: 0, z: a.z }, { x: b.x, y: 0, z: b.z }, up, white);
    body.addTri({ x: cx, y: -thickness, z: cz }, { x: b.x, y: -thickness, z: b.z }, { x: a.x, y: -thickness, z: a.z }, down, white);
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const elen = Math.hypot(ex, ez) || 1;
    // Outward horizontal normal for a CW-in-XZ (top-facing +Y) edge.
    const nx = -ez / elen;
    const nz = ex / elen;
    body.addQuad(
      { x: a.x, y: -thickness, z: a.z },
      { x: b.x, y: -thickness, z: b.z },
      { x: b.x, y: 0, z: b.z },
      { x: a.x, y: 0, z: a.z },
      { x: nx, y: 0, z: nz },
      white,
      Math.max(0.5, elen / 6),
      Math.max(0.5, thickness / 2),
    );
  }
  return { top: top.build(), body: body.build() };
}

/**
 * A stretch of raised road along local +z, `length` long, rising `rise` from
 * its -z end to its +z end, centred on the origin: the road `top` (its own
 * texture), and the `body` under it with a crash barrier `railHeight` high
 * down each side (segmented via `railSpans` so merges and forks open cleanly).
 */
export function createDeckMeshes(
  length: number,
  halfWidth: number,
  rise: number,
  thickness: number,
  railHeight: number,
  railWidth = 0.4,
  railSpans?: readonly DeckRailMaskSpan[],
): { top: MeshData; body: MeshData } {
  const hz = length * 0.5;
  const yAt = (z: number): number => (rise * z) / (length || 1);
  const slopeN = Math.hypot(length, rise) || 1;
  const up: Vec3 = { x: 0, y: length / slopeN, z: -rise / slopeN };
  const down: Vec3 = { x: 0, y: -up.y, z: -up.z };
  const white: RGB = [1, 1, 1];

  const top = createBuilder();
  top.addQuad(
    { x: -halfWidth, y: yAt(hz), z: hz },
    { x: halfWidth, y: yAt(hz), z: hz },
    { x: halfWidth, y: yAt(-hz), z: -hz },
    { x: -halfWidth, y: yAt(-hz), z: -hz },
    up,
    white,
    1,
    Math.max(1, length / 20),
  );

  const body = createBuilder();
  const wallPlusXSeg = (x: number, z0: number, z1: number, lo: number, hi: number): void => {
    const segLen = Math.abs(z1 - z0);
    const vSeg = Math.max(0.5, segLen / 8);
    body.addQuad(
      { x, y: yAt(z1) + lo, z: z1 },
      { x, y: yAt(z0) + lo, z: z0 },
      { x, y: yAt(z0) + hi, z: z0 },
      { x, y: yAt(z1) + hi, z: z1 },
      { x: 1, y: 0, z: 0 },
      white,
      vSeg,
      1,
    );
  };
  const wallMinusXSeg = (x: number, z0: number, z1: number, lo: number, hi: number): void => {
    const segLen = Math.abs(z1 - z0);
    const vSeg = Math.max(0.5, segLen / 8);
    body.addQuad(
      { x, y: yAt(z0) + lo, z: z0 },
      { x, y: yAt(z1) + lo, z: z1 },
      { x, y: yAt(z1) + hi, z: z1 },
      { x, y: yAt(z0) + hi, z: z0 },
      { x: -1, y: 0, z: 0 },
      white,
      vSeg,
      1,
    );
  };
  const flatSeg = (x0: number, x1: number, z0: number, z1: number, dy: number, n: Vec3): void => {
    const segLen = Math.abs(z1 - z0);
    const vSeg = Math.max(0.5, segLen / 8);
    if (n.y > 0) {
      body.addQuad(
        { x: x0, y: yAt(z1) + dy, z: z1 },
        { x: x1, y: yAt(z1) + dy, z: z1 },
        { x: x1, y: yAt(z0) + dy, z: z0 },
        { x: x0, y: yAt(z0) + dy, z: z0 },
        n,
        white,
        1,
        vSeg,
      );
    } else {
      body.addQuad(
        { x: x0, y: yAt(z0) + dy, z: z0 },
        { x: x1, y: yAt(z0) + dy, z: z0 },
        { x: x1, y: yAt(z1) + dy, z: z1 },
        { x: x0, y: yAt(z1) + dy, z: z1 },
        n,
        white,
        1,
        vSeg,
      );
    }
  };
  const endCapZ = (x0: number, x1: number, z: number, nz: 1 | -1, lo: number, hi: number): void => {
    const y0 = yAt(z) + lo;
    const y1 = yAt(z) + hi;
    if (nz > 0) {
      body.addQuad({ x: x0, y: y0, z }, { x: x1, y: y0, z }, { x: x1, y: y1, z }, { x: x0, y: y1, z }, { x: 0, y: 0, z: 1 }, white, 1, 1);
    } else {
      body.addQuad({ x: x1, y: y0, z }, { x: x0, y: y0, z }, { x: x0, y: y1, z }, { x: x1, y: y1, z }, { x: 0, y: 0, z: -1 }, white, 1, 1);
    }
  };

  // Continuous underside & structural slab outer edges (-thickness .. 0).
  flatSeg(-halfWidth, halfWidth, -hz, hz, -thickness, down);
  wallPlusXSeg(halfWidth, -hz, hz, -thickness, 0);
  wallMinusXSeg(-halfWidth, -hz, hz, -thickness, 0);

  const spans =
    railSpans && railSpans.length > 0
      ? railSpans
      : [{ t0: 0, t1: 1, left: true, right: true }];

  const buildSideBarriers = (xOuter: number, xInner: number, isRight: boolean) => {
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      const active = isRight ? sp.right : sp.left;
      if (!active) continue;
      const z0 = -hz + length * sp.t0;
      const z1 = -hz + length * sp.t1;
      const prevActive = i > 0 && (isRight ? spans[i - 1].right : spans[i - 1].left);
      const nextActive = i + 1 < spans.length && (isRight ? spans[i + 1].right : spans[i + 1].left);
      if (isRight) {
        wallPlusXSeg(xOuter, z0, z1, 0, railHeight);
        wallMinusXSeg(xInner, z0, z1, 0, railHeight);
        flatSeg(xInner, xOuter, z0, z1, railHeight, up);
        if (!prevActive && i > 0) endCapZ(xInner, xOuter, z0, -1, 0, railHeight);
        if (!nextActive && i + 1 < spans.length) endCapZ(xInner, xOuter, z1, 1, 0, railHeight);
      } else {
        wallMinusXSeg(xOuter, z0, z1, 0, railHeight);
        wallPlusXSeg(xInner, z0, z1, 0, railHeight);
        flatSeg(xOuter, xInner, z0, z1, railHeight, up);
        if (!prevActive && i > 0) endCapZ(xOuter, xInner, z0, -1, 0, railHeight);
        if (!nextActive && i + 1 < spans.length) endCapZ(xOuter, xInner, z1, 1, 0, railHeight);
      }
    }
  };

  buildSideBarriers(halfWidth, halfWidth - railWidth, true);
  buildSideBarriers(-halfWidth, -halfWidth + railWidth, false);
  return { top: top.build(), body: body.build() };
}

/** A mesh placed at (x, y, z) and turned `yaw` about the vertical (as a render transform would). */
export interface PlacedMesh {
  mesh: MeshData;
  x: number;
  y: number;
  z: number;
  yaw?: number;
}

/**
 * One mesh from many placed pieces, so a city's worth of road pieces draws in
 * a handful of calls. Positions are relative to the origin given; the caller
 * places the result there. Splits never happen here: keep the pieces under
 * 65k vertices (a tile of road).
 */
export function mergePlacedMeshes(parts: readonly PlacedMesh[], originX = 0, originZ = 0): MeshData {
  let vertexCount = 0;
  let indexCount = 0;
  for (const p of parts) {
    vertexCount += p.mesh.positions.length / 3;
    indexCount += p.mesh.indices.length;
  }
  if (vertexCount > 65535) throw new Error(`mergePlacedMeshes: ${vertexCount} vertices is more than one mesh can index`);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = new Float32Array(vertexCount * 3);
  const indices = new Uint16Array(indexCount);
  let v = 0;
  let k = 0;
  for (const { mesh, x, y, z, yaw = 0 } of parts) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const n = mesh.positions.length / 3;
    for (let i = 0; i < n; i++) {
      const lx = mesh.positions[i * 3];
      const ly = mesh.positions[i * 3 + 1];
      const lz = mesh.positions[i * 3 + 2];
      positions[(v + i) * 3] = lx * c + lz * s + x - originX;
      positions[(v + i) * 3 + 1] = ly + y;
      positions[(v + i) * 3 + 2] = -lx * s + lz * c + z - originZ;
      const nx = mesh.normals[i * 3];
      const nz = mesh.normals[i * 3 + 2];
      normals[(v + i) * 3] = nx * c + nz * s;
      normals[(v + i) * 3 + 1] = mesh.normals[i * 3 + 1];
      normals[(v + i) * 3 + 2] = -nx * s + nz * c;
    }
    uvs.set(mesh.uvs, v * 2);
    colors.set(mesh.colors, v * 3);
    for (let i = 0; i < mesh.indices.length; i++) indices[k + i] = mesh.indices[i] + v;
    v += n;
    k += mesh.indices.length;
  }
  return { positions, normals, uvs, colors, indices, boundingRadius: computeBoundingRadius(positions) };
}

export function createBoxMesh(
  width: number,
  height: number,
  depth: number,
  color: RGB = [1, 1, 1],
  uvScale = 1,
): MeshData {
  const b = createBuilder();
  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;

  b.addQuad(
    { x: -hx, y: -hy, z: hz },
    { x: hx, y: -hy, z: hz },
    { x: hx, y: hy, z: hz },
    { x: -hx, y: hy, z: hz },
    { x: 0, y: 0, z: 1 },
    color,
    uvScale,
    uvScale,
  );
  b.addQuad(
    { x: hx, y: -hy, z: -hz },
    { x: -hx, y: -hy, z: -hz },
    { x: -hx, y: hy, z: -hz },
    { x: hx, y: hy, z: -hz },
    { x: 0, y: 0, z: -1 },
    color,
    uvScale,
    uvScale,
  );
  b.addQuad(
    { x: hx, y: -hy, z: hz },
    { x: hx, y: -hy, z: -hz },
    { x: hx, y: hy, z: -hz },
    { x: hx, y: hy, z: hz },
    { x: 1, y: 0, z: 0 },
    color,
    uvScale,
    uvScale,
  );
  b.addQuad(
    { x: -hx, y: -hy, z: -hz },
    { x: -hx, y: -hy, z: hz },
    { x: -hx, y: hy, z: hz },
    { x: -hx, y: hy, z: -hz },
    { x: -1, y: 0, z: 0 },
    color,
    uvScale,
    uvScale,
  );
  b.addQuad(
    { x: -hx, y: hy, z: hz },
    { x: hx, y: hy, z: hz },
    { x: hx, y: hy, z: -hz },
    { x: -hx, y: hy, z: -hz },
    { x: 0, y: 1, z: 0 },
    color,
    uvScale,
    uvScale,
  );
  b.addQuad(
    { x: -hx, y: -hy, z: -hz },
    { x: hx, y: -hy, z: -hz },
    { x: hx, y: -hy, z: hz },
    { x: -hx, y: -hy, z: hz },
    { x: 0, y: -1, z: 0 },
    color,
    uvScale,
    uvScale,
  );

  return b.build();
}

export function createRampMesh(
  width: number,
  height: number,
  length: number,
  color: RGB = [1, 1, 1],
): MeshData {
  const b = createBuilder();
  const hx = width * 0.5;
  const hz = length * 0.5;

  const slopeLen = Math.hypot(height, length);
  const ny = length / slopeLen;
  const nz = height / slopeLen;

  b.addQuad(
    { x: -hx, y: 0, z: hz },
    { x: hx, y: 0, z: hz },
    { x: hx, y: height, z: -hz },
    { x: -hx, y: height, z: -hz },
    { x: 0, y: ny, z: nz },
    color,
    Math.max(1, Math.round(width / 3)),
    Math.max(1, Math.round(length / 3)),
  );
  b.addQuad(
    { x: hx, y: 0, z: -hz },
    { x: -hx, y: 0, z: -hz },
    { x: -hx, y: height, z: -hz },
    { x: hx, y: height, z: -hz },
    { x: 0, y: 0, z: -1 },
    [color[0] * 0.72, color[1] * 0.72, color[2] * 0.72],
    1,
    1,
  );
  b.addTri(
    { x: -hx, y: 0, z: -hz },
    { x: -hx, y: 0, z: hz },
    { x: -hx, y: height, z: -hz },
    { x: -1, y: 0, z: 0 },
    [color[0] * 0.85, color[1] * 0.85, color[2] * 0.85],
  );
  b.addTri(
    { x: hx, y: 0, z: hz },
    { x: hx, y: 0, z: -hz },
    { x: hx, y: height, z: -hz },
    { x: 1, y: 0, z: 0 },
    [color[0] * 0.85, color[1] * 0.85, color[2] * 0.85],
  );

  return b.build();
}

export function createCylinderMesh(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  segments = 12,
  color: RGB = [1, 1, 1],
  capColor?: RGB,
): MeshData {
  const b = createBuilder();
  const hy = height * 0.5;
  const topCol = capColor ?? [color[0] * 0.9, color[1] * 0.9, color[2] * 0.9];

  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const p0: Vec3 = { x: c0 * radiusBottom, y: -hy, z: s0 * radiusBottom };
    const p1: Vec3 = { x: c1 * radiusBottom, y: -hy, z: s1 * radiusBottom };
    const p2: Vec3 = { x: c1 * radiusTop, y: hy, z: s1 * radiusTop };
    const p3: Vec3 = { x: c0 * radiusTop, y: hy, z: s0 * radiusTop };

    const nx = Math.cos((a0 + a1) * 0.5);
    const nz = Math.sin((a0 + a1) * 0.5);
    b.addQuad(p1, p0, p3, p2, { x: nx, y: 0, z: nz }, color, 1 / segments, 1);

    b.addTri({ x: 0, y: hy, z: 0 }, p2, p3, { x: 0, y: 1, z: 0 }, topCol);
    b.addTri({ x: 0, y: -hy, z: 0 }, p0, p1, { x: 0, y: -1, z: 0 }, topCol);
  }

  return b.build();
}

/** One mesh placed inside a merged mesh: moved by `offset`, optionally turned 180° about Y. */
export interface MeshPart {
  mesh: MeshData;
  offset: Vec3;
  /** Turn the part half a circle about Y first (left-side wheels face outward). */
  flipY?: boolean;
}

/** Bakes several meshes into one draw (vertex colours, UVs and normals kept). */
export function mergeMeshes(parts: readonly MeshPart[]): MeshData {
  let vertexCount = 0;
  let indexCount = 0;
  for (const p of parts) {
    vertexCount += p.mesh.positions.length / 3;
    indexCount += p.mesh.indices.length;
  }
  if (vertexCount > 65535) throw new Error(`mergeMeshes: ${vertexCount} vertices exceed 16-bit indices`);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = new Float32Array(vertexCount * 3);
  const indices = new Uint16Array(indexCount);
  let v = 0;
  let ix = 0;
  for (const { mesh, offset, flipY } of parts) {
    const n = mesh.positions.length / 3;
    const sign = flipY ? -1 : 1;
    for (let i = 0; i < n; i++) {
      positions[(v + i) * 3] = sign * mesh.positions[i * 3] + offset.x;
      positions[(v + i) * 3 + 1] = mesh.positions[i * 3 + 1] + offset.y;
      positions[(v + i) * 3 + 2] = sign * mesh.positions[i * 3 + 2] + offset.z;
      normals[(v + i) * 3] = sign * mesh.normals[i * 3];
      normals[(v + i) * 3 + 1] = mesh.normals[i * 3 + 1];
      normals[(v + i) * 3 + 2] = sign * mesh.normals[i * 3 + 2];
    }
    uvs.set(mesh.uvs, v * 2);
    colors.set(mesh.colors, v * 3);
    for (let i = 0; i < mesh.indices.length; i++) indices[ix + i] = mesh.indices[i] + v;
    v += n;
    ix += mesh.indices.length;
  }
  return { positions, normals, uvs, colors, indices, boundingRadius: computeBoundingRadius(positions) };
}

/**
 * Elevated 'L' Transit Railcar (1999 Chicago/Midtown Loop metallic coach)
 */
export function createElevatedTrainCarMesh(): MeshData {
  const b = createBuilder();
  const steel: RGB = [0.74, 0.78, 0.84];
  const darkTrim: RGB = [0.22, 0.26, 0.34];
  const blueStripe: RGB = [0.16, 0.45, 0.86];
  const glass: RGB = [0.14, 0.21, 0.31];
  const lamp: RGB = [1.0, 0.92, 0.55];

  b.addSubBox(0, 0.25, 0, 2.45, 0.42, 13.6, darkTrim, darkTrim); // bogies & underframe
  b.addSubBox(0, 1.35, 0, 2.68, 1.85, 14.0, steel, steel); // brushed aluminum body
  b.addSubBox(0, 1.05, 0, 2.71, 0.28, 13.9, blueStripe, blueStripe); // transit stripe
  b.addSubBox(0, 1.65, 0, 2.71, 0.52, 12.6, glass, glass); // passenger window band
  b.addSubBox(0, 2.38, 0, 2.46, 0.24, 13.7, darkTrim, darkTrim); // HVAC roof pod
  b.addSubBox(0, 1.5, -7.02, 1.6, 0.7, 0.08, glass, glass, glass);
  b.addSubBox(-0.75, 0.82, -7.02, 0.32, 0.2, 0.08, lamp, lamp, lamp);
  b.addSubBox(0.75, 0.82, -7.02, 0.32, 0.2, 0.08, lamp, lamp, lamp);
  return b.build();
}

/**
 * Low-poly 1999 Pedestrian silhouette (ESRB E-rated agile jumper)
 */
export interface PedestrianMeshLook {
  pants?: RGB;
  skin?: RGB;
  build?: 'slim' | 'average' | 'broad';
}

/** Torso width and depth, and limb thickness, per build. */
const PEDESTRIAN_BUILD = {
  slim: { torso: 0.4, depth: 0.22, limb: 0.15 },
  average: { torso: 0.48, depth: 0.26, limb: 0.18 },
  broad: { torso: 0.6, depth: 0.34, limb: 0.21 },
} as const;

export function createPedestrianMesh(shirtColor: RGB = [0.22, 0.56, 0.88], look: PedestrianMeshLook = {}): MeshData {
  const b = createBuilder();
  const skin: RGB = look.skin ?? [0.88, 0.72, 0.58];
  const pants: RGB = look.pants ?? [0.2, 0.24, 0.34];
  const hair: RGB = [0.24, 0.17, 0.12];
  const body = PEDESTRIAN_BUILD[look.build ?? 'average'];
  const hip = body.torso / 4;
  const shoulder = body.torso / 2 + body.limb * 0.45;

  // Legs
  b.addSubBox(-hip, 0.4, 0, body.limb, 0.8, body.depth * 0.85, pants, pants);
  b.addSubBox(hip, 0.4, 0, body.limb, 0.8, body.depth * 0.85, pants, pants);
  // Torso
  b.addSubBox(0, 1.08, 0, body.torso, 0.58, body.depth, shirtColor, shirtColor);
  // Arms (bare hands at the ends)
  b.addSubBox(-shoulder, 1.1, 0, body.limb * 0.8, 0.44, body.limb * 0.9, shirtColor, shirtColor);
  b.addSubBox(shoulder, 1.1, 0, body.limb * 0.8, 0.44, body.limb * 0.9, shirtColor, shirtColor);
  b.addSubBox(-shoulder, 0.83, 0, body.limb * 0.7, 0.1, body.limb * 0.8, skin, skin);
  b.addSubBox(shoulder, 0.83, 0, body.limb * 0.7, 0.1, body.limb * 0.8, skin, skin);
  // Head
  b.addSubBox(0, 1.54, 0, 0.28, 0.3, 0.28, hair, skin, skin, hair);
  return b.build();
}

/**
 * Floating 3D directional checkpoint arrow mounted above player roof
 */
export function createArrowMesh(color: RGB = [1.0, 0.8, 0.14]): MeshData {
  const b = createBuilder();
  const dark: RGB = [color[0] * 0.72, color[1] * 0.72, color[2] * 0.72];
  // Shaft (+Z tail -> -Z tip)
  b.addSubBox(0, 0, 0.32, 0.34, 0.16, 0.78, color, dark);
  // Arrowhead (-Z tip)
  const tip: Vec3 = { x: 0, y: 0.08, z: -0.78 };
  const tipBot: Vec3 = { x: 0, y: -0.08, z: -0.78 };
  const lTop: Vec3 = { x: -0.56, y: 0.08, z: -0.02 };
  const rTop: Vec3 = { x: 0.56, y: 0.08, z: -0.02 };
  const lBot: Vec3 = { x: -0.56, y: -0.08, z: -0.02 };
  const rBot: Vec3 = { x: 0.56, y: -0.08, z: -0.02 };

  b.addTri(lTop, rTop, tip, { x: 0, y: 1, z: 0 }, color);
  b.addTri(rBot, lBot, tipBot, { x: 0, y: -1, z: 0 }, dark);
  b.addQuad(lBot, lTop, tip, tipBot, { x: -0.75, y: 0, z: -0.66 }, dark);
  b.addQuad(tipBot, tip, rTop, rBot, { x: 0.75, y: 0, z: -0.66 }, dark);
  b.addQuad(lBot, rBot, rTop, lTop, { x: 0, y: 0, z: 1 }, dark);
  return b.build();
}

/**
 * Simple dark ground shadow blob quad
 */
export function createShadowBlobMesh(): MeshData {
  return createPlaneMesh(1, 1, 1, 1, [0.06, 0.07, 0.09]);
}

/**
 * A flat area of any shape at y = 0, facing up: `points` as `[x, z]` around
 * its outline (relative to where it will be placed) and `triangles` as index
 * triples into them. The texture repeats every `tileM` metres, laid in world
 * metres from `uvOrigin`, so neighbouring areas line up.
 */
export function createFlatMesh(
  points: ReadonlyArray<readonly [number, number]>,
  triangles: readonly number[],
  tileM: number,
  uvOrigin: readonly [number, number] = [0, 0],
  color: RGB = [1, 1, 1],
): MeshData {
  const n = points.length;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const [x, z] = points[i];
    positions.set([x, 0, z], i * 3);
    normals.set([0, 1, 0], i * 3);
    uvs.set([(x + uvOrigin[0]) / tileM, (z + uvOrigin[1]) / tileM], i * 2);
    colors.set(color, i * 3);
  }
  const indices = new Uint16Array(triangles.length);
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const [a, b, c] = [triangles[t], triangles[t + 1], triangles[t + 2]];
    // Wound to face +y.
    const up = (points[b][1] - points[a][1]) * (points[c][0] - points[a][0]) - (points[b][0] - points[a][0]) * (points[c][1] - points[a][1]);
    indices.set(up >= 0 ? [a, b, c] : [a, c, b], t);
  }
  return { positions, normals, uvs, colors, indices, boundingRadius: computeBoundingRadius(positions) };
}

// Car bodies, wheels and the cockpit live in their own module (roadmap 4.4).
export {
  createArcadeCarBodyMesh,
  createCockpitDashMesh,
  createVehicleBodyMesh,
  createWheelMesh,
} from './vehicleMesh';
export type { RimFinish, RimSpokeCount, WheelLayout } from './vehicleMesh';
export { wheelLayoutOf } from './vehicleMesh';

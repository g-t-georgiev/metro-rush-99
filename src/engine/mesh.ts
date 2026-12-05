import type { BodyStyle } from '@metro/content';
import { Vec3 } from './math';

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint16Array;
  boundingRadius: number;
}

export type RGB = [number, number, number];

function computeBoundingRadius(positions: Float32Array): number {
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

interface MeshBuilder {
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

function createBuilder(): MeshBuilder {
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

/**
 * A stretch of raised road along local +z, `length` long, rising `rise` from
 * its -z end to its +z end, centred on the origin: the road `top` (its own
 * texture), and the `body` under it with a crash barrier `railHeight` high
 * down each side.
 */
export function createDeckMeshes(
  length: number,
  halfWidth: number,
  rise: number,
  thickness: number,
  railHeight: number,
  railWidth = 0.4,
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
  const v = Math.max(1, length / 8);
  // A wall facing +x at `x` from `lo` to `hi` above the road line, and one facing -x.
  const wallPlusX = (x: number, lo: number, hi: number): void =>
    body.addQuad(
      { x, y: yAt(hz) + lo, z: hz },
      { x, y: yAt(-hz) + lo, z: -hz },
      { x, y: yAt(-hz) + hi, z: -hz },
      { x, y: yAt(hz) + hi, z: hz },
      { x: 1, y: 0, z: 0 },
      white,
      v,
      1,
    );
  const wallMinusX = (x: number, lo: number, hi: number): void =>
    body.addQuad(
      { x, y: yAt(-hz) + lo, z: -hz },
      { x, y: yAt(hz) + lo, z: hz },
      { x, y: yAt(hz) + hi, z: hz },
      { x, y: yAt(-hz) + hi, z: -hz },
      { x: -1, y: 0, z: 0 },
      white,
      v,
      1,
    );
  const flat = (x0: number, x1: number, dy: number, n: Vec3): void => {
    if (n.y > 0) {
      body.addQuad(
        { x: x0, y: yAt(hz) + dy, z: hz },
        { x: x1, y: yAt(hz) + dy, z: hz },
        { x: x1, y: yAt(-hz) + dy, z: -hz },
        { x: x0, y: yAt(-hz) + dy, z: -hz },
        n,
        white,
        1,
        v,
      );
    } else {
      body.addQuad(
        { x: x0, y: yAt(-hz) + dy, z: -hz },
        { x: x1, y: yAt(-hz) + dy, z: -hz },
        { x: x1, y: yAt(hz) + dy, z: hz },
        { x: x0, y: yAt(hz) + dy, z: hz },
        n,
        white,
        1,
        v,
      );
    }
  };
  // Outer faces, slab and barrier in one.
  wallPlusX(halfWidth, -thickness, railHeight);
  wallMinusX(-halfWidth, -thickness, railHeight);
  // Underside.
  flat(-halfWidth, halfWidth, -thickness, down);
  // Barriers: the faces toward the road, and their tops.
  wallMinusX(halfWidth - railWidth, 0, railHeight);
  wallPlusX(-halfWidth + railWidth, 0, railHeight);
  flat(halfWidth - railWidth, halfWidth, railHeight, up);
  flat(-halfWidth, -halfWidth + railWidth, railHeight, up);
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

export function createWheelMesh(radius: number, width: number): MeshData {
  const b = createBuilder();
  const hw = width * 0.5;
  const segs = 14;
  const tireColor: RGB = [0.16, 0.17, 0.2];
  const rimColor: RGB = [0.82, 0.85, 0.9];
  const hubColor: RGB = [0.95, 0.65, 0.15];

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const y0 = Math.cos(a0) * radius;
    const z0 = Math.sin(a0) * radius;
    const y1 = Math.cos(a1) * radius;
    const z1 = Math.sin(a1) * radius;

    const ny = Math.cos((a0 + a1) * 0.5);
    const nz = Math.sin((a0 + a1) * 0.5);

    b.addQuad(
      { x: -hw, y: y0, z: z0 },
      { x: hw, y: y0, z: z0 },
      { x: hw, y: y1, z: z1 },
      { x: -hw, y: y1, z: z1 },
      { x: 0, y: ny, z: nz },
      tireColor,
      1,
      1,
    );

    const rimR = radius * 0.62;
    const ry0 = Math.cos(a0) * rimR;
    const rz0 = Math.sin(a0) * rimR;
    const ry1 = Math.cos(a1) * rimR;
    const rz1 = Math.sin(a1) * rimR;

    b.addQuad(
      { x: hw, y: ry0, z: rz0 },
      { x: hw, y: y0, z: z0 },
      { x: hw, y: y1, z: z1 },
      { x: hw, y: ry1, z: rz1 },
      { x: 1, y: 0, z: 0 },
      tireColor,
    );
    const spokeCol = i % 2 === 0 ? rimColor : hubColor;
    b.addTri(
      { x: hw + 0.01, y: 0, z: 0 },
      { x: hw + 0.01, y: ry1, z: rz1 },
      { x: hw + 0.01, y: ry0, z: rz0 },
      { x: 1, y: 0, z: 0 },
      spokeCol,
    );

    b.addQuad(
      { x: -hw, y: y0, z: z0 },
      { x: -hw, y: ry0, z: rz0 },
      { x: -hw, y: ry1, z: rz1 },
      { x: -hw, y: y1, z: z1 },
      { x: -1, y: 0, z: 0 },
      tireColor,
    );
    b.addTri(
      { x: -hw - 0.01, y: 0, z: 0 },
      { x: -hw - 0.01, y: ry0, z: rz0 },
      { x: -hw - 0.01, y: ry1, z: rz1 },
      { x: -1, y: 0, z: 0 },
      spokeCol,
    );
  }

  return b.build();
}

function addTaperedCabin(
  b: MeshBuilder,
  cabY0: number,
  cabY1: number,
  botW: number,
  topW: number,
  botFrontZ: number,
  topFrontZ: number,
  botRearZ: number,
  topRearZ: number,
  roofCol: RGB,
  glassCol: RGB,
): void {
  b.addQuad(
    { x: -topW, y: cabY1, z: topRearZ },
    { x: topW, y: cabY1, z: topRearZ },
    { x: topW, y: cabY1, z: topFrontZ },
    { x: -topW, y: cabY1, z: topFrontZ },
    { x: 0, y: 1, z: 0 },
    roofCol,
  );
  b.addQuad(
    { x: botW, y: cabY0, z: botFrontZ },
    { x: -botW, y: cabY0, z: botFrontZ },
    { x: -topW, y: cabY1, z: topFrontZ },
    { x: topW, y: cabY1, z: topFrontZ },
    { x: 0, y: 0.68, z: -0.73 },
    glassCol,
  );
  b.addQuad(
    { x: -botW, y: cabY0, z: botRearZ },
    { x: botW, y: cabY0, z: botRearZ },
    { x: topW, y: cabY1, z: topRearZ },
    { x: -topW, y: cabY1, z: topRearZ },
    { x: 0, y: 0.68, z: 0.73 },
    glassCol,
  );
  b.addQuad(
    { x: botW, y: cabY0, z: botRearZ },
    { x: botW, y: cabY0, z: botFrontZ },
    { x: topW, y: cabY1, z: topFrontZ },
    { x: topW, y: cabY1, z: topRearZ },
    { x: 0.92, y: 0.38, z: 0 },
    glassCol,
  );
  b.addQuad(
    { x: -botW, y: cabY0, z: botFrontZ },
    { x: -botW, y: cabY0, z: botRearZ },
    { x: -topW, y: cabY1, z: topRearZ },
    { x: -topW, y: cabY1, z: topFrontZ },
    { x: -0.92, y: 0.38, z: 0 },
    glassCol,
  );
}

/**
 * Sculpted 1999 arcade sports coupe chassis ("Kestrel GT").
 */
export function createArcadeCarBodyMesh(primaryColor: RGB = [0.92, 0.24, 0.14]): MeshData {
  const b = createBuilder();
  const bodyDark: RGB = [primaryColor[0] * 0.72, primaryColor[1] * 0.72, primaryColor[2] * 0.72];
  const stripe: RGB = [0.96, 0.96, 0.98];
  const glass: RGB = [0.16, 0.24, 0.34];
  const bumper: RGB = [0.15, 0.16, 0.19];
  const headlight: RGB = [1.0, 0.96, 0.74];
  const taillight: RGB = [0.95, 0.14, 0.12];

  b.addSubBox(0, 0.24, 0, 1.94, 0.46, 4.3, primaryColor, bodyDark, bodyDark, bodyDark);

  b.addQuad(
    { x: -0.22, y: 0.478, z: -0.8 },
    { x: -0.06, y: 0.478, z: -0.8 },
    { x: -0.06, y: 0.478, z: -2.12 },
    { x: -0.22, y: 0.478, z: -2.12 },
    { x: 0, y: 1, z: 0 },
    stripe,
  );
  b.addQuad(
    { x: 0.06, y: 0.478, z: -0.8 },
    { x: 0.22, y: 0.478, z: -0.8 },
    { x: 0.22, y: 0.478, z: -2.12 },
    { x: 0.06, y: 0.478, z: -2.12 },
    { x: 0, y: 1, z: 0 },
    stripe,
  );

  b.addSubBox(0, 0.08, -2.16, 1.98, 0.2, 0.16, bumper, bumper);
  b.addSubBox(0, 0.09, 2.16, 1.98, 0.22, 0.16, bumper, bumper);

  b.addSubBox(-0.66, 0.28, -2.16, 0.36, 0.14, 0.05, headlight, headlight, headlight, headlight);
  b.addSubBox(0.66, 0.28, -2.16, 0.36, 0.14, 0.05, headlight, headlight, headlight, headlight);

  b.addSubBox(-0.64, 0.31, 2.16, 0.44, 0.14, 0.05, taillight, taillight, taillight, taillight);
  b.addSubBox(0.64, 0.31, 2.16, 0.44, 0.14, 0.05, taillight, taillight, taillight, taillight);

  addTaperedCabin(b, 0.47, 0.96, 0.84, 0.66, -0.82, -0.32, 1.25, 0.72, primaryColor, glass);

  b.addSubBox(-0.62, 0.58, 1.88, 0.08, 0.22, 0.22, bodyDark, bodyDark);
  b.addSubBox(0.62, 0.58, 1.88, 0.08, 0.22, 0.22, bodyDark, bodyDark);
  b.addSubBox(0, 0.71, 1.92, 1.84, 0.07, 0.34, primaryColor, bodyDark);

  return b.build();
}

/** Procedural car body for a catalog `visual.bodyStyle`. */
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

export function createVehicleBodyMesh(bodyStyle: BodyStyle, primaryColor: RGB): MeshData {
  if (bodyStyle === 'coupe') {
    return createArcadeCarBodyMesh(primaryColor);
  }

  const b = createBuilder();
  const bodyDark: RGB = [primaryColor[0] * 0.72, primaryColor[1] * 0.72, primaryColor[2] * 0.72];
  const glass: RGB = [0.16, 0.25, 0.36];
  const bumper: RGB = [0.16, 0.17, 0.2];
  const headlight: RGB = [1.0, 0.96, 0.74];
  const taillight: RGB = [0.95, 0.14, 0.12];
  const chrome: RGB = [0.85, 0.88, 0.92];

  if (bodyStyle === 'hatch') {
    // Compact curved-roof 90s hatch
    b.addSubBox(0, 0.24, 0, 1.72, 0.44, 3.5, primaryColor, bodyDark);
    b.addSubBox(0, 0.08, -1.78, 1.76, 0.18, 0.14, bumper, bumper);
    b.addSubBox(0, 0.09, 1.78, 1.76, 0.2, 0.14, bumper, bumper);
    b.addSubBox(-0.56, 0.28, -1.76, 0.3, 0.18, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.56, 0.28, -1.76, 0.3, 0.18, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.58, 0.3, 1.76, 0.28, 0.16, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.58, 0.3, 1.76, 0.28, 0.16, 0.05, taillight, taillight, taillight, taillight);
    addTaperedCabin(b, 0.46, 1.06, 0.78, 0.6, -0.78, -0.25, 1.48, 1.05, primaryColor, glass);
    return b.build();
  }

  if (bodyStyle === 'roadster') {
    // Wide low-slung wedge roadster with open cockpit & dual roll hoops
    b.addSubBox(0, 0.18, 0, 1.96, 0.34, 4.1, primaryColor, bodyDark);
    b.addSubBox(0, 0.22, -2.05, 1.98, 0.16, 0.16, bumper, bumper);
    b.addSubBox(0, 0.24, 2.05, 1.98, 0.18, 0.14, bumper, bumper);
    b.addSubBox(-0.7, 0.22, -2.06, 0.34, 0.11, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.7, 0.22, -2.06, 0.34, 0.11, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.68, 0.26, 2.06, 0.4, 0.12, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.68, 0.26, 2.06, 0.4, 0.12, 0.05, taillight, taillight, taillight, taillight);
    // Low slanted windshield & cockpit bucket
    addTaperedCabin(b, 0.35, 0.72, 0.82, 0.7, -0.78, -0.35, -0.2, -0.32, [0.18, 0.2, 0.24], glass);
    // Dual chrome roll hoops + rear deck aero wing
    b.addSubBox(-0.42, 0.56, 0.52, 0.22, 0.36, 0.12, chrome, chrome);
    b.addSubBox(0.42, 0.56, 0.52, 0.22, 0.36, 0.12, chrome, chrome);
    b.addSubBox(0, 0.49, 1.84, 1.88, 0.06, 0.3, primaryColor, bodyDark);
    return b.build();
  }

  if (bodyStyle === 'bus') {
    // 9.1m City Transit Coach
    const roofCol: RGB = [0.92, 0.94, 0.96];
    const windowStrip: RGB = [0.15, 0.24, 0.33];
    const stripeCol: RGB = [0.96, 0.74, 0.14];
    b.addSubBox(0, 0.55, 0, 2.58, 1.05, 9.1, bodyDark, primaryColor);
    b.addSubBox(0, 1.52, 0, 2.52, 0.92, 8.95, roofCol, windowStrip, windowStrip, windowStrip);
    b.addSubBox(0, 2.06, 0, 2.48, 0.2, 8.85, roofCol, roofCol);
    // Amber transit stripe & destination marquee
    b.addSubBox(0, 1.04, 0, 2.61, 0.16, 8.9, stripeCol, stripeCol);
    b.addSubBox(0, 1.98, -4.52, 1.45, 0.22, 0.08, stripeCol, stripeCol, stripeCol);
    b.addSubBox(0, 0.16, -4.56, 2.62, 0.28, 0.18, bumper, bumper);
    b.addSubBox(0, 0.18, 4.56, 2.62, 0.28, 0.18, bumper, bumper);
    b.addSubBox(-0.92, 0.42, -4.56, 0.42, 0.2, 0.06, headlight, headlight, headlight);
    b.addSubBox(0.92, 0.42, -4.56, 0.42, 0.2, 0.06, headlight, headlight, headlight);
    b.addSubBox(-0.96, 0.52, 4.56, 0.38, 0.26, 0.06, taillight, taillight, taillight);
    b.addSubBox(0.96, 0.52, 4.56, 0.38, 0.26, 0.06, taillight, taillight, taillight);
    return b.build();
  }

  if (bodyStyle === 'cruiser') {
    // Black & White Police Pursuit Cruiser with Lightbar & Pushbar
    const black: RGB = [0.13, 0.15, 0.2];
    const whiteDoor: RGB = [0.95, 0.96, 0.98];
    b.addSubBox(0, 0.25, -1.45, 1.96, 0.46, 1.55, black, black);
    b.addSubBox(0, 0.25, 0.05, 1.96, 0.46, 1.45, whiteDoor, whiteDoor);
    b.addSubBox(0, 0.25, 1.52, 1.96, 0.46, 1.45, black, black);
    // Front pushbar
    b.addSubBox(0, 0.22, -2.32, 1.32, 0.4, 0.16, bumper, bumper);
    b.addSubBox(-0.66, 0.3, -2.23, 0.34, 0.15, 0.05, headlight, headlight, headlight);
    b.addSubBox(0.66, 0.3, -2.23, 0.34, 0.15, 0.05, headlight, headlight, headlight);
    b.addSubBox(-0.66, 0.32, 2.25, 0.42, 0.15, 0.05, taillight, taillight, taillight);
    b.addSubBox(0.66, 0.32, 2.25, 0.42, 0.15, 0.05, taillight, taillight, taillight);
    addTaperedCabin(b, 0.48, 0.99, 0.85, 0.68, -0.84, -0.3, 1.25, 0.72, whiteDoor, glass);
    // Red/Blue Emergency Roof Lightbar
    b.addSubBox(-0.34, 1.07, 0.18, 0.56, 0.14, 0.28, [0.98, 0.16, 0.14], [0.98, 0.16, 0.14]);
    b.addSubBox(0.34, 1.07, 0.18, 0.56, 0.14, 0.28, [0.16, 0.48, 1.0], [0.16, 0.48, 1.0]);
    b.addSubBox(0, 1.06, 0.18, 0.16, 0.12, 0.26, whiteDoor, whiteDoor);
    return b.build();
  }

  if (bodyStyle === 'semi') {
    // Heavy Semi-Truck Tractor with tall sleeper cab, chrome stacks & fifth wheel
    b.addSubBox(0, 0.28, 0.2, 2.52, 0.46, 6.7, bumper, bumper); // heavy chassis rails
    // Engine hood + chrome grille
    b.addSubBox(0, 0.82, -2.18, 2.16, 0.92, 2.1, primaryColor, bodyDark);
    b.addSubBox(0, 0.82, -3.26, 1.72, 0.82, 0.12, chrome, chrome, chrome);
    b.addSubBox(0, 0.24, -3.3, 2.58, 0.34, 0.22, chrome, chrome, chrome);
    // Tall sleeper cab
    b.addSubBox(0, 1.48, -0.2, 2.48, 1.88, 2.1, primaryColor, bodyDark);
    b.addSubBox(0, 1.62, -1.26, 2.15, 0.56, 0.08, glass, glass, glass);
    // Twin vertical chrome exhaust stacks
    b.addSubBox(-1.14, 1.85, 0.82, 0.18, 2.4, 0.18, chrome, chrome);
    b.addSubBox(1.14, 1.85, 0.82, 0.18, 2.4, 0.18, chrome, chrome);
    // Fifth-wheel rear deck
    b.addSubBox(0, 0.58, 2.25, 1.45, 0.18, 1.65, bumper, bumper);
    // Headlights & taillights
    b.addSubBox(-0.84, 0.52, -3.28, 0.36, 0.2, 0.06, headlight, headlight, headlight);
    b.addSubBox(0.84, 0.52, -3.28, 0.36, 0.2, 0.06, headlight, headlight, headlight);
    b.addSubBox(-0.88, 0.38, 3.45, 0.4, 0.18, 0.06, taillight, taillight, taillight);
    b.addSubBox(0.88, 0.38, 3.45, 0.4, 0.18, 0.06, taillight, taillight, taillight);
    return b.build();
  }

  if (bodyStyle === 'luxury') {
    // Long, low luxury coupe: formal dark roof, chrome bumpers and a hood ornament
    const vinyl: RGB = [0.1, 0.1, 0.12];
    b.addSubBox(0, 0.26, 0, 1.98, 0.5, 5.0, primaryColor, bodyDark);
    b.addSubBox(0, 0.52, -1.55, 1.9, 0.06, 1.7, primaryColor, bodyDark); // long hood
    b.addSubBox(0, 0.1, -2.53, 2.02, 0.2, 0.12, chrome, chrome);
    b.addSubBox(0, 0.1, 2.53, 2.02, 0.2, 0.12, chrome, chrome);
    b.addSubBox(0, 0.33, -2.52, 1.2, 0.2, 0.06, chrome, chrome, chrome); // grille
    b.addSubBox(0, 0.6, -2.3, 0.06, 0.1, 0.12, chrome, chrome); // ornament
    b.addSubBox(-0.76, 0.33, -2.53, 0.3, 0.14, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.76, 0.33, -2.53, 0.3, 0.14, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.7, 0.34, 2.53, 0.5, 0.12, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.7, 0.34, 2.53, 0.5, 0.12, 0.05, taillight, taillight, taillight, taillight);
    addTaperedCabin(b, 0.51, 1.0, 0.88, 0.74, -0.55, -0.15, 1.35, 1.05, vinyl, glass);
    b.addSubBox(0, 0.53, 1.95, 1.9, 0.04, 1.0, primaryColor, bodyDark); // trunk deck
    return b.build();
  }

  if (bodyStyle === 'pickup') {
    // Heavy-duty pickup: tall square cab, long hood, open bed with side walls
    const bedFloor: RGB = [0.12, 0.12, 0.14];
    b.addSubBox(0, 0.32, 0, 2.06, 0.3, 5.4, bumper, bumper); // frame
    b.addSubBox(0, 0.74, -1.75, 2.06, 0.62, 1.9, primaryColor, bodyDark); // hood block
    b.addSubBox(0, 0.72, -2.71, 1.7, 0.5, 0.06, chrome, chrome, chrome); // grille
    b.addSubBox(0, 0.3, -2.76, 2.12, 0.28, 0.2, chrome, chrome);
    b.addSubBox(0, 1.02, -0.2, 2.06, 1.18, 1.3, primaryColor, bodyDark); // cab
    b.addSubBox(0, 1.3, -0.86, 1.86, 0.5, 0.04, glass, glass, glass); // windshield
    b.addSubBox(0, 1.3, 0.46, 1.86, 0.42, 0.04, glass, glass, glass); // rear window
    b.addSubBox(0, 0.52, 1.65, 1.98, 0.08, 2.3, bedFloor, bedFloor); // bed floor
    b.addSubBox(-0.99, 0.78, 1.65, 0.08, 0.5, 2.3, primaryColor, bodyDark);
    b.addSubBox(0.99, 0.78, 1.65, 0.08, 0.5, 2.3, primaryColor, bodyDark);
    b.addSubBox(0, 0.78, 2.78, 2.06, 0.5, 0.08, primaryColor, bodyDark); // tailgate
    b.addSubBox(0, 0.32, 2.86, 2.1, 0.24, 0.14, bumper, bumper);
    b.addSubBox(-0.78, 0.84, -2.71, 0.32, 0.18, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.78, 0.84, -2.71, 0.32, 0.18, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.96, 0.82, 2.83, 0.12, 0.34, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.96, 0.82, 2.83, 0.12, 0.34, 0.05, taillight, taillight, taillight, taillight);
    return b.build();
  }

  if (bodyStyle === 'fastback') {
    // Late-60s fastback: long hood with a scoop, roof sloping all the way to a short tail
    b.addSubBox(0, 0.25, 0, 1.88, 0.48, 4.6, primaryColor, bodyDark);
    b.addSubBox(0, 0.54, -1.3, 0.5, 0.1, 0.7, bodyDark, bodyDark); // hood scoop
    b.addSubBox(0, 0.08, -2.33, 1.92, 0.16, 0.1, chrome, chrome);
    b.addSubBox(0, 0.08, 2.33, 1.92, 0.16, 0.1, chrome, chrome);
    b.addSubBox(0, 0.32, -2.32, 1.4, 0.24, 0.05, bumper, bumper, bumper); // recessed grille
    b.addSubBox(-0.72, 0.32, -2.33, 0.2, 0.2, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.72, 0.32, -2.33, 0.2, 0.2, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.52, 0.34, 2.32, 0.52, 0.14, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.52, 0.34, 2.32, 0.52, 0.14, 0.05, taillight, taillight, taillight, taillight);
    addTaperedCabin(b, 0.49, 0.93, 0.84, 0.66, -0.6, -0.15, 2.0, 0.85, primaryColor, glass);
    return b.build();
  }

  if (bodyStyle === 'racer') {
    // Endurance racer: wide, very low, bubble canopy, side intakes, big rear wing on uprights
    const carbon: RGB = [0.08, 0.08, 0.1];
    b.addSubBox(0, 0.2, 0, 2.0, 0.36, 4.6, primaryColor, bodyDark);
    b.addSubBox(0, 0.06, -2.36, 2.04, 0.06, 0.24, carbon, carbon); // front splitter
    b.addSubBox(-0.98, 0.3, 0.5, 0.06, 0.2, 0.9, carbon, carbon); // side intakes
    b.addSubBox(0.98, 0.3, 0.5, 0.06, 0.2, 0.9, carbon, carbon);
    b.addSubBox(-0.7, 0.3, -2.3, 0.4, 0.08, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.7, 0.3, -2.3, 0.4, 0.08, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.7, 0.3, 2.3, 0.4, 0.08, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.7, 0.3, 2.3, 0.4, 0.08, 0.05, taillight, taillight, taillight, taillight);
    addTaperedCabin(b, 0.38, 0.78, 0.62, 0.42, -0.7, -0.1, 0.9, 0.5, carbon, glass);
    b.addSubBox(-0.6, 0.62, 2.05, 0.06, 0.4, 0.14, carbon, carbon); // wing uprights
    b.addSubBox(0.6, 0.62, 2.05, 0.06, 0.4, 0.14, carbon, carbon);
    b.addSubBox(0, 0.84, 2.1, 2.0, 0.05, 0.42, primaryColor, carbon); // rear wing
    return b.build();
  }

  return createArcadeCarBodyMesh(primaryColor);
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
export function createPedestrianMesh(shirtColor: RGB = [0.22, 0.56, 0.88]): MeshData {
  const b = createBuilder();
  const skin: RGB = [0.88, 0.72, 0.58];
  const pants: RGB = [0.2, 0.24, 0.34];
  const hair: RGB = [0.24, 0.17, 0.12];

  // Legs
  b.addSubBox(-0.12, 0.4, 0, 0.18, 0.8, 0.22, pants, pants);
  b.addSubBox(0.12, 0.4, 0, 0.18, 0.8, 0.22, pants, pants);
  // Torso
  b.addSubBox(0, 1.08, 0, 0.48, 0.58, 0.26, shirtColor, shirtColor);
  // Arms
  b.addSubBox(-0.32, 1.06, 0, 0.14, 0.52, 0.16, shirtColor, shirtColor);
  b.addSubBox(0.32, 1.06, 0, 0.14, 0.52, 0.16, shirtColor, shirtColor);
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
 * 1999 Cockpit Dashboard & A-pillar cowl mesh rendered in Cockpit Camera view
 */
export function createCockpitDashMesh(hoodColor: RGB = [0.92, 0.22, 0.14]): MeshData {
  const b = createBuilder();
  const dashMat: RGB = [0.14, 0.15, 0.18];
  const clusterGlow: RGB = [0.16, 0.75, 0.45];
  const wheelRim: RGB = [0.22, 0.24, 0.28];

  // Hood visible out front
  b.addSubBox(0, -0.34, -1.12, 1.65, 0.12, 1.1, hoodColor, hoodColor);
  // Dashboard cowl
  b.addSubBox(0, -0.26, -0.45, 1.56, 0.26, 0.36, dashMat, dashMat);
  // Gauge cluster accent
  b.addSubBox(-0.34, -0.18, -0.29, 0.42, 0.12, 0.05, clusterGlow, clusterGlow, clusterGlow, clusterGlow);
  // Left & Right A-pillars
  b.addSubBox(-0.74, 0.26, -0.48, 0.08, 0.85, 0.08, dashMat, dashMat);
  b.addSubBox(0.74, 0.26, -0.48, 0.08, 0.85, 0.08, dashMat, dashMat);
  // Steering wheel ring (box segments)
  b.addSubBox(-0.34, -0.14, -0.22, 0.3, 0.05, 0.05, wheelRim, wheelRim);
  b.addSubBox(-0.34, -0.34, -0.22, 0.3, 0.05, 0.05, wheelRim, wheelRim);
  b.addSubBox(-0.48, -0.24, -0.22, 0.05, 0.22, 0.05, wheelRim, wheelRim);
  b.addSubBox(-0.2, -0.24, -0.22, 0.05, 0.22, 0.05, wheelRim, wheelRim);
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

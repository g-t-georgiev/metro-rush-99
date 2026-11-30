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

  return {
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

  // Front (+Z)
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
  // Back (-Z)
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
  // Right (+X)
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
  // Left (-X)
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
  // Top (+Y)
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
  // Bottom (-Y)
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

/**
 * Wedge ramp centered horizontally around (0, 0, 0), base at y = 0, rising from +Z (y=0) to -Z (y=height).
 */
export function createRampMesh(
  width: number,
  height: number,
  length: number,
  color: RGB = [1, 1, 1],
): MeshData {
  const b = createBuilder();
  const hx = width * 0.5;
  const hz = length * 0.5;

  // Slope normal
  const slopeLen = Math.hypot(height, length);
  const ny = length / slopeLen;
  const nz = height / slopeLen;

  // Sloped top surface (+Z bottom -> -Z top)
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

  // Back vertical wall (-Z)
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

  // Left triangle (-X)
  b.addTri(
    { x: -hx, y: 0, z: -hz },
    { x: -hx, y: 0, z: hz },
    { x: -hx, y: height, z: -hz },
    { x: -1, y: 0, z: 0 },
    [color[0] * 0.85, color[1] * 0.85, color[2] * 0.85],
  );

  // Right triangle (+X)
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

    // Top cap triangle
    b.addTri(
      { x: 0, y: hy, z: 0 },
      p2,
      p3,
      { x: 0, y: 1, z: 0 },
      topCol,
    );
    // Bottom cap triangle
    b.addTri(
      { x: 0, y: -hy, z: 0 },
      p0,
      p1,
      { x: 0, y: -1, z: 0 },
      topCol,
    );
  }

  return b.build();
}

/**
 * Wheel mesh aligned along X axis (axle along X, tire rolling in YZ plane).
 */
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

    // Outer tread band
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

    // Right face (+X) tire sidewall + rim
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

    // Left face (-X) tire sidewall + rim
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

/**
 * Sculpted 1999 arcade sports coupe chassis ("Kestrel GT").
 * Forward is -Z, Right is +X, Up is +Y. Origin is near center of lower chassis.
 */
export function createArcadeCarBodyMesh(primaryColor: RGB = [0.92, 0.24, 0.14]): MeshData {
  const b = createBuilder();

  const bodyDark: RGB = [primaryColor[0] * 0.72, primaryColor[1] * 0.72, primaryColor[2] * 0.72];
  const stripe: RGB = [0.96, 0.96, 0.98];
  const glass: RGB = [0.16, 0.24, 0.34];
  const bumper: RGB = [0.15, 0.16, 0.19];
  const headlight: RGB = [1.0, 0.96, 0.74];
  const taillight: RGB = [0.95, 0.14, 0.12];

  // Helper for colored axis-aligned sub-boxes inside the car silhouette
  const addSubBox = (
    cx: number,
    cy: number,
    cz: number,
    w: number,
    h: number,
    d: number,
    topCol: RGB,
    sideCol: RGB,
    frontCol: RGB = sideCol,
    backCol: RGB = sideCol,
  ): void => {
    const hx = w * 0.5;
    const hy = h * 0.5;
    const hz = d * 0.5;

    // Front (-Z in car space)
    b.addQuad(
      { x: cx + hx, y: cy - hy, z: cz - hz },
      { x: cx - hx, y: cy - hy, z: cz - hz },
      { x: cx - hx, y: cy + hy, z: cz - hz },
      { x: cx + hx, y: cy + hy, z: cz - hz },
      { x: 0, y: 0, z: -1 },
      frontCol,
    );
    // Back (+Z)
    b.addQuad(
      { x: cx - hx, y: cy - hy, z: cz + hz },
      { x: cx + hx, y: cy - hy, z: cz + hz },
      { x: cx + hx, y: cy + hy, z: cz + hz },
      { x: cx - hx, y: cy + hy, z: cz + hz },
      { x: 0, y: 0, z: 1 },
      backCol,
    );
    // Right (+X)
    b.addQuad(
      { x: cx + hx, y: cy - hy, z: cz + hz },
      { x: cx + hx, y: cy - hy, z: cz - hz },
      { x: cx + hx, y: cy + hy, z: cz - hz },
      { x: cx + hx, y: cy + hy, z: cz + hz },
      { x: 1, y: 0, z: 0 },
      sideCol,
    );
    // Left (-X)
    b.addQuad(
      { x: cx - hx, y: cy - hy, z: cz - hz },
      { x: cx - hx, y: cy - hy, z: cz + hz },
      { x: cx - hx, y: cy + hy, z: cz + hz },
      { x: cx - hx, y: cy + hy, z: cz - hz },
      { x: -1, y: 0, z: 0 },
      sideCol,
    );
    // Top (+Y)
    b.addQuad(
      { x: cx - hx, y: cy + hy, z: cz + hz },
      { x: cx + hx, y: cy + hy, z: cz + hz },
      { x: cx + hx, y: cy + hy, z: cz - hz },
      { x: cx - hx, y: cy + hy, z: cz - hz },
      { x: 0, y: 1, z: 0 },
      topCol,
    );
    // Bottom (-Y)
    b.addQuad(
      { x: cx - hx, y: cy - hy, z: cz - hz },
      { x: cx + hx, y: cy - hy, z: cz - hz },
      { x: cx + hx, y: cy - hy, z: cz + hz },
      { x: cx - hx, y: cy - hy, z: cz + hz },
      { x: 0, y: -1, z: 0 },
      bumper,
    );
  };

  // Lower chassis tub (length 4.3m, width 1.94m)
  addSubBox(0, 0.24, 0, 1.94, 0.46, 4.3, primaryColor, bodyDark, bodyDark, bodyDark);

  // Racing hood & trunk twin stripes (subtle raised quad)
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

  // Front & rear bumpers
  addSubBox(0, 0.08, -2.16, 1.98, 0.2, 0.16, bumper, bumper);
  addSubBox(0, 0.09, 2.16, 1.98, 0.22, 0.16, bumper, bumper);

  // Headlights (front -Z)
  addSubBox(-0.66, 0.28, -2.16, 0.36, 0.14, 0.05, headlight, headlight, headlight, headlight);
  addSubBox(0.66, 0.28, -2.16, 0.36, 0.14, 0.05, headlight, headlight, headlight, headlight);

  // Taillights (rear +Z)
  addSubBox(-0.64, 0.31, 2.16, 0.44, 0.14, 0.05, taillight, taillight, taillight, taillight);
  addSubBox(0.64, 0.31, 2.16, 0.44, 0.14, 0.05, taillight, taillight, taillight, taillight);

  // Tapered greenhouse / cabin (sloped windshield & rear window)
  const cabY0 = 0.47;
  const cabY1 = 0.96;
  const botW = 0.84;
  const topW = 0.66;
  const botFrontZ = -0.82;
  const topFrontZ = -0.32;
  const botRearZ = 1.25;
  const topRearZ = 0.72;

  // Roof
  b.addQuad(
    { x: -topW, y: cabY1, z: topRearZ },
    { x: topW, y: cabY1, z: topRearZ },
    { x: topW, y: cabY1, z: topFrontZ },
    { x: -topW, y: cabY1, z: topFrontZ },
    { x: 0, y: 1, z: 0 },
    primaryColor,
  );
  // Windshield (-Z)
  b.addQuad(
    { x: botW, y: cabY0, z: botFrontZ },
    { x: -botW, y: cabY0, z: botFrontZ },
    { x: -topW, y: cabY1, z: topFrontZ },
    { x: topW, y: cabY1, z: topFrontZ },
    { x: 0, y: 0.68, z: -0.73 },
    glass,
  );
  // Rear window (+Z)
  b.addQuad(
    { x: -botW, y: cabY0, z: botRearZ },
    { x: botW, y: cabY0, z: botRearZ },
    { x: topW, y: cabY1, z: topRearZ },
    { x: -topW, y: cabY1, z: topRearZ },
    { x: 0, y: 0.68, z: 0.73 },
    glass,
  );
  // Right cabin window (+X)
  b.addQuad(
    { x: botW, y: cabY0, z: botRearZ },
    { x: botW, y: cabY0, z: botFrontZ },
    { x: topW, y: cabY1, z: topFrontZ },
    { x: topW, y: cabY1, z: topRearZ },
    { x: 0.92, y: 0.38, z: 0 },
    glass,
  );
  // Left cabin window (-X)
  b.addQuad(
    { x: -botW, y: cabY0, z: botFrontZ },
    { x: -botW, y: cabY0, z: botRearZ },
    { x: -topW, y: cabY1, z: topRearZ },
    { x: -topW, y: cabY1, z: topFrontZ },
    { x: -0.92, y: 0.38, z: 0 },
    glass,
  );

  // Rear Wing Spoiler
  addSubBox(-0.62, 0.58, 1.88, 0.08, 0.22, 0.22, bodyDark, bodyDark);
  addSubBox(0.62, 0.58, 1.88, 0.08, 0.22, 0.22, bodyDark, bodyDark);
  addSubBox(0, 0.71, 1.92, 1.84, 0.07, 0.34, primaryColor, bodyDark);

  return b.build();
}

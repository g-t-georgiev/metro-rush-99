import type { BodyStyle } from '@metro/content';
import { createBuilder, MeshBuilder, MeshData, RGB } from './mesh';

/**
 * A wheel lying along x (the axle): tyre with tread blocks and sidewalls, a
 * bright rim lip, and a five-spoke dish with a hub cap. Never wider than
 * `radius` from the axle, so a car's lowest wheel point stays its ground line.
 */
export function createWheelMesh(radius: number, width: number): MeshData {
  const b = createBuilder();
  const hw = width * 0.5;
  const segs = 20; // five spokes, each one segment wide with three between
  const tread: RGB = [0.16, 0.17, 0.2];
  const treadGroove: RGB = [0.1, 0.11, 0.13];
  const sidewall: RGB = [0.13, 0.14, 0.16];
  const lip: RGB = [0.88, 0.9, 0.94];
  const spoke: RGB = [0.78, 0.81, 0.86];
  const dish: RGB = [0.22, 0.23, 0.27];
  const hub: RGB = [0.95, 0.65, 0.15];
  const rimR = radius * 0.66;
  const lipR = radius * 0.58;
  const hubR = radius * 0.16;

  const ring = (r: number, a: number) => ({ y: Math.cos(a) * r, z: Math.sin(a) * r });
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const o0 = ring(radius, a0);
    const o1 = ring(radius, a1);
    const ny = Math.cos((a0 + a1) * 0.5);
    const nz = Math.sin((a0 + a1) * 0.5);

    // Tread: blocks with grooves between them.
    b.addQuad(
      { x: -hw, y: o0.y, z: o0.z },
      { x: hw, y: o0.y, z: o0.z },
      { x: hw, y: o1.y, z: o1.z },
      { x: -hw, y: o1.y, z: o1.z },
      { x: 0, y: ny, z: nz },
      i % 2 === 0 ? tread : treadGroove,
      1,
      1,
    );

    for (const side of [1, -1]) {
      const x = side * hw;
      const xin = side * (hw - 0.02);
      const n = { x: side, y: 0, z: 0 };
      const r0 = ring(rimR, a0);
      const r1 = ring(rimR, a1);
      const l0 = ring(lipR, a0);
      const l1 = ring(lipR, a1);
      const h0 = ring(hubR, a0);
      const h1 = ring(hubR, a1);
      // Each face is wound to face out of its side.
      const quad = (p0: { y: number; z: number }, p1: { y: number; z: number }, q1: { y: number; z: number }, q0: { y: number; z: number }, px: number, c: RGB) => {
        if (side > 0) b.addQuad({ x: px, ...q0 }, { x: px, ...p0 }, { x: px, ...p1 }, { x: px, ...q1 }, n, c);
        else b.addQuad({ x: px, ...p0 }, { x: px, ...q0 }, { x: px, ...q1 }, { x: px, ...p1 }, n, c);
      };
      quad(r0, r1, o1, o0, x, sidewall);
      quad(l0, l1, r1, r0, x, lip);
      const isSpoke = i % 4 === 0;
      quad(h0, h1, l1, l0, xin, isSpoke ? spoke : dish);
      if (side > 0) b.addTri({ x: xin + 0.01, y: 0, z: 0 }, { x: xin + 0.01, ...h1 }, { x: xin + 0.01, ...h0 }, n, hub);
      else b.addTri({ x: xin - 0.01, y: 0, z: 0 }, { x: xin - 0.01, ...h0 }, { x: xin - 0.01, ...h1 }, n, hub);
    }
  }

  return b.build();
}

/** Where a car's wheels are, relative to its body origin (from its spec). */
export interface WheelLayout {
  trackX: number;
  frontZ: number;
  rearZ: number;
  radius: number;
  /** Height of the wheel centres (negative: below the body origin). */
  centerY: number;
}

/** The measurements of each body style that its shared details hang on. */
interface BodyDims {
  halfW: number;
  frontZ: number;
  rearZ: number;
  /** Bottom of the doors and top of the body sides. */
  sillY: number;
  beltY: number;
  mirrorZ: number;
  mirrorY: number;
  /** Height of the number plates and the front indicators. */
  plateY: number;
  doorSeamsZ: readonly number[];
  exhaustX: readonly number[];
  /** Bigger mirrors on stalks (bus, truck). */
  tallMirrors?: boolean;
}

const BODY_DIMS: Record<BodyStyle, BodyDims> = {
  coupe: { halfW: 0.97, frontZ: -2.15, rearZ: 2.15, sillY: 0.06, beltY: 0.46, mirrorZ: -0.74, mirrorY: 0.6, plateY: 0.14, doorSeamsZ: [-0.5, 0.62], exhaustX: [0.55] },
  hatch: { halfW: 0.86, frontZ: -1.75, rearZ: 1.75, sillY: 0.06, beltY: 0.45, mirrorZ: -0.7, mirrorY: 0.6, plateY: 0.14, doorSeamsZ: [-0.42, 0.55], exhaustX: [-0.45] },
  roadster: { halfW: 0.98, frontZ: -2.05, rearZ: 2.05, sillY: 0.04, beltY: 0.34, mirrorZ: -0.7, mirrorY: 0.48, plateY: 0.2, doorSeamsZ: [-0.3], exhaustX: [-0.5, 0.5] },
  bus: { halfW: 1.29, frontZ: -4.55, rearZ: 4.55, sillY: 0.1, beltY: 1.0, mirrorZ: -4.5, mirrorY: 1.85, plateY: 0.24, doorSeamsZ: [], exhaustX: [0.9], tallMirrors: true },
  cruiser: { halfW: 0.98, frontZ: -2.22, rearZ: 2.22, sillY: 0.06, beltY: 0.47, mirrorZ: -0.78, mirrorY: 0.62, plateY: 0.16, doorSeamsZ: [-0.55, 0.62], exhaustX: [0.5] },
  semi: { halfW: 1.26, frontZ: -3.3, rearZ: 3.4, sillY: 0.1, beltY: 1.0, mirrorZ: -1.2, mirrorY: 2.0, plateY: 0.3, doorSeamsZ: [], exhaustX: [], tallMirrors: true },
  luxury: { halfW: 0.99, frontZ: -2.5, rearZ: 2.5, sillY: 0.06, beltY: 0.5, mirrorZ: -0.52, mirrorY: 0.64, plateY: 0.14, doorSeamsZ: [-0.3, 0.68], exhaustX: [-0.55, 0.55] },
  pickup: { halfW: 1.03, frontZ: -2.75, rearZ: 2.85, sillY: 0.2, beltY: 0.95, mirrorZ: -0.78, mirrorY: 1.2, plateY: 0.32, doorSeamsZ: [0.38], exhaustX: [0.65] },
  fastback: { halfW: 0.94, frontZ: -2.3, rearZ: 2.3, sillY: 0.05, beltY: 0.48, mirrorZ: -0.56, mirrorY: 0.62, plateY: 0.14, doorSeamsZ: [0.42], exhaustX: [-0.45, 0.45] },
  racer: { halfW: 1.0, frontZ: -2.3, rearZ: 2.3, sillY: 0.04, beltY: 0.37, mirrorZ: -0.62, mirrorY: 0.5, plateY: 0.16, doorSeamsZ: [], exhaustX: [-0.12, 0.12] },
  wagon: { halfW: 0.92, frontZ: -2.3, rearZ: 2.3, sillY: 0.06, beltY: 0.47, mirrorZ: -0.66, mirrorY: 0.62, plateY: 0.15, doorSeamsZ: [-0.4, 0.65], exhaustX: [-0.5] },
  rally: { halfW: 0.89, frontZ: -1.95, rearZ: 1.95, sillY: 0.07, beltY: 0.47, mirrorZ: -0.62, mirrorY: 0.62, plateY: 0.16, doorSeamsZ: [-0.35, 0.6], exhaustX: [0.48] },
  van: { halfW: 1.0, frontZ: -2.6, rearZ: 2.6, sillY: 0.12, beltY: 0.95, mirrorZ: -1.55, mirrorY: 1.3, plateY: 0.26, doorSeamsZ: [-0.95, 0.05], exhaustX: [0.6], tallMirrors: true },
  dune: { halfW: 0.95, frontZ: -1.85, rearZ: 1.85, sillY: 0.12, beltY: 0.3, mirrorZ: -0.35, mirrorY: 0.95, plateY: 0.3, doorSeamsZ: [], exhaustX: [-0.3, 0.3] },
};

/**
 * A box that narrows to its top: `bw` x `bl` at `yb`, `tw` x `tl` at `yt`,
 * centred on x = 0, z = `cz`. Faces are lit by their own slope.
 */
function addFrustum(b: MeshBuilder, cz: number, yb: number, yt: number, bw: number, bl: number, tw: number, tl: number, top: RGB, side: RGB, ends: RGB): void {
  const bx = bw * 0.5;
  const bz = bl * 0.5;
  const tx = tw * 0.5;
  const tz = tl * 0.5;
  const h = yt - yb;
  const norm = (x: number, y: number, z: number) => {
    const l = Math.hypot(x, y, z) || 1;
    return { x: x / l, y: y / l, z: z / l };
  };
  // Front (-z)
  b.addQuad({ x: bx, y: yb, z: cz - bz }, { x: -bx, y: yb, z: cz - bz }, { x: -tx, y: yt, z: cz - tz }, { x: tx, y: yt, z: cz - tz }, norm(0, bz - tz, -h), ends);
  // Back (+z)
  b.addQuad({ x: -bx, y: yb, z: cz + bz }, { x: bx, y: yb, z: cz + bz }, { x: tx, y: yt, z: cz + tz }, { x: -tx, y: yt, z: cz + tz }, norm(0, bz - tz, h), ends);
  // Right (+x)
  b.addQuad({ x: bx, y: yb, z: cz + bz }, { x: bx, y: yb, z: cz - bz }, { x: tx, y: yt, z: cz - tz }, { x: tx, y: yt, z: cz + tz }, norm(h, bx - tx, 0), side);
  // Left (-x)
  b.addQuad({ x: -bx, y: yb, z: cz - bz }, { x: -bx, y: yb, z: cz + bz }, { x: -tx, y: yt, z: cz + tz }, { x: -tx, y: yt, z: cz - tz }, norm(-h, bx - tx, 0), side);
  // Top
  b.addQuad({ x: -tx, y: yt, z: cz + tz }, { x: tx, y: yt, z: cz + tz }, { x: tx, y: yt, z: cz - tz }, { x: -tx, y: yt, z: cz - tz }, { x: 0, y: 1, z: 0 }, top);
}

/**
 * The main body of a car: straight sides below, then shoulders rounding in
 * to the top, and a nose and tail that slope down (instead of one slab).
 */
function addShapedBody(b: MeshBuilder, cy: number, h: number, w: number, len: number, primary: RGB, dark: RGB): void {
  const y0 = cy - h * 0.5;
  const ym = cy + h * 0.08;
  const y1 = cy + h * 0.5;
  const shoulder: RGB = [primary[0] * 0.9, primary[1] * 0.9, primary[2] * 0.9];
  b.addSubBox(0, (y0 + ym) * 0.5, 0, w, ym - y0, len, primary, dark);
  addFrustum(b, 0, ym, y1, w, len, w - 0.16, len - 0.34, primary, shoulder, shoulder);
}

/** Details every car shares, placed from its style's measurements. */
function addBodyDetails(b: MeshBuilder, d: BodyDims, primary: RGB, wheels?: WheelLayout): void {
  const trim: RGB = [0.1, 0.1, 0.12];
  const well: RGB = [0.04, 0.04, 0.05];
  const seam: RGB = [primary[0] * 0.45, primary[1] * 0.45, primary[2] * 0.45];
  const dark: RGB = [primary[0] * 0.72, primary[1] * 0.72, primary[2] * 0.72];
  const mirrorGlass: RGB = [0.55, 0.65, 0.75];
  const plate: RGB = [0.93, 0.9, 0.76];
  const plateText: RGB = [0.15, 0.2, 0.4];
  const indicator: RGB = [1.0, 0.6, 0.12];
  const chrome: RGB = [0.82, 0.85, 0.9];
  const len = d.rearZ - d.frontZ;
  const w = wheels ?? {
    trackX: d.halfW - 0.14,
    frontZ: d.frontZ + len * 0.18,
    rearZ: d.rearZ - len * 0.2,
    radius: 0.34,
    centerY: -0.12,
  };

  for (const side of [1, -1]) {
    const x = side * d.halfW;
    // Wheel wells and the arches over them.
    for (const z of [w.frontZ, w.rearZ]) {
      b.addSubBox(x - side * 0.05, w.centerY + w.radius * 0.45, z, 0.12, w.radius * 1.15, w.radius * 2.25, well, well, well, well);
      b.addSubBox(x + side * 0.01, w.centerY + w.radius * 1.08, z, 0.06, 0.07, w.radius * 2.5, trim, trim);
    }
    // Sill between the wheels.
    const sillLen = Math.max(0.2, w.rearZ - w.frontZ - w.radius * 2.6);
    b.addSubBox(x + side * 0.01, d.sillY + 0.05, (w.frontZ + w.rearZ) * 0.5, 0.05, 0.1, sillLen, trim, trim);
    // Door seams.
    for (const z of d.doorSeamsZ) {
      b.addSubBox(x + side * 0.005, (d.sillY + d.beltY) * 0.5 + 0.04, z, 0.012, (d.beltY - d.sillY) * 0.8, 0.025, seam, seam, seam, seam);
    }
    // Side mirror: stalk and housing, glass facing back.
    const mw = d.tallMirrors ? 0.12 : 0.16;
    const mh = d.tallMirrors ? 0.38 : 0.1;
    const mx = x + side * (d.tallMirrors ? 0.22 : 0.1);
    b.addSubBox(x + side * 0.05, d.mirrorY - mh * 0.3, d.mirrorZ, 0.12, 0.04, 0.05, trim, trim);
    b.addSubBox(mx, d.mirrorY, d.mirrorZ, mw, mh, 0.12, primary, dark, dark, mirrorGlass);
    // Front indicators at the corners.
    b.addSubBox(side * (d.halfW - 0.1), d.plateY + 0.14, d.frontZ - 0.02, 0.14, 0.07, 0.04, indicator, indicator, indicator, indicator);
  }

  // Number plates.
  b.addSubBox(0, d.plateY, d.frontZ - 0.07, 0.52, 0.12, 0.02, plate, plate, plate, plate);
  b.addSubBox(0, d.plateY, d.rearZ + 0.07, 0.52, 0.12, 0.02, plate, plate, plate, plate);
  b.addSubBox(0, d.plateY, d.rearZ + 0.085, 0.36, 0.04, 0.01, plateText, plateText, plateText, plateText);
  // Exhaust tips.
  for (const ex of d.exhaustX) {
    b.addSubBox(ex, d.sillY + 0.02, d.rearZ + 0.04, 0.09, 0.07, 0.14, chrome, chrome, trim, trim);
  }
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
  addArcadeCoupe(b, primaryColor);
  return b.build();
}

function addArcadeCoupe(b: MeshBuilder, primaryColor: RGB): void {
  const bodyDark: RGB = [primaryColor[0] * 0.72, primaryColor[1] * 0.72, primaryColor[2] * 0.72];
  const stripe: RGB = [0.96, 0.96, 0.98];
  const glass: RGB = [0.16, 0.24, 0.34];
  const bumper: RGB = [0.15, 0.16, 0.19];
  const headlight: RGB = [1.0, 0.96, 0.74];
  const taillight: RGB = [0.95, 0.14, 0.12];

  addShapedBody(b, 0.24, 0.46, 1.94, 4.3, primaryColor, bodyDark);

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

}

/**
 * Procedural car body for a catalog `visual.bodyStyle`: the style's own
 * shape, then the details every car shares (roadmap 4.4): wheel arches over
 * where the wheels sit, side mirrors, door seams, sills, number plates,
 * indicators and exhaust tips. Pass `wheels` (from the vehicle's spec) so
 * the arches line up with the real wheels.
 */
export function createVehicleBodyMesh(bodyStyle: BodyStyle, primaryColor: RGB, wheels?: WheelLayout): MeshData {
  const b = createBuilder();
  addStyleBody(b, bodyStyle, primaryColor);
  addBodyDetails(b, BODY_DIMS[bodyStyle] ?? BODY_DIMS.coupe, primaryColor, wheels);
  return b.build();
}

function addStyleBody(b: MeshBuilder, bodyStyle: BodyStyle, primaryColor: RGB): void {
  if (bodyStyle === 'coupe') {
    addArcadeCoupe(b, primaryColor);
    return;
  }

  const bodyDark: RGB = [primaryColor[0] * 0.72, primaryColor[1] * 0.72, primaryColor[2] * 0.72];
  const glass: RGB = [0.16, 0.25, 0.36];
  const bumper: RGB = [0.16, 0.17, 0.2];
  const headlight: RGB = [1.0, 0.96, 0.74];
  const taillight: RGB = [0.95, 0.14, 0.12];
  const chrome: RGB = [0.85, 0.88, 0.92];

  if (bodyStyle === 'hatch') {
    // Compact curved-roof 90s hatch
    addShapedBody(b, 0.24, 0.44, 1.72, 3.5, primaryColor, bodyDark);
    b.addSubBox(0, 0.08, -1.78, 1.76, 0.18, 0.14, bumper, bumper);
    b.addSubBox(0, 0.09, 1.78, 1.76, 0.2, 0.14, bumper, bumper);
    b.addSubBox(-0.56, 0.28, -1.76, 0.3, 0.18, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.56, 0.28, -1.76, 0.3, 0.18, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.58, 0.3, 1.76, 0.28, 0.16, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.58, 0.3, 1.76, 0.28, 0.16, 0.05, taillight, taillight, taillight, taillight);
    addTaperedCabin(b, 0.46, 1.06, 0.78, 0.6, -0.78, -0.25, 1.48, 1.05, primaryColor, glass);
    return;
  }

  if (bodyStyle === 'roadster') {
    // Wide low-slung wedge roadster with open cockpit & dual roll hoops
    addShapedBody(b, 0.18, 0.34, 1.96, 4.1, primaryColor, bodyDark);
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
    return;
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
    return;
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
    return;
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
    return;
  }

  if (bodyStyle === 'luxury') {
    // Long, low luxury coupe: formal dark roof, chrome bumpers and a hood ornament
    const vinyl: RGB = [0.1, 0.1, 0.12];
    addShapedBody(b, 0.26, 0.5, 1.98, 5.0, primaryColor, bodyDark);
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
    return;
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
    return;
  }

  if (bodyStyle === 'fastback') {
    // Late-60s fastback: long hood with a scoop, roof sloping all the way to a short tail
    addShapedBody(b, 0.25, 0.48, 1.88, 4.6, primaryColor, bodyDark);
    b.addSubBox(0, 0.54, -1.3, 0.5, 0.1, 0.7, bodyDark, bodyDark); // hood scoop
    b.addSubBox(0, 0.08, -2.33, 1.92, 0.16, 0.1, chrome, chrome);
    b.addSubBox(0, 0.08, 2.33, 1.92, 0.16, 0.1, chrome, chrome);
    b.addSubBox(0, 0.32, -2.32, 1.4, 0.24, 0.05, bumper, bumper, bumper); // recessed grille
    b.addSubBox(-0.72, 0.32, -2.33, 0.2, 0.2, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.72, 0.32, -2.33, 0.2, 0.2, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.52, 0.34, 2.32, 0.52, 0.14, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.52, 0.34, 2.32, 0.52, 0.14, 0.05, taillight, taillight, taillight, taillight);
    addTaperedCabin(b, 0.49, 0.93, 0.84, 0.66, -0.6, -0.15, 2.0, 0.85, primaryColor, glass);
    return;
  }

  if (bodyStyle === 'racer') {
    // Endurance racer: wide, very low, bubble canopy, side intakes, big rear wing on uprights
    const carbon: RGB = [0.08, 0.08, 0.1];
    addShapedBody(b, 0.2, 0.36, 2.0, 4.6, primaryColor, bodyDark);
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
    return;
  }

  if (bodyStyle === 'wagon') {
    // Five-door estate: long roof running to an upright tailgate, roof rails
    addShapedBody(b, 0.25, 0.46, 1.84, 4.6, primaryColor, bodyDark);
    b.addSubBox(0, 0.09, -2.33, 1.88, 0.2, 0.14, bumper, bumper);
    b.addSubBox(0, 0.1, 2.33, 1.88, 0.22, 0.14, bumper, bumper);
    b.addSubBox(0, 0.3, -2.31, 0.8, 0.14, 0.05, bumper, bumper, bumper); // grille
    b.addSubBox(-0.62, 0.3, -2.31, 0.36, 0.16, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.62, 0.3, -2.31, 0.36, 0.16, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.72, 0.62, 2.31, 0.16, 0.42, 0.05, taillight, taillight, taillight, taillight); // tall tail lamps
    b.addSubBox(0.72, 0.62, 2.31, 0.16, 0.42, 0.05, taillight, taillight, taillight, taillight);
    addTaperedCabin(b, 0.48, 1.08, 0.84, 0.74, -0.75, -0.2, 2.2, 2.06, primaryColor, glass);
    b.addSubBox(-0.6, 1.12, 0.75, 0.05, 0.06, 2.4, chrome, chrome); // roof rails
    b.addSubBox(0.6, 1.12, 0.75, 0.05, 0.06, 2.4, chrome, chrome);
    return;
  }

  if (bodyStyle === 'rally') {
    // Homologation rally hatch: wide arches, roof scoop, light pod, big rear wing, mud flaps
    const pod: RGB = [0.1, 0.1, 0.12];
    const flap: RGB = [0.08, 0.08, 0.09];
    addShapedBody(b, 0.27, 0.46, 1.78, 3.9, primaryColor, bodyDark);
    b.addSubBox(-0.9, 0.24, -1.15, 0.12, 0.28, 0.95, bodyDark, bodyDark); // flared arches
    b.addSubBox(0.9, 0.24, -1.15, 0.12, 0.28, 0.95, bodyDark, bodyDark);
    b.addSubBox(-0.9, 0.24, 1.12, 0.12, 0.28, 0.95, bodyDark, bodyDark);
    b.addSubBox(0.9, 0.24, 1.12, 0.12, 0.28, 0.95, bodyDark, bodyDark);
    b.addSubBox(0, 0.1, -1.98, 1.84, 0.22, 0.14, bumper, bumper);
    b.addSubBox(0, 0.11, 1.98, 1.84, 0.22, 0.14, bumper, bumper);
    b.addSubBox(-0.6, 0.31, -1.96, 0.32, 0.16, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.6, 0.31, -1.96, 0.32, 0.16, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0, 0.56, -1.97, 1.3, 0.22, 0.08, pod, pod, pod, pod); // light pod across the bonnet front
    for (const x of [-0.48, -0.16, 0.16, 0.48]) b.addSubBox(x, 0.56, -2.02, 0.24, 0.16, 0.04, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.6, 0.32, 1.96, 0.3, 0.16, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.6, 0.32, 1.96, 0.3, 0.16, 0.05, taillight, taillight, taillight, taillight);
    addTaperedCabin(b, 0.5, 1.08, 0.8, 0.62, -0.7, -0.2, 1.62, 1.2, primaryColor, glass);
    b.addSubBox(0, 1.14, -0.05, 0.36, 0.1, 0.5, bodyDark, bodyDark); // roof scoop
    b.addSubBox(0, 1.06, 1.5, 1.6, 0.06, 0.34, primaryColor, bodyDark); // rear wing
    b.addSubBox(-0.66, 0.02, 1.62, 0.32, 0.26, 0.03, flap, flap, flap, flap); // mud flaps
    b.addSubBox(0.66, 0.02, 1.62, 0.32, 0.26, 0.03, flap, flap, flap, flap);
    return;
  }

  if (bodyStyle === 'van') {
    // Panel van: tall box body, short sloping nose, sliding side door and a roof rack
    const panel: RGB = [primaryColor[0] * 0.95, primaryColor[1] * 0.95, primaryColor[2] * 0.95];
    b.addSubBox(0, 0.42, 0, 2.0, 0.66, 5.2, bodyDark, primaryColor); // lower body
    b.addSubBox(0, 1.3, 0.38, 2.0, 1.1, 4.44, primaryColor, panel); // tall load box
    addTaperedCabin(b, 0.75, 1.85, 0.98, 0.98, -2.55, -1.85, -1.82, -1.82, primaryColor, glass); // sloped windscreen
    b.addSubBox(0, 0.5, -2.58, 1.6, 0.3, 0.06, bumper, bumper, bumper); // grille
    b.addSubBox(0, 0.16, -2.63, 2.04, 0.26, 0.16, bumper, bumper);
    b.addSubBox(0, 0.18, 2.63, 2.04, 0.26, 0.16, bumper, bumper);
    b.addSubBox(-0.72, 0.58, -2.6, 0.34, 0.2, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.72, 0.58, -2.6, 0.34, 0.2, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.9, 0.9, 2.61, 0.14, 0.5, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.9, 0.9, 2.61, 0.14, 0.5, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0, 1.25, 2.6, 0.02, 1.3, 0.03, bumper, bumper, bumper, bumper); // rear door split
    b.addSubBox(-1.005, 1.1, 0.1, 0.02, 0.05, 1.5, bumper, bumper); // sliding door rails
    b.addSubBox(1.005, 1.1, 0.1, 0.02, 0.05, 1.5, bumper, bumper);
    for (const z of [-0.6, 0.5, 1.6]) b.addSubBox(0, 1.92, z, 1.7, 0.05, 0.06, chrome, chrome); // roof rack bars
    return;
  }

  if (bodyStyle === 'dune') {
    // Open dune buggy: flat floor pan, tube roll cage, rear engine, spare wheel
    const tube: RGB = [0.2, 0.2, 0.22];
    const seat: RGB = [0.1, 0.1, 0.11];
    const engine: RGB = [0.45, 0.46, 0.48];
    b.addSubBox(0, 0.2, 0, 1.4, 0.16, 3.4, bodyDark, bodyDark); // floor pan
    b.addSubBox(0, 0.36, -1.35, 1.5, 0.26, 0.95, primaryColor, bodyDark); // nose tub
    b.addSubBox(-0.72, 0.38, 0.1, 0.1, 0.3, 1.9, primaryColor, bodyDark); // side pods
    b.addSubBox(0.72, 0.38, 0.1, 0.1, 0.3, 1.9, primaryColor, bodyDark);
    b.addSubBox(-0.3, 0.48, 0.15, 0.48, 0.5, 0.5, seat, seat); // seats
    b.addSubBox(0.3, 0.48, 0.15, 0.48, 0.5, 0.5, seat, seat);
    b.addSubBox(0, 0.5, 1.35, 0.9, 0.46, 0.8, engine, engine); // rear engine
    b.addSubBox(0, 0.62, 1.82, 0.62, 0.62, 0.22, tube, tube, tube, tube); // spare wheel
    // Roll cage: four uprights, a roof frame and a diagonal brace
    for (const x of [-0.62, 0.62]) {
      b.addSubBox(x, 0.82, -0.45, 0.07, 1.0, 0.07, tube, tube);
      b.addSubBox(x, 0.82, 0.62, 0.07, 1.0, 0.07, tube, tube);
      b.addSubBox(x, 1.32, 0.08, 0.07, 0.07, 1.14, tube, tube);
    }
    b.addSubBox(0, 1.32, -0.45, 1.3, 0.07, 0.07, tube, tube);
    b.addSubBox(0, 1.32, 0.62, 1.3, 0.07, 0.07, tube, tube);
    b.addSubBox(0, 0.5, -1.86, 1.2, 0.14, 0.1, tube, tube); // front bar
    b.addSubBox(-0.44, 0.46, -1.84, 0.26, 0.16, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(0.44, 0.46, -1.84, 0.26, 0.16, 0.05, headlight, headlight, headlight, headlight);
    b.addSubBox(-0.52, 0.42, 1.76, 0.16, 0.12, 0.05, taillight, taillight, taillight, taillight);
    b.addSubBox(0.52, 0.42, 1.76, 0.16, 0.12, 0.05, taillight, taillight, taillight, taillight);
    return;
  }

  addArcadeCoupe(b, primaryColor);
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


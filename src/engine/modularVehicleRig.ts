import { BodyStyle, ModularKitVariant, VehicleRigSpec } from '@metro/content';
import { Vec3 } from '@metro/sim/engine/math';
import { VehicleArchetypeSpec } from '@metro/sim/game/vehicles';
import { generateLodChain, generateSimplifiedCollider, LodChain, SimplifiedColliderHull } from './lodGenerator';
import { createBuilder, MeshData, mergeMeshes, RGB } from './mesh';
import { LampKind } from './lampKinds';
import {
  addLamp,
  createCockpitDashMesh,
  createVehicleBodyMesh,
  createVehicleBodyMeshes,
  RimFinish,
  RimSpokeCount,
  wheelHousingsOf,
  wheelLayoutOf,
} from './vehicleMesh';
import { cutWheelHousings } from './wheelArches';

/** Where a police car's roof bar is. */
const ROOF_BARS: Partial<Record<BodyStyle, { y: number; z: number }>> = {
  cruiser: { y: 1.08, z: 0.18 },
  'police-truck': { y: 1.66, z: 0 },
  'police-coupe': { y: 0.96, z: 0.22 },
};

export interface ModularWheelAssembly {
  /** Rim + tire (rotates with wheel spin AND turns with steering angle). */
  tireAndRim: MeshData;
  /** Vented/slotted brake disc (rotates with wheel spin AND turns with steering angle). */
  brakeRotor: MeshData;
  /** Brake caliper fixed to the steering knuckle (steers with wheel, does NOT spin). */
  brakeCaliper: MeshData;
  /** Control arm / strut linkage stretching from chassis mount to knuckle. */
  suspensionArm: MeshData;
  /** Local hub offset relative to chassis center. */
  anchor: Vec3;
  isFront: boolean;
  sideSign: -1 | 1;
  camberRad: number;
  toeRad: number;
}

export interface ModularSwappablePart {
  slot: 'front_bumper' | 'rear_bumper' | 'spoiler' | 'hood';
  variant: ModularKitVariant;
  mesh: MeshData;
  anchor: Vec3;
  detachImpulseN: number;
}

export interface LightEmitterSocket {
  role: 'headlight' | 'taillight' | 'brake' | 'siren';
  localPos: Vec3;
  color: RGB;
}

/**
 * DCC-equivalent modular vehicle rig (PDF 01 & 02):
 * cleanly separates spinning rims/rotors, non-spinning steering calipers,
 * animated suspension linkages, interior cockpit, swappable kit parts,
 * light emitter sockets, LOD0-LOD3 chains, and a simplified collision hull.
 */
export interface ModularVehicleRig {
  vehicleId: string;
  bodyStyle: BodyStyle;
  chassisBody: MeshData;
  /** Separated cabin window quads when built with `separateGlass: true` for transmissive glass pass. */
  windowGlass?: MeshData;
  interiorCockpit: MeshData;
  wheels: readonly [
    ModularWheelAssembly,
    ModularWheelAssembly,
    ModularWheelAssembly,
    ModularWheelAssembly,
  ];
  swappableParts: {
    frontBumper: ModularSwappablePart;
    rearBumper: ModularSwappablePart;
    spoiler: ModularSwappablePart;
    hood: ModularSwappablePart;
  };
  lightEmitters: readonly LightEmitterSocket[];
  lods: LodChain;
  simplifiedCollider: SimplifiedColliderHull;
  liveryUvScale: number;
  windowTint: number;
}

export interface ModularRigBuildOptions {
  primaryColor?: RGB;
  hasStripes?: boolean;
  rimFinish?: RimFinish;
  rimSpokes?: RimSpokeCount;
  kitOverrides?: Partial<NonNullable<VehicleRigSpec['kits']>>;
  /** When true, splits cabin windows into `windowGlass` for separate transmissive rendering. */
  separateGlass?: boolean;
}

function buildWheelParts(
  radius: number,
  width: number,
  rimFinish: RimFinish,
  spokes: RimSpokeCount,
): { tireAndRim: MeshData; brakeRotor: MeshData; brakeCaliper: MeshData; suspensionArm: MeshData } {
  const tireB = createBuilder();
  const rotorB = createBuilder();
  const caliperB = createBuilder();
  const armB = createBuilder();

  const hw = width * 0.5;
  const spokeCount = spokes === 7 || spokes === 10 ? spokes : 5;
  const segs = spokeCount * 8;
  const tread: RGB = [0.16, 0.17, 0.2];
  const treadGroove: RGB = [0.1, 0.11, 0.13];
  const shoulder: RGB = [0.14, 0.15, 0.18];
  const sidewall: RGB = [0.12, 0.13, 0.15];
  const barrel: RGB = [0.15, 0.16, 0.19];
  const rimColors: Record<RimFinish, { lip: RGB; spoke: RGB; dish: RGB }> = {
    alloy: { lip: [0.88, 0.9, 0.94], spoke: [0.78, 0.81, 0.86], dish: [0.22, 0.23, 0.27] },
    chrome: { lip: [0.96, 0.97, 1.0], spoke: [0.92, 0.94, 0.98], dish: [0.35, 0.38, 0.42] },
    gold: { lip: [0.95, 0.82, 0.36], spoke: [0.88, 0.72, 0.28], dish: [0.24, 0.2, 0.14] },
    matte: { lip: [0.26, 0.27, 0.3], spoke: [0.2, 0.21, 0.24], dish: [0.1, 0.11, 0.13] },
  };
  const { lip, spoke } = rimColors[rimFinish];
  const hub: RGB = rimFinish === 'gold' ? [0.16, 0.16, 0.18] : [0.92, 0.62, 0.16];
  const rTread = radius;
  const rShoulder = radius * 0.955;
  const rCrest = radius * 0.81;
  const rimR = radius * 0.66;
  const lipR = radius * 0.57;
  const hubR = radius * 0.17;
  const rotorR = radius * 0.47;

  const xTread = hw * 0.82;
  const xShoulder = hw * 0.98;
  const xCrest = hw * 1.0;
  const xBead = hw * 0.9;
  const xLip = hw * 0.74;
  const xSpoke = hw * 0.77;
  const xRotor = hw * 0.52;
  const xHub = hw * 0.85;

  const ring = (r: number, a: number) => ({ y: Math.cos(a) * r, z: Math.sin(a) * r });
  const unit = (x: number, y: number, z: number) => {
    const l = Math.hypot(x, y, z) || 1;
    return { x: x / l, y: y / l, z: z / l };
  };

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const o0 = ring(rTread, a0);
    const o1 = ring(rTread, a1);
    const s0 = ring(rShoulder, a0);
    const s1 = ring(rShoulder, a1);
    const c0 = ring(rCrest, a0);
    const c1 = ring(rCrest, a1);
    const r0 = ring(rimR, a0);
    const r1 = ring(rimR, a1);
    const l0 = ring(lipR, a0);
    const l1 = ring(lipR, a1);
    const d0 = ring(rotorR, a0);
    const d1 = ring(rotorR, a1);
    const h0 = ring(hubR, a0);
    const h1 = ring(hubR, a1);
    const ny = Math.cos((a0 + a1) * 0.5);
    const nz = Math.sin((a0 + a1) * 0.5);

    tireB.addQuad(
      { x: -xTread, y: o0.y, z: o0.z },
      { x: xTread, y: o0.y, z: o0.z },
      { x: xTread, y: o1.y, z: o1.z },
      { x: -xTread, y: o1.y, z: o1.z },
      { x: 0, y: ny, z: nz },
      i % 2 === 0 ? tread : treadGroove,
      1,
      1,
    );

    // Closed inner rim barrel inside spokes.
    tireB.addQuad(
      { x: xLip, y: l0.y, z: l0.z },
      { x: -xLip, y: l0.y, z: l0.z },
      { x: -xLip, y: l1.y, z: l1.z },
      { x: xLip, y: l1.y, z: l1.z },
      { x: 0, y: -ny, z: -nz },
      barrel,
    );

    const rotCol: RGB = i % 2 === 0 ? [0.6, 0.63, 0.68] : [0.48, 0.51, 0.56];
    for (const side of [1, -1]) {
      const quad3D = (
        target: typeof tireB,
        ax: number, ay: number, az: number,
        bx: number, by: number, bz: number,
        cx: number, cy: number, cz: number,
        dx: number, dy: number, dz: number,
        norm: { x: number; y: number; z: number },
        col: RGB,
      ) => {
        if (side > 0) {
          target.addQuad({ x: ax, y: ay, z: az }, { x: bx, y: by, z: bz }, { x: cx, y: cy, z: cz }, { x: dx, y: dy, z: dz }, norm, col);
        } else {
          target.addQuad({ x: bx, y: by, z: bz }, { x: ax, y: ay, z: az }, { x: dx, y: dy, z: dz }, { x: cx, y: cy, z: cz }, norm, col);
        }
      };
      const quadFlat = (
        target: typeof tireB,
        p0: { y: number; z: number },
        p1: { y: number; z: number },
        q1: { y: number; z: number },
        q0: { y: number; z: number },
        px: number,
        c: RGB,
      ) => {
        const n = { x: side, y: 0, z: 0 };
        if (side > 0) target.addQuad({ x: px, ...q0 }, { x: px, ...p0 }, { x: px, ...p1 }, { x: px, ...q1 }, n, c);
        else target.addQuad({ x: px, ...p0 }, { x: px, ...q0 }, { x: px, ...q1 }, { x: px, ...p1 }, n, c);
      };

      quad3D(
        tireB,
        side * xShoulder, s0.y, s0.z,
        side * xTread, o0.y, o0.z,
        side * xTread, o1.y, o1.z,
        side * xShoulder, s1.y, s1.z,
        unit(side * 0.65, ny * 0.76, nz * 0.76),
        shoulder,
      );
      quad3D(
        tireB,
        side * xCrest, c0.y, c0.z,
        side * xShoulder, s0.y, s0.z,
        side * xShoulder, s1.y, s1.z,
        side * xCrest, c1.y, c1.z,
        unit(side * 0.96, ny * 0.28, nz * 0.28),
        sidewall,
      );
      quad3D(
        tireB,
        side * xBead, r0.y, r0.z,
        side * xCrest, c0.y, c0.z,
        side * xCrest, c1.y, c1.z,
        side * xBead, r1.y, r1.z,
        unit(side * 0.96, -ny * 0.28, -nz * 0.28),
        sidewall,
      );
      quad3D(
        tireB,
        side * xLip, l0.y, l0.z,
        side * xBead, r0.y, r0.z,
        side * xBead, r1.y, r1.z,
        side * xLip, l1.y, l1.z,
        unit(side * 0.78, -ny * 0.62, -nz * 0.62),
        lip,
      );

      if (i % 8 === 0 || i % 8 === 1) {
        quadFlat(tireB, h0, h1, l1, l0, side * xSpoke, spoke);
      }
      const n = { x: side, y: 0, z: 0 };
      const hx = side * xHub;
      if (side > 0) tireB.addTri({ x: hx, y: 0, z: 0 }, { x: hx, ...h1 }, { x: hx, ...h0 }, n, hub);
      else tireB.addTri({ x: hx, y: 0, z: 0 }, { x: hx, ...h0 }, { x: hx, ...h1 }, n, hub);

      // Separated vented brake rotor mesh sitting clearly behind spokes without touching caliper or barrel.
      quadFlat(rotorB, h0, h1, d1, d0, side * xRotor, rotCol);
    }
  }

  // Outer-side brake caliper housing positioned cleanly clear of spokes (xSpoke = 0.77*hw) and rotor face (0.52*hw).
  const calCol: RGB = [0.88, 0.16, 0.14];
  const calDark: RGB = [0.55, 0.09, 0.08];
  caliperB.addSubBox(hw * 0.56, rotorR * 0.68, -rotorR * 0.56, Math.max(0.055, hw * 0.24), rotorR * 0.42, rotorR * 0.42, calCol, calDark);

  // Suspension upper/lower control arm & spring coil strut pointing inward (-X toward chassis centerline).
  const armCol: RGB = [0.22, 0.24, 0.28];
  const coilCol: RGB = [0.92, 0.62, 0.14];
  armB.addSubBox(-0.24, -0.04, 0, 0.44, 0.045, 0.1, armCol, armCol);
  armB.addSubBox(-0.14, 0.18, 0, 0.07, 0.34, 0.07, coilCol, armCol);

  return {
    tireAndRim: tireB.build(),
    brakeRotor: rotorB.build(),
    brakeCaliper: caliperB.build(),
    suspensionArm: armB.build(),
  };
}

function buildKitPart(
  slot: ModularSwappablePart['slot'],
  variant: ModularKitVariant,
  spec: VehicleArchetypeSpec,
  primary: RGB,
): MeshData {
  const b = createBuilder();
  const dark: RGB = [primary[0] * 0.72, primary[1] * 0.72, primary[2] * 0.72];
  const carbon: RGB = [0.09, 0.1, 0.12];
  const alloy: RGB = [0.76, 0.79, 0.84];
  const mat = variant === 'carbon' ? carbon : primary;
  const trim = variant === 'stock' ? dark : carbon;

  const w = spec.halfWidth * 1.92;
  const frontZ = -spec.halfLength;
  const rearZ = spec.halfLength;
  const lowY = -spec.halfHeight * 0.42;

  if (slot === 'front_bumper') {
    if (variant === 'aero' || variant === 'carbon') {
      b.addSubBox(0, lowY, frontZ - 0.08, w + 0.08, 0.06, 0.22, mat, trim);
      b.addSubBox(-w * 0.48, lowY + 0.07, frontZ - 0.05, 0.05, 0.12, 0.18, trim, trim);
      b.addSubBox(w * 0.48, lowY + 0.07, frontZ - 0.05, 0.05, 0.12, 0.18, trim, trim);
    } else if (variant === 'rally') {
      b.addSubBox(0, lowY + 0.05, frontZ - 0.1, w * 0.78, 0.14, 0.14, alloy, trim);
      addLamp(b, LampKind.Head, 0, lowY + 0.18, frontZ - 0.08, 0.9, 0.08, 0.08);
    } else {
      b.addSubBox(0, lowY + 0.02, frontZ - 0.02, w, 0.12, 0.08, mat, trim);
    }
  } else if (slot === 'rear_bumper') {
    if (variant === 'aero' || variant === 'carbon') {
      b.addSubBox(0, lowY, rearZ + 0.06, w, 0.1, 0.14, trim, trim);
      for (const fx of [-0.42, -0.14, 0.14, 0.42]) {
        b.addSubBox(fx, lowY - 0.02, rearZ + 0.09, 0.03, 0.09, 0.12, mat, trim);
      }
    } else if (variant === 'rally') {
      b.addSubBox(-w * 0.36, lowY - 0.03, rearZ + 0.04, 0.28, 0.16, 0.03, trim, trim);
      b.addSubBox(w * 0.36, lowY - 0.03, rearZ + 0.04, 0.28, 0.16, 0.03, trim, trim);
    } else {
      b.addSubBox(0, lowY + 0.02, rearZ + 0.02, w, 0.12, 0.08, mat, trim);
    }
  } else if (slot === 'spoiler') {
    const deckY = spec.halfHeight * 0.46;
    if (variant === 'aero' || variant === 'carbon') {
      b.addSubBox(-w * 0.32, deckY + 0.14, rearZ - 0.18, 0.05, 0.24, 0.16, trim, trim);
      b.addSubBox(w * 0.32, deckY + 0.14, rearZ - 0.18, 0.05, 0.24, 0.16, trim, trim);
      b.addSubBox(0, deckY + 0.27, rearZ - 0.16, w * 0.96, 0.045, 0.3, mat, trim);
    } else if (variant === 'rally') {
      b.addSubBox(-w * 0.34, deckY + 0.24, rearZ - 0.22, 0.06, 0.32, 0.2, mat, trim);
      b.addSubBox(w * 0.34, deckY + 0.24, rearZ - 0.22, 0.06, 0.32, 0.2, mat, trim);
      b.addSubBox(0, deckY + 0.4, rearZ - 0.2, w * 0.92, 0.05, 0.26, mat, trim);
    } else {
      b.addSubBox(0, deckY + 0.04, rearZ - 0.14, w * 0.86, 0.04, 0.14, mat, trim);
    }
  } else if (slot === 'hood') {
    const hoodY = spec.halfHeight * 0.32;
    const hoodZ = -spec.halfLength * 0.56;
    if (variant === 'aero' || variant === 'carbon') {
      b.addSubBox(0, hoodY + 0.02, hoodZ, w * 0.66, 0.04, spec.halfLength * 0.64, mat, trim);
      b.addSubBox(0, hoodY + 0.05, hoodZ - 0.1, 0.42, 0.03, 0.32, trim, trim);
    } else if (variant === 'rally') {
      b.addSubBox(0, hoodY + 0.04, hoodZ, 0.52, 0.07, 0.55, mat, trim);
    } else {
      b.addSubBox(0, hoodY + 0.01, hoodZ, w * 0.64, 0.02, spec.halfLength * 0.6, mat, trim);
    }
  }
  cutWheelHousings(b, wheelHousingsOf(spec.bodyStyle, wheelLayoutOf(spec)));
  return b.build();
}

/**
 * Builds a complete DCC-equivalent `ModularVehicleRig` from a `VehicleArchetypeSpec`,
 * separating chassis, cockpit, 4× articulated wheel+rotor+caliper+suspension corners,
 * swappable aero/rally/carbon kits, light emitters, LOD0..LOD3, and simplified collision hull.
 */
export function buildModularVehicleRig(
  spec: VehicleArchetypeSpec,
  options: ModularRigBuildOptions = {},
): ModularVehicleRig {
  const primary = options.primaryColor ?? spec.primaryColor;
  const rimFinish = options.rimFinish ?? 'alloy';
  const rimSpokes = options.rimSpokes ?? 5;
  const rigSpec = spec.rig;
  const kits = {
    frontBumper: options.kitOverrides?.frontBumper ?? rigSpec?.kits?.frontBumper ?? 'stock',
    rearBumper: options.kitOverrides?.rearBumper ?? rigSpec?.kits?.rearBumper ?? 'stock',
    spoiler: options.kitOverrides?.spoiler ?? rigSpec?.kits?.spoiler ?? 'stock',
    hood: options.kitOverrides?.hood ?? rigSpec?.kits?.hood ?? 'stock',
  };

  const wheelLayout = wheelLayoutOf(spec);

  let chassisBody: MeshData;
  let windowGlass: MeshData | undefined;
  if (options.separateGlass) {
    const split = createVehicleBodyMeshes(
      spec.bodyStyle,
      primary,
      wheelLayout,
      options.hasStripes ?? false,
    );
    chassisBody = split.body;
    windowGlass = split.glass;
  } else {
    chassisBody = createVehicleBodyMesh(
      spec.bodyStyle,
      primary,
      wheelLayout,
      options.hasStripes ?? false,
    );
  }
  const interiorCockpit = createCockpitDashMesh(primary);

  const sharedWheel = buildWheelParts(spec.wheelRadius, spec.wheelWidth, rimFinish, rimSpokes);
  const frontCamber = ((rigSpec?.camberDeg?.front ?? -1.2) * Math.PI) / 180;
  const rearCamber = ((rigSpec?.camberDeg?.rear ?? -0.8) * Math.PI) / 180;
  const frontToe = ((rigSpec?.toeDeg?.front ?? 0.1) * Math.PI) / 180;
  const rearToe = ((rigSpec?.toeDeg?.rear ?? 0.2) * Math.PI) / 180;

  const corners: Array<{ x: number; z: number; isFront: boolean; sideSign: -1 | 1 }> = [
    { x: -wheelLayout.trackX, z: spec.wheelBaseFrontZ, isFront: true, sideSign: -1 },
    { x: wheelLayout.trackX, z: spec.wheelBaseFrontZ, isFront: true, sideSign: 1 },
    { x: -wheelLayout.trackX, z: spec.wheelBaseRearZ, isFront: false, sideSign: -1 },
    { x: wheelLayout.trackX, z: spec.wheelBaseRearZ, isFront: false, sideSign: 1 },
  ];

  const wheels = corners.map((c): ModularWheelAssembly => ({
    tireAndRim: sharedWheel.tireAndRim,
    brakeRotor: sharedWheel.brakeRotor,
    brakeCaliper: sharedWheel.brakeCaliper,
    suspensionArm: sharedWheel.suspensionArm,
    anchor: { x: c.x, y: wheelLayout.centerY, z: c.z },
    isFront: c.isFront,
    sideSign: c.sideSign,
    camberRad: (c.isFront ? frontCamber : rearCamber) * c.sideSign,
    toeRad: (c.isFront ? frontToe : rearToe) * c.sideSign,
  })) as unknown as ModularVehicleRig['wheels'];

  const impulses = rigSpec?.detachableImpulse;
  const swappableParts: ModularVehicleRig['swappableParts'] = {
    frontBumper: {
      slot: 'front_bumper',
      variant: kits.frontBumper,
      mesh: buildKitPart('front_bumper', kits.frontBumper, spec, primary),
      anchor: { x: 0, y: 0, z: -spec.halfLength },
      detachImpulseN: impulses?.frontBumperN ?? 22000,
    },
    rearBumper: {
      slot: 'rear_bumper',
      variant: kits.rearBumper,
      mesh: buildKitPart('rear_bumper', kits.rearBumper, spec, primary),
      anchor: { x: 0, y: 0, z: spec.halfLength },
      detachImpulseN: impulses?.rearBumperN ?? 22000,
    },
    spoiler: {
      slot: 'spoiler',
      variant: kits.spoiler,
      mesh: buildKitPart('spoiler', kits.spoiler, spec, primary),
      anchor: { x: 0, y: spec.halfHeight * 0.45, z: spec.halfLength - 0.2 },
      detachImpulseN: impulses?.spoilerN ?? 16000,
    },
    hood: {
      slot: 'hood',
      variant: kits.hood,
      mesh: buildKitPart('hood', kits.hood, spec, primary),
      anchor: { x: 0, y: spec.halfHeight * 0.32, z: -spec.halfLength * 0.55 },
      detachImpulseN: impulses?.hoodN ?? 28000,
    },
  };

  const lightEmitters: LightEmitterSocket[] = [
    { role: 'headlight', localPos: { x: -spec.halfWidth * 0.68, y: 0.28, z: -spec.halfLength }, color: [1, 0.96, 0.78] },
    { role: 'headlight', localPos: { x: spec.halfWidth * 0.68, y: 0.28, z: -spec.halfLength }, color: [1, 0.96, 0.78] },
    { role: 'taillight', localPos: { x: -spec.halfWidth * 0.66, y: 0.31, z: spec.halfLength }, color: [0.95, 0.14, 0.12] },
    { role: 'taillight', localPos: { x: spec.halfWidth * 0.66, y: 0.31, z: spec.halfLength }, color: [0.95, 0.14, 0.12] },
  ];
  const bar = ROOF_BARS[spec.bodyStyle];
  if (bar) {
    lightEmitters.push(
      { role: 'siren', localPos: { x: -0.34, ...bar }, color: [1, 0.16, 0.14] },
      { role: 'siren', localPos: { x: 0.34, ...bar }, color: [0.16, 0.48, 1] },
    );
  }

  return {
    vehicleId: spec.id,
    bodyStyle: spec.bodyStyle,
    chassisBody,
    ...(windowGlass ? { windowGlass } : {}),
    interiorCockpit,
    wheels,
    swappableParts,
    lightEmitters,
    lods: generateLodChain(chassisBody),
    simplifiedCollider: generateSimplifiedCollider(chassisBody),
    liveryUvScale: rigSpec?.liveryProjection?.uvScale ?? 1,
    windowTint: rigSpec?.liveryProjection?.windowTint ?? 0.35,
  };
}

/**
 * Combines the chassis body plus any active (non-detached) modular kit parts
 * into a single draw mesh when articulated per-part detachment isn't needed.
 */
export function mergeChassisAndKits(
  rig: ModularVehicleRig,
  active: Partial<Record<'frontBumper' | 'rearBumper' | 'spoiler' | 'hood', boolean>> = {
    frontBumper: true,
    rearBumper: true,
    spoiler: true,
    hood: true,
  },
): MeshData {
  const parts: Array<{ mesh: MeshData; offset: Vec3 }> = [{ mesh: rig.chassisBody, offset: { x: 0, y: 0, z: 0 } }];
  if (active.frontBumper !== false) parts.push({ mesh: rig.swappableParts.frontBumper.mesh, offset: { x: 0, y: 0, z: 0 } });
  if (active.rearBumper !== false) parts.push({ mesh: rig.swappableParts.rearBumper.mesh, offset: { x: 0, y: 0, z: 0 } });
  if (active.spoiler !== false) parts.push({ mesh: rig.swappableParts.spoiler.mesh, offset: { x: 0, y: 0, z: 0 } });
  if (active.hood !== false) parts.push({ mesh: rig.swappableParts.hood.mesh, offset: { x: 0, y: 0, z: 0 } });
  return mergeMeshes(parts);
}

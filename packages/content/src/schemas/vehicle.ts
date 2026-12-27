import { z } from 'zod';
import {
  BODY_STYLES,
  CAR_CLASSES,
  ContentFormat,
  DRIVETRAINS,
  MODULAR_KIT_VARIANTS,
  VEHICLE_ROLES,
} from '../kinds';
import { Finite, header, HexColor, Id, NonNegative, Positive, prefabBase, Unit, Vec3 } from './common';

/** Handling and collision numbers, in SI units, as the physics step consumes them. */
export const VehiclePhysics = z.strictObject({
  drivetrain: z.enum(DRIVETRAINS),
  mass: Positive.describe('kg'),
  durability: Positive.describe('damage multiplier; 1 = baseline'),
  engineForce: Positive.describe('N'),
  reverseForce: Positive.describe('N'),
  brakeForce: Positive.describe('N'),
  topSpeedMs: Positive.describe('m/s'),
  maxSteerRad: Positive.max(1.2),
  lateralGrip: Positive,
  driftGrip: Positive,
  policeImmune: z.boolean().optional(),
  /** 0..1: how much of the grip and speed grass takes from other cars this one keeps (off-road tyres). */
  offroadGrip: z.number().min(0).max(1).optional(),
});

/** Body box and wheel placement, in metres. */
export const VehicleDimensions = z.strictObject({
  halfWidth: Positive,
  halfHeight: Positive,
  halfLength: Positive,
  wheelRadius: Positive,
  wheelWidth: Positive,
  wheelTrackX: Positive,
  wheelBaseFrontZ: Finite,
  wheelBaseRearZ: Finite,
});

export const VehicleSuspension = z.strictObject({
  restLength: Positive,
  springStiffness: Positive,
  damperStiffness: Positive,
});

export const VehicleVisual = z.strictObject({
  bodyStyle: z.enum(BODY_STYLES),
  primary: HexColor,
  accent: HexColor,
  livery: Id.optional(),
});

export const VehicleAudio = z.strictObject({
  engine: Id.optional().describe('sound id'),
  horn: Id.optional().describe('sound id'),
});

/** Modular vehicle rig & DCC assembly specification (PDF 01). */
export const VehicleRigSpec = z.strictObject({
  sourceModel: z
    .strictObject({
      format: z.enum(['procedural', 'gltf', 'glb']).default('procedural'),
      uri: z.string().max(240).optional(),
      scale: Positive.default(1),
    })
    .optional(),
  camberDeg: z.strictObject({ front: Finite.default(-1.2), rear: Finite.default(-0.8) }).optional(),
  toeDeg: z.strictObject({ front: Finite.default(0.1), rear: Finite.default(0.2) }).optional(),
  kits: z
    .strictObject({
      frontBumper: z.enum(MODULAR_KIT_VARIANTS).default('stock'),
      rearBumper: z.enum(MODULAR_KIT_VARIANTS).default('stock'),
      spoiler: z.enum(MODULAR_KIT_VARIANTS).default('stock'),
      hood: z.enum(MODULAR_KIT_VARIANTS).default('stock'),
    })
    .optional(),
  lightEmitters: z
    .strictObject({
      headlightOffset: Vec3.optional(),
      taillightOffset: Vec3.optional(),
      sirenMountOffset: Vec3.optional(),
    })
    .optional(),
  detachableImpulse: z
    .strictObject({
      frontBumperN: Positive.default(22000),
      rearBumperN: Positive.default(22000),
      spoilerN: Positive.default(16000),
      hoodN: Positive.default(28000),
    })
    .optional(),
  liveryProjection: z
    .strictObject({
      uvScale: Positive.default(1),
      windowTint: Unit.default(0.35),
    })
    .optional(),
});
export type VehicleRigSpec = z.infer<typeof VehicleRigSpec>;

export const VehiclePrefab = z.strictObject({
  ...header(ContentFormat.Vehicle),
  ...prefabBase,
  tagline: z.string().max(120).optional(),
  /** Position in the garage list; lower comes first, ties sort by id. */
  order: z.number().int().default(100),
  /** Who may drive it: `player` puts it in the garage; the others let a level's population use it. */
  roles: z.array(z.enum(VEHICLE_ROLES)).min(1).default(['player']),
  /** Car class, for class races; every `player` car needs one (the content check says so). */
  class: z.enum(CAR_CLASSES).optional(),
  /** Tuning for AI drivers of this car. */
  ai: z
    .strictObject({
      cruiseSpeedMs: Positive.describe('m/s on an open road').optional(),
      trafficProfile: Id.optional().describe('how it drives in traffic: an id from catalog/traffic, "default" when left out'),
    })
    .optional(),
  physics: VehiclePhysics,
  dimensions: VehicleDimensions,
  suspension: VehicleSuspension,
  visual: VehicleVisual,
  audio: VehicleAudio.optional(),
  rig: VehicleRigSpec.optional(),
  unlock: z.strictObject({ winsRequired: NonNegative.int() }).optional(),
});
export type VehiclePrefab = z.infer<typeof VehiclePrefab>;

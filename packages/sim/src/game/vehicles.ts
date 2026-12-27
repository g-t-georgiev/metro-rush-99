import { BodyStyle, CAR_CLASSES, CarClass, ContentFormat, VehiclePrefab, VehicleRigSpec, VehicleRole } from '@metro/content';
import { GAME_CONTENT } from './content/catalog';
import { DEFAULT_TRAFFIC_PROFILE_ID } from './content/trafficProfiles';

/** A vehicle catalog id, e.g. `kestrel_gt`; valid ids come from `content/catalog/vehicles/`. */
export type VehicleArchetypeId = string;

export type DrivetrainType = 'FWD' | 'RWD' | 'AWD';

/**
 * Flat runtime view of a vehicle catalog entry (`content/catalog/vehicles/*.json`),
 * in the shape the physics, mesh builders and garage consume.
 */
export interface VehicleArchetypeSpec {
  id: VehicleArchetypeId;
  name: string;
  tagline: string;
  bodyStyle: BodyStyle;
  /** Car class for class races; AI-only cars without one count as sport. */
  carClass: CarClass;
  /** Who may drive it: the garage lists `player` cars; the level population picks AI cars by role. */
  roles: readonly VehicleRole[];
  /** Cruising speed on an open road, m/s, for AI drivers. */
  cruiseSpeedMs?: number;
  /** How it drives in traffic: an id from `content/catalog/traffic/`. */
  trafficProfile: string;
  drivetrain: DrivetrainType;
  mass: number;
  durability: number;
  unlockWinsRequired: number;
  engineForce: number;
  reverseForce: number;
  brakeForce: number;
  topSpeedMs: number;
  maxSteerRad: number;
  lateralGrip: number;
  driftGrip: number;
  halfWidth: number;
  halfHeight: number;
  halfLength: number;
  wheelRadius: number;
  wheelWidth: number;
  wheelTrackX: number;
  wheelBaseFrontZ: number;
  wheelBaseRearZ: number;
  suspensionRestLength: number;
  springStiffness: number;
  damperStiffness: number;
  primaryColor: [number, number, number];
  accentColor: string;
  policeImmune?: boolean;
  /** 0..1: how much of grass's lost grip and extra drag this car shrugs off. */
  offroadGrip: number;
  /** Sound id (or cue) of its engine: the vehicle file's `audio.engine`, else the theme's car or heavy engine. */
  engineSound: string;
  /** Optional modular rig, camber/toe, upgrade kit defaults, and detachable zone thresholds. */
  rig?: VehicleRigSpec;
}

/** `#rrggbb` to linear-ish 0..1 RGB, as the mesh builders take it. */
export function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function vehicleSpecFromPrefab(prefab: VehiclePrefab): VehicleArchetypeSpec {
  const { physics, dimensions, suspension, visual } = prefab;
  return {
    id: prefab.id,
    name: prefab.name,
    tagline: prefab.tagline ?? '',
    bodyStyle: visual.bodyStyle,
    carClass: prefab.class ?? 'sport',
    roles: prefab.roles,
    cruiseSpeedMs: prefab.ai?.cruiseSpeedMs,
    trafficProfile: prefab.ai?.trafficProfile ?? DEFAULT_TRAFFIC_PROFILE_ID,
    ...physics,
    policeImmune: physics.policeImmune ?? false,
    offroadGrip: physics.offroadGrip ?? 0,
    unlockWinsRequired: prefab.unlock?.winsRequired ?? 0,
    ...dimensions,
    suspensionRestLength: suspension.restLength,
    springStiffness: suspension.springStiffness,
    damperStiffness: suspension.damperStiffness,
    primaryColor: hexToRgb(visual.primary),
    accentColor: visual.accent,
    engineSound: prefab.audio?.engine ?? (visual.bodyStyle === 'bus' || visual.bodyStyle === 'semi' ? 'engine-heavy' : 'engine'),
    rig: prefab.rig,
  };
}

/** Garage order: each file's `order`, then id. */
export function buildVehicleRoster(prefabs: readonly VehiclePrefab[]): VehicleArchetypeSpec[] {
  return [...prefabs]
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map(vehicleSpecFromPrefab);
}

/** Every vehicle in the catalog: player cars plus the traffic, police and rival variants. */
export const VEHICLE_CATALOG: readonly VehicleArchetypeSpec[] = buildVehicleRoster(GAME_CONTENT.all(ContentFormat.Vehicle));

/** The cars a player can pick in the garage, in garage order. */
export const VEHICLE_ROSTER: readonly VehicleArchetypeSpec[] = VEHICLE_CATALOG.filter((v) => v.roles.includes('player'));

/** Whether it is a police car: only cops drive those, and the player if it is unlocked, so whoever hits one knows what comes. */
export function isPoliceCar(spec: Pick<VehicleArchetypeSpec, 'roles'>): boolean {
  return spec.roles.includes('police');
}

/** Any catalog vehicle by id, AI-only variants included; undefined when unknown. */
export function findVehicleSpec(id: string): VehicleArchetypeSpec | undefined {
  return VEHICLE_CATALOG.find((v) => v.id === id);
}

/** The car the game falls back to for an unknown id. */
export const DEFAULT_VEHICLE_ID: VehicleArchetypeId = 'kestrel_gt';

export function getVehicleArchetype(id: VehicleArchetypeId): VehicleArchetypeSpec {
  return VEHICLE_ROSTER.find((v) => v.id === id) ?? VEHICLE_ROSTER.find((v) => v.id === DEFAULT_VEHICLE_ID) ?? VEHICLE_ROSTER[0];
}

export function isKnownVehicleId(id: string): id is VehicleArchetypeId {
  return VEHICLE_ROSTER.some((v) => v.id === id);
}

/** What each class is called in menus. */
export const CAR_CLASS_LABELS: Readonly<Record<CarClass, string>> = {
  compact: 'Compact',
  sport: 'Sport',
  heavy: 'Heavy',
  special: 'Special',
};

/** Classes in garage order. */
export const CAR_CLASS_ORDER: readonly CarClass[] = CAR_CLASSES;

/** The garage cars of one class, in garage order. */
export function rosterOfClass(carClass: CarClass): VehicleArchetypeSpec[] {
  return VEHICLE_ROSTER.filter((v) => v.carClass === carClass);
}

/** Whether `vehicleId` may enter a race for `carClass` (any car may enter an open race). */
export function vehicleFitsClass(vehicleId: string, carClass: CarClass | undefined): boolean {
  if (!carClass) return true;
  return findVehicleSpec(vehicleId)?.carClass === carClass;
}

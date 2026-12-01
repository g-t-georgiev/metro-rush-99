export type VehicleArchetypeId =
  | 'buggy98'
  | 'kestrel_gt'
  | 'apex_roadster'
  | 'metro_bus'
  | 'interceptor_gt'
  | 'hauler_c120';

export type DrivetrainType = 'FWD' | 'RWD' | 'AWD';

export interface VehicleArchetypeSpec {
  id: VehicleArchetypeId;
  name: string;
  tagline: string;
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
}

export const VEHICLE_ROSTER: readonly VehicleArchetypeSpec[] = [
  {
    id: 'buggy98',
    name: "Buggy '98",
    tagline: 'Nimble FWD compact hatch. Tight alley turning & forgiving bounce.',
    drivetrain: 'FWD',
    mass: 1080,
    durability: 1.0,
    unlockWinsRequired: 0,
    engineForce: 15200,
    reverseForce: 9200,
    brakeForce: 21000,
    topSpeedMs: 44, // ~158 km/h
    maxSteerRad: 0.62,
    lateralGrip: 12.4,
    driftGrip: 4.2,
    halfWidth: 0.86,
    halfHeight: 0.44,
    halfLength: 1.75,
    wheelRadius: 0.34,
    wheelWidth: 0.27,
    wheelTrackX: 0.78,
    wheelBaseFrontZ: -1.08,
    wheelBaseRearZ: 1.08,
    suspensionRestLength: 0.44,
    springStiffness: 36000,
    damperStiffness: 4600,
    primaryColor: [0.95, 0.76, 0.12],
    accentColor: '#facc15',
  },
  {
    id: 'kestrel_gt',
    name: 'Kestrel GT',
    tagline: '1999 RWD muscle coupe. Balanced drift control & twin racing stripes.',
    drivetrain: 'RWD',
    mass: 1420,
    durability: 1.15,
    unlockWinsRequired: 0,
    engineForce: 18600,
    reverseForce: 10200,
    brakeForce: 24500,
    topSpeedMs: 55, // ~198 km/h
    maxSteerRad: 0.56,
    lateralGrip: 11.2,
    driftGrip: 3.1,
    halfWidth: 0.96,
    halfHeight: 0.44,
    halfLength: 2.15,
    wheelRadius: 0.36,
    wheelWidth: 0.3,
    wheelTrackX: 0.87,
    wheelBaseFrontZ: -1.32,
    wheelBaseRearZ: 1.32,
    suspensionRestLength: 0.44,
    springStiffness: 43000,
    damperStiffness: 5300,
    primaryColor: [0.92, 0.22, 0.14],
    accentColor: '#ef4444',
  },
  {
    id: 'apex_roadster',
    name: 'Apex Roadster',
    tagline: 'Featherweight RWD trackster. Blistering speed, fragile bodywork.',
    drivetrain: 'RWD',
    mass: 950,
    durability: 0.72,
    unlockWinsRequired: 0,
    engineForce: 17800,
    reverseForce: 9600,
    brakeForce: 24000,
    topSpeedMs: 63, // ~227 km/h
    maxSteerRad: 0.54,
    lateralGrip: 12.0,
    driftGrip: 2.8,
    halfWidth: 0.95,
    halfHeight: 0.38,
    halfLength: 2.05,
    wheelRadius: 0.35,
    wheelWidth: 0.32,
    wheelTrackX: 0.86,
    wheelBaseFrontZ: -1.26,
    wheelBaseRearZ: 1.24,
    suspensionRestLength: 0.38,
    springStiffness: 38000,
    damperStiffness: 4900,
    primaryColor: [0.12, 0.62, 0.95],
    accentColor: '#38bdf8',
  },
  {
    id: 'metro_bus',
    name: 'Metro Titan Bus',
    tagline: 'Heavy transit coach. Plows sedans aside without losing momentum.',
    drivetrain: 'RWD',
    mass: 7800,
    durability: 2.5,
    unlockWinsRequired: 1,
    engineForce: 62000,
    reverseForce: 32000,
    brakeForce: 85000,
    topSpeedMs: 36, // ~130 km/h
    maxSteerRad: 0.46,
    lateralGrip: 9.4,
    driftGrip: 4.5,
    halfWidth: 1.3,
    halfHeight: 0.85,
    halfLength: 4.55,
    wheelRadius: 0.52,
    wheelWidth: 0.38,
    wheelTrackX: 1.16,
    wheelBaseFrontZ: -2.75,
    wheelBaseRearZ: 2.75,
    suspensionRestLength: 0.54,
    springStiffness: 195000,
    damperStiffness: 24000,
    primaryColor: [0.18, 0.54, 0.42],
    accentColor: '#10b981',
  },
  {
    id: 'interceptor_gt',
    name: 'Interceptor GT',
    tagline: 'AWD city patrol cruiser. High grip — traffic & cruisers give way.',
    drivetrain: 'AWD',
    mass: 1680,
    durability: 1.45,
    unlockWinsRequired: 2,
    engineForce: 23500,
    reverseForce: 12000,
    brakeForce: 29000,
    topSpeedMs: 58, // ~209 km/h
    maxSteerRad: 0.57,
    lateralGrip: 13.0,
    driftGrip: 3.8,
    halfWidth: 0.98,
    halfHeight: 0.46,
    halfLength: 2.22,
    wheelRadius: 0.37,
    wheelWidth: 0.31,
    wheelTrackX: 0.89,
    wheelBaseFrontZ: -1.36,
    wheelBaseRearZ: 1.36,
    suspensionRestLength: 0.45,
    springStiffness: 51000,
    damperStiffness: 6200,
    primaryColor: [0.14, 0.16, 0.22],
    accentColor: '#60a5fa',
    policeImmune: true,
  },
  {
    id: 'hauler_c120',
    name: 'Hauler C120',
    tagline: '9.2-ton heavy semi tractor. Unstoppable momentum & armor.',
    drivetrain: 'RWD',
    mass: 9200,
    durability: 3.0,
    unlockWinsRequired: 3,
    engineForce: 78000,
    reverseForce: 38000,
    brakeForce: 96000,
    topSpeedMs: 40, // ~144 km/h
    maxSteerRad: 0.48,
    lateralGrip: 9.8,
    driftGrip: 4.1,
    halfWidth: 1.32,
    halfHeight: 0.85,
    halfLength: 3.45,
    wheelRadius: 0.54,
    wheelWidth: 0.42,
    wheelTrackX: 1.18,
    wheelBaseFrontZ: -2.15,
    wheelBaseRearZ: 2.05,
    suspensionRestLength: 0.55,
    springStiffness: 235000,
    damperStiffness: 29000,
    primaryColor: [0.76, 0.16, 0.22],
    accentColor: '#fb7185',
  },
];

export function getVehicleArchetype(id: VehicleArchetypeId): VehicleArchetypeSpec {
  return VEHICLE_ROSTER.find((v) => v.id === id) ?? VEHICLE_ROSTER[1];
}

export function isKnownVehicleId(id: string): id is VehicleArchetypeId {
  return VEHICLE_ROSTER.some((v) => v.id === id);
}

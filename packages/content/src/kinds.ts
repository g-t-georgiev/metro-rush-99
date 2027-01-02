/**
 * Closed sets of names that content files use. Each is a plain `as const`
 * object rather than a TypeScript `enum`, so the string values round-trip
 * through JSON unchanged and feed the zod schemas directly.
 *
 * Adding a value here is a format change: every `switch` over the type must
 * handle it (the compiler enforces that through `satisfies Record<…>` tables).
 */

type ValueOf<T> = T[keyof T];

function valuesOf<T extends Record<string, string>>(table: T): [ValueOf<T>, ...ValueOf<T>[]] {
  return Object.values(table) as [ValueOf<T>, ...ValueOf<T>[]];
}

/** What a placed or spawned thing is. Each kind maps to one entry in the game's kind registry. */
export const EntityKind = {
  Road: 'road',
  Intersection: 'intersection',
  Building: 'building',
  Landmark: 'landmark',
  Prop: 'prop',
  Ramp: 'ramp',
  Bridge: 'bridge',
  Drawbridge: 'drawbridge',
  /** A north-south channel of water; quay walls line it except where bridges cross. */
  River: 'river',
  /** A paved or planted ground area: sidewalk, plaza or grass. */
  Ground: 'ground',
  /** An elevated rail loop with its pillars and an animated train. */
  Transit: 'transit',
  Vehicle: 'vehicle',
  Pedestrian: 'pedestrian',
  Marker: 'marker',
  Zone: 'zone',
} as const;
export type EntityKind = ValueOf<typeof EntityKind>;
export const ENTITY_KINDS = valuesOf(EntityKind);

/** Which brain drives a vehicle. */
export const VehicleRole = {
  Player: 'player',
  Traffic: 'traffic',
  Rival: 'rival',
  Police: 'police',
} as const;
export type VehicleRole = ValueOf<typeof VehicleRole>;
export const VEHICLE_ROLES = valuesOf(VehicleRole);

/** Silhouette the procedural car mesh builder draws; one builder per value. */
export const BodyStyle = {
  Hatch: 'hatch',
  Coupe: 'coupe',
  Luxury: 'luxury',
  Pickup: 'pickup',
  Roadster: 'roadster',
  Bus: 'bus',
  Cruiser: 'cruiser',
  Semi: 'semi',
  Fastback: 'fastback',
  Racer: 'racer',
  Wagon: 'wagon',
  Rally: 'rally',
  Van: 'van',
  Dune: 'dune',
  PoliceTruck: 'police-truck',
  PoliceCoupe: 'police-coupe',
} as const;
export type BodyStyle = ValueOf<typeof BodyStyle>;
export const BODY_STYLES = valuesOf(BodyStyle);

/** Car class: who a class race is open to. */
export const CarClass = {
  Compact: 'compact',
  Sport: 'sport',
  Heavy: 'heavy',
  Special: 'special',
} as const;
export type CarClass = ValueOf<typeof CarClass>;
export const CAR_CLASSES = valuesOf(CarClass);

export const Drivetrain = {
  FWD: 'FWD',
  RWD: 'RWD',
  AWD: 'AWD',
} as const;
export type Drivetrain = ValueOf<typeof Drivetrain>;
export const DRIVETRAINS = valuesOf(Drivetrain);

export const PedestrianBehavior = {
  Walker: 'walker',
  Jogger: 'jogger',
  Idler: 'idler',
  Crowd: 'crowd',
} as const;
export type PedestrianBehavior = ValueOf<typeof PedestrianBehavior>;
export const PEDESTRIAN_BEHAVIORS = valuesOf(PedestrianBehavior);

export const PedestrianBuild = {
  Slim: 'slim',
  Average: 'average',
  Broad: 'broad',
} as const;
export type PedestrianBuild = ValueOf<typeof PedestrianBuild>;
export const PEDESTRIAN_BUILDS = valuesOf(PedestrianBuild);

/** Facade and surface materials; a theme gives each its colours and texture generator. */
export const Material = {
  Limestone: 'limestone',
  Brick: 'brick',
  Glass: 'glass',
  Concrete: 'concrete',
  Steel: 'steel',
  Asphalt: 'asphalt',
  Grass: 'grass',
  Water: 'water',
  /** Square paving slabs: sidewalks, plazas, the fountain rim. */
  Paving: 'paving',
  /** Yellow-and-black warning stripes: ramps and barriers. */
  Hazard: 'hazard',
} as const;
export type Material = ValueOf<typeof Material>;
export const MATERIALS = valuesOf(Material);

export const MissionKind = {
  Cruise: 'cruise',
  Blitz: 'blitz',
  Checkpoint: 'checkpoint',
  Circuit: 'circuit',
  Rampage: 'rampage',
  /** Drive the cargo through every stop before it is shaken to pieces. */
  Delivery: 'delivery',
  /** Start with the police on your tail; lose them and lie low. */
  Escape: 'escape',
  /** Keep out of the police's sight, who look for you, until the hiding clock is full. */
  Hide: 'hide',
  /** Jumps and drifts score points; reach the target score. */
  Stunt: 'stunt',
  /** Follow a car to where it is going, close enough not to lose it, far enough not to be seen. */
  Tail: 'tail',
  /** Several steps, one after the other, each written as blocks. */
  Steps: 'steps',
} as const;
export type MissionKind = ValueOf<typeof MissionKind>;
export const MISSION_KINDS = valuesOf(MissionKind);

/** From the easiest up. Each has a file in `content/catalog/difficulty/`. */
export const DifficultyTier = {
  Easy: 'easy',
  Normal: 'normal',
  Hard: 'hard',
} as const;
export type DifficultyTier = ValueOf<typeof DifficultyTier>;
export const DIFFICULTY_TIERS = valuesOf(DifficultyTier);

export const TimeOfDay = { Morning: 'morning', Noon: 'noon', Evening: 'evening', Night: 'night' } as const;
export type TimeOfDay = ValueOf<typeof TimeOfDay>;
export const TIMES_OF_DAY = valuesOf(TimeOfDay);
/** What a new player starts on. */
export const DEFAULT_DIFFICULTY: DifficultyTier = DifficultyTier.Normal;

/** What a ground area is paved or planted with; it sets the drive surface and the minimap colour. */
export const GroundSurface = {
  Sidewalk: 'sidewalk',
  Plaza: 'plaza',
  Grass: 'grass',
} as const;
export type GroundSurface = ValueOf<typeof GroundSurface>;
export const GROUND_SURFACES = valuesOf(GroundSurface);

/** Procedural texture generators a theme can pick for a material; each paints from the look's colours. */
export const TextureGenerator = {
  /** Window grid: base wall, accent frames, detail dark windows, highlight lit windows. */
  Facade: 'facade',
  /** Road asphalt noise around base, accent centre stripes, highlight shoulder lines. */
  Road: 'road',
  /** Paving slabs: base noise, accent joints. */
  Paving: 'paving',
  /** Diagonal stripes: base, accent stripes, highlight border. */
  Hazard: 'hazard',
  /** Concrete noise with a two-band curb: accent and highlight bands. */
  Concrete: 'concrete',
  /** Grass noise around base. */
  Grass: 'grass',
  /** Water ripples: base, accent crests, detail troughs. */
  Water: 'water',
  /** Steel planking: base, accent seams, highlight edge stripes. */
  SteelDeck: 'steel-deck',
} as const;
export type TextureGenerator = ValueOf<typeof TextureGenerator>;
export const TEXTURE_GENERATORS = valuesOf(TextureGenerator);

/** Trigger volumes a level can mark out. */
export const ZoneKind = {
  PolicePatrol: 'police-patrol',
  NoSpawn: 'no-spawn',
  PedestrianCrowd: 'pedestrian-crowd',
} as const;
export type ZoneKind = ValueOf<typeof ZoneKind>;
export const ZONE_KINDS = valuesOf(ZoneKind);

/** Mixer channel a sound plays on. */
export const SoundBus = {
  Engines: 'engines',
  Sfx: 'sfx',
  Sirens: 'sirens',
  Ui: 'ui',
  Music: 'music',
  Voice: 'voice',
} as const;
export type SoundBus = ValueOf<typeof SoundBus>;
export const SOUND_BUSES = valuesOf(SoundBus);

/** Musical scales a radio station can be in, as semitones above the root. */
export const MUSIC_SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  'pentatonic-minor': [0, 3, 5, 7, 10],
  'pentatonic-major': [0, 2, 4, 7, 9],
} as const satisfies Record<string, readonly number[]>;
export type MusicScale = keyof typeof MUSIC_SCALES;
export const MUSIC_SCALE_NAMES = Object.keys(MUSIC_SCALES) as MusicScale[];

/** The kinds of driver that have road rules of their own (`content/catalog/driving/`): `off-duty` is a cop who gave up a chase, `hunt` one who looks for a player who hides, `racer` a street racer, `rival` one in a race, `tail` the car to follow in a mission. */
export const DRIVER_KINDS = ['traffic', 'patrol', 'off-duty', 'chase', 'hunt', 'racer', 'rival', 'tail'] as const;
export type DriverKind = (typeof DRIVER_KINDS)[number];

/** The `format` tag every content file starts with; it selects the schema. */
export const ContentFormat = {
  Vehicle: 'metro-rush/vehicle',
  Pedestrian: 'metro-rush/pedestrian',
  Structure: 'metro-rush/structure',
  Level: 'metro-rush/level',
  Theme: 'metro-rush/theme',
  Sound: 'metro-rush/sound',
  Station: 'metro-rush/station',
  TrafficProfile: 'metro-rush/traffic-profile',
  DrivingRules: 'metro-rush/driving-rules',
  PoliceTuning: 'metro-rush/police-tuning',
  Difficulty: 'metro-rush/difficulty',
  RacerTuning: 'metro-rush/racer-tuning',
  RacerCharacter: 'metro-rush/racer-character',
  DriverMood: 'metro-rush/driver-mood',
  PeopleTuning: 'metro-rush/people-tuning',
  MissionRules: 'metro-rush/mission-rules',
  StreetRules: 'metro-rush/street-rules',
  CarLamps: 'metro-rush/car-lamps',
  MessageTimes: 'metro-rush/message-times',
  GateLook: 'metro-rush/gate-look',
  DrawDistance: 'metro-rush/draw-distance',
  HudTuning: 'metro-rush/hud-tuning',
  CatchUp: 'metro-rush/catch-up',
  CityStore: 'metro-rush/city-store',
  Mixer: 'metro-rush/mixer',
  Sharpness: 'metro-rush/sharpness',
  Vibration: 'metro-rush/vibration',
  TouchButtons: 'metro-rush/touch-buttons',
  BoostLook: 'metro-rush/boost-look',
  RoadSpray: 'metro-rush/road-spray',
  SmokeLook: 'metro-rush/smoke-look',
  Slipstream: 'metro-rush/slipstream',
  DamageHandling: 'metro-rush/damage-handling',
  RaceChoices: 'metro-rush/race-choices',
  Announcer: 'metro-rush/announcer',
  ReplayRules: 'metro-rush/replay-rules',
  PoliceRadio: 'metro-rush/police-radio',
} as const;
export type ContentFormat = ValueOf<typeof ContentFormat>;
export const CONTENT_FORMATS = valuesOf(ContentFormat);

/**
 * What the police talk about over the radio: a chase begins, a car or a special one is sent, one was hit or wrecked, a roadblock is set up
 * (maybe on a street the player got away by before), nobody sees the player, somebody does again, they gave up, somebody reports one who hides,
 * and what the helicopter does.
 */
export const RADIO_KINDS = ['seen', 'sent', 'special', 'cut-off', 'stuck', 'hit', 'wrecked', 'block', 'block-known', 'lost', 'found', 'gave-up', 'tip', 'air', 'air-lost', 'air-found', 'air-home', 'operator', 'full'] as const;
export type RadioKind = (typeof RADIO_KINDS)[number];

/** Moments the announcer has lines for. */
export const ANNOUNCER_MOMENTS = [
  'start',
  'lead',
  'lead-lost',
  'last-lap',
  'last-gate',
  'time-short',
  'step-done',
  'won',
  'new-best',
  'beaten',
  'time-up',
  'wrecked',
  'busted',
  'failed',
  'street-race',
  'street-won',
  'street-lost',
  'chase',
  'escaped',
  'crash',
  'jump',
] as const;
export type AnnouncerMoment = (typeof ANNOUNCER_MOMENTS)[number];

/** What the weather can be. */
export const WEATHERS = ['clear', 'cloudy', 'rain', 'snow'] as const;
export type Weather = (typeof WEATHERS)[number];

/**
 * Runtime-behavior asset taxonomy (PDF 01): assets grouped by how they behave
 * at runtime (streaming speed, physics interactions, and customization slots).
 */
export const AssetDomain = {
  VehiclesModular: 'vehicles-modular',
  TracksSplines: 'tracks-splines',
  EnvironmentProps: 'environment-props',
  MaterialsPbr: 'materials-pbr',
  PhysicsCollisionAi: 'physics-collision-ai',
  AudioVfxUi: 'audio-vfx-ui',
} as const;
export type AssetDomain = ValueOf<typeof AssetDomain>;
export const ASSET_DOMAINS = valuesOf(AssetDomain);

/**
 * Surface material tags carried by road triangles, kerbs, barriers, and terrain
 * patches; routed simultaneously into physics grip, Web Audio layers, and VFX.
 */
export const SurfaceMaterialID = {
  DryAsphalt: 'dry_asphalt',
  WetTarmac: 'wet_tarmac',
  Gravel: 'gravel',
  Sand: 'sand',
  Grass: 'grass',
  RumbleStrip: 'rumble_strip',
  MetalGuardrail: 'metal_guardrail',
  Concrete: 'concrete',
  Water: 'water',
} as const;
export type SurfaceMaterialID = ValueOf<typeof SurfaceMaterialID>;
export const SURFACE_MATERIAL_IDS = valuesOf(SurfaceMaterialID);

/** Modular vehicle rig mesh slots that rotate, flex, steer, detach, or swap independently. */
export const ModularPartSlot = {
  ChassisBody: 'chassis_body',
  InteriorCockpit: 'interior_cockpit',
  WheelRim: 'wheel_rim',
  Tire: 'tire',
  BrakeRotor: 'brake_rotor',
  BrakeCaliper: 'brake_caliper',
  SuspensionArm: 'suspension_arm',
  FrontBumper: 'front_bumper',
  RearBumper: 'rear_bumper',
  Spoiler: 'spoiler',
  Hood: 'hood',
} as const;
export type ModularPartSlot = ValueOf<typeof ModularPartSlot>;
export const MODULAR_PART_SLOTS = valuesOf(ModularPartSlot);

/** Upgrade/customization variants supported by procedural & glTF modular vehicle kits. */
export const ModularKitVariant = {
  Stock: 'stock',
  Aero: 'aero',
  Rally: 'rally',
  Carbon: 'carbon',
} as const;
export type ModularKitVariant = ValueOf<typeof ModularKitVariant>;
export const MODULAR_KIT_VARIANTS = valuesOf(ModularKitVariant);

/** Standard 4-tier Level-of-Detail mesh chain produced by the cook pipeline. */
export const LodTier = {
  Lod0: 'lod0',
  Lod1: 'lod1',
  Lod2: 'lod2',
  Lod3: 'lod3',
} as const;
export type LodTier = ValueOf<typeof LodTier>;
export const LOD_TIERS = valuesOf(LodTier);


import {
  AssetDomain,
  LodTier,
  ModularPartSlot,
  SurfaceMaterialID,
} from './kinds';

/**
 * Runtime behavior descriptor for each of the 6 racing-game asset domains (PDF 01).
 */
export interface AssetDomainDescriptor {
  domain: AssetDomain;
  label: string;
  externalSources: readonly string[];
  runtimeBehavior: string;
  cookOutputs: readonly string[];
}

export const ASSET_TAXONOMY: Record<AssetDomain, AssetDomainDescriptor> = {
  [AssetDomain.VehiclesModular]: {
    domain: AssetDomain.VehiclesModular,
    label: 'Vehicles & Modular Parts',
    externalSources: ['Blender / Maya / 3ds Max (glTF 2.0 / GLB)', 'Manufacturer CAD / Proportions'],
    runtimeBehavior: 'Separated sub-meshes that spin, steer, flex, detach, or deform independently on a unified rig.',
    cookOutputs: ['chassis_body', 'interior_cockpit', 'wheels_rotors_calipers', 'suspension_links', 'swappable_kit_parts', 'lod0_3'],
  },
  [AssetDomain.TracksSplines]: {
    domain: AssetDomain.TracksSplines,
    label: 'Tracks, Road Networks & Splines',
    externalSources: ['Houdini Procedural Spline Sweeps', 'LiDAR / DEM Elevation Scans', 'OpenStreetMap Networks'],
    runtimeBehavior: 'Interconnected spline graphs & closed circuit ribbons with banking, kerbs, guardrails, and terrain skirts.',
    cookOutputs: ['road_deck_sweeps', 'banking_profiles', 'kerb_strips', 'guardrail_colliders', 'terrain_skirts'],
  },
  [AssetDomain.EnvironmentProps]: {
    domain: AssetDomain.EnvironmentProps,
    label: 'Environment, Props & Foliage',
    externalSources: ['Blender / Maya / 3ds Max', 'ZBrush Terrain & Wear', 'Photogrammetry Landmarks'],
    runtimeBehavior: 'Buildings, landmarks, destructible street furniture, trees, and skyline vistas grouped by streaming cell.',
    cookOutputs: ['sector_tiles', 'hlod_clusters', 'destructible_prop_pools', 'horizon_skylines'],
  },
  [AssetDomain.MaterialsPbr]: {
    domain: AssetDomain.MaterialsPbr,
    label: 'Materials, Shaders & Textures',
    externalSources: ['Adobe Substance 3D', 'Photoshop Decals & Liveries'],
    runtimeBehavior: 'PBR channel maps (albedo, normal, ORM) paired with clearcoat car paint, wet/mud/snow layers, and livery UV projections.',
    cookOutputs: ['albedo_rgba', 'normal_tangent', 'orm_ao_rough_metal', 'clearcoat_wear_masks', 'livery_atlases'],
  },
  [AssetDomain.PhysicsCollisionAi]: {
    domain: AssetDomain.PhysicsCollisionAi,
    label: 'Physics, Collision & AI Data',
    externalSources: ['Convex Hull Proxies', 'Spline Curvature & Braking Solvers'],
    runtimeBehavior: 'Simplified collision volumes, per-triangle surface tags, AI racing ribbons, and deformation thresholds.',
    cookOutputs: ['convex_chassis_hulls', 'surface_material_maps', 'ai_racing_lines', 'damage_break_defs'],
  },
  [AssetDomain.AudioVfxUi]: {
    domain: AssetDomain.AudioVfxUi,
    label: 'Audio, VFX & UI',
    externalSources: ['Multi-RPM Dyno Stems / Synth Banks', 'Particle Sprite & Camera Rigs'],
    runtimeBehavior: 'Telemetry-driven engine/exhaust/tire audio graphs, surface particle systems, broadcast camera rigs, and garage/HUD assets.',
    cookOutputs: ['rpm_load_sound_banks', 'surface_tire_layers', 'particle_emitters', 'camera_rig_presets'],
  },
};

/** Physical, audio, and VFX parameters associated with each SurfaceMaterialID. */
export interface SurfaceMaterialSpec {
  id: SurfaceMaterialID;
  label: string;
  /** Tire grip multiplier relative to dry asphalt (1.0). */
  gripMultiplier: number;
  /** Longitudinal rolling drag factor. */
  rollingResistance: number;
  /** High-frequency vertical bump amplitude (m) for kerbs/gravel. */
  bumpAmplitudeM: number;
  /** Audio bank routing category. */
  audioLayer: 'asphalt' | 'wet' | 'gravel' | 'sand' | 'grass' | 'kerb' | 'metal' | 'water';
  /** Particle VFX family emitted under slip or scrape. */
  vfxLayer: 'tire_smoke' | 'water_spray' | 'dirt_plume' | 'sand_plume' | 'grass_clods' | 'sparks' | 'none';
}

export const SURFACE_MATERIAL_SPECS: Record<SurfaceMaterialID, SurfaceMaterialSpec> = {
  [SurfaceMaterialID.DryAsphalt]: {
    id: SurfaceMaterialID.DryAsphalt,
    label: 'Dry Asphalt',
    gripMultiplier: 1.0,
    rollingResistance: 0.012,
    bumpAmplitudeM: 0.002,
    audioLayer: 'asphalt',
    vfxLayer: 'tire_smoke',
  },
  [SurfaceMaterialID.WetTarmac]: {
    id: SurfaceMaterialID.WetTarmac,
    label: 'Wet Tarmac',
    gripMultiplier: 0.78,
    rollingResistance: 0.02,
    bumpAmplitudeM: 0.002,
    audioLayer: 'wet',
    vfxLayer: 'water_spray',
  },
  [SurfaceMaterialID.Gravel]: {
    id: SurfaceMaterialID.Gravel,
    label: 'Gravel',
    gripMultiplier: 0.64,
    rollingResistance: 0.055,
    bumpAmplitudeM: 0.024,
    audioLayer: 'gravel',
    vfxLayer: 'dirt_plume',
  },
  [SurfaceMaterialID.Sand]: {
    id: SurfaceMaterialID.Sand,
    label: 'Sand',
    gripMultiplier: 0.52,
    rollingResistance: 0.085,
    bumpAmplitudeM: 0.018,
    audioLayer: 'sand',
    vfxLayer: 'sand_plume',
  },
  [SurfaceMaterialID.Grass]: {
    id: SurfaceMaterialID.Grass,
    label: 'Grass',
    gripMultiplier: 0.58,
    rollingResistance: 0.065,
    bumpAmplitudeM: 0.02,
    audioLayer: 'grass',
    vfxLayer: 'grass_clods',
  },
  [SurfaceMaterialID.RumbleStrip]: {
    id: SurfaceMaterialID.RumbleStrip,
    label: 'Kerb / Rumble Strip',
    gripMultiplier: 0.92,
    rollingResistance: 0.022,
    bumpAmplitudeM: 0.038,
    audioLayer: 'kerb',
    vfxLayer: 'tire_smoke',
  },
  [SurfaceMaterialID.MetalGuardrail]: {
    id: SurfaceMaterialID.MetalGuardrail,
    label: 'Metal Guardrail',
    gripMultiplier: 0.35,
    rollingResistance: 0.1,
    bumpAmplitudeM: 0.01,
    audioLayer: 'metal',
    vfxLayer: 'sparks',
  },
  [SurfaceMaterialID.Concrete]: {
    id: SurfaceMaterialID.Concrete,
    label: 'Concrete / Sidewalk',
    gripMultiplier: 0.96,
    rollingResistance: 0.015,
    bumpAmplitudeM: 0.005,
    audioLayer: 'asphalt',
    vfxLayer: 'tire_smoke',
  },
  [SurfaceMaterialID.Water]: {
    id: SurfaceMaterialID.Water,
    label: 'Standing Water',
    gripMultiplier: 0.3,
    rollingResistance: 0.18,
    bumpAmplitudeM: 0.01,
    audioLayer: 'water',
    vfxLayer: 'water_spray',
  },
};

/** Standardized DCC bone/node names recognized by the glTF importer and procedural rig builder. */
export const DCC_VEHICLE_NODE_NAMES: Record<ModularPartSlot, readonly string[]> = {
  [ModularPartSlot.ChassisBody]: ['chassis_body', 'body', 'chassis'],
  [ModularPartSlot.InteriorCockpit]: ['interior_cockpit', 'cockpit', 'interior'],
  [ModularPartSlot.WheelRim]: ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'],
  [ModularPartSlot.Tire]: ['tire_fl', 'tire_fr', 'tire_rl', 'tire_rr'],
  [ModularPartSlot.BrakeRotor]: ['rotor_fl', 'rotor_fr', 'rotor_rl', 'rotor_rr'],
  [ModularPartSlot.BrakeCaliper]: ['caliper_fl', 'caliper_fr', 'caliper_rl', 'caliper_rr'],
  [ModularPartSlot.SuspensionArm]: ['susp_fl', 'susp_fr', 'susp_rl', 'susp_rr'],
  [ModularPartSlot.FrontBumper]: ['bumper_front', 'front_bumper'],
  [ModularPartSlot.RearBumper]: ['bumper_rear', 'rear_bumper'],
  [ModularPartSlot.Spoiler]: ['spoiler', 'rear_wing'],
  [ModularPartSlot.Hood]: ['hood', 'bonnet'],
};

/** Target triangle reduction ratios per LOD tier during asset cooking. */
export const LOD_TRIANGLE_RATIOS: Record<LodTier, number> = {
  [LodTier.Lod0]: 1.0,
  [LodTier.Lod1]: 0.6,
  [LodTier.Lod2]: 0.3,
  [LodTier.Lod3]: 0.14,
};

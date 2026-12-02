import {
  ContentCatalog,
  ContentFormat,
  createRng,
  Level,
  pickOne,
  pickWeighted,
  PedestrianPrefab,
  sampleRange,
} from '@metro/content';
import { buildVehicleRoster, VehicleArchetypeSpec } from '../vehicles';

/** The level the game loads until level select arrives (roadmap PR 1.6). */
export const DEFAULT_LEVEL_ID = 'midtown';

/** Shirt colour for a `palette:` ref until themes resolve them (roadmap PR 1.6). */
const FALLBACK_SHIRT = '#8a8f99';

export interface TrafficSpawn {
  spec: VehicleArchetypeSpec;
  cruiseSpeedMs: number;
}

export interface RivalSpawn {
  name: string;
  spec: VehicleArchetypeSpec;
  speedMs: number;
}

export interface PedestrianLook {
  /** `#rrggbb`; one mesh is built per distinct shirt. */
  shirt: string;
  speedMs: number;
}

export interface WalkerSpawn extends PedestrianLook {
  /** Sidewalk segment to pace: `[ax, az, bx, bz]`. */
  path: readonly [number, number, number, number];
}

/**
 * A level's population with every random choice made: which variant each
 * traffic car is, each walker's shirt and pace. The level's `seed` drives the
 * choices, so the same level file always fills the city the same way.
 */
export interface ResolvedPopulation {
  traffic: TrafficSpawn[];
  police: VehicleArchetypeSpec[];
  rivals: RivalSpawn[];
  walkers: WalkerSpawn[];
  crossers: PedestrianLook[];
}

/** Default cruise speed for a traffic car whose file gives none, m/s. */
const DEFAULT_CRUISE_MS = 14;
/** Walkers past the first lap of paths step this far off the line, so two don't overlap. */
const SECOND_LAP_OFFSET_M = 3.5;

export function resolvePopulation(level: Level, catalog: ContentCatalog): ResolvedPopulation {
  const rng = createRng(level.seed);
  const specs = new Map(buildVehicleRoster(catalog.all(ContentFormat.Vehicle)).map((s) => [s.id, s]));
  const vehicle = (id: string): VehicleArchetypeSpec => {
    const spec = specs.get(id);
    // The catalog's reference check reports this at load time; a level that
    // still names a missing car is a content bug worth failing loudly on.
    if (!spec) throw new Error(`Level "${level.id}" names unknown vehicle "${id}"`);
    return spec;
  };
  const pop = level.population;

  const traffic: TrafficSpawn[] = [];
  if (pop.traffic) {
    for (let i = 0; i < pop.traffic.count; i++) {
      const spec = vehicle(pickWeighted(rng, pop.traffic.pool).prefab);
      traffic.push({ spec, cruiseSpeedMs: spec.cruiseSpeedMs ?? DEFAULT_CRUISE_MS });
    }
  }

  const police: VehicleArchetypeSpec[] = [];
  if (pop.police) for (let i = 0; i < pop.police.count; i++) police.push(vehicle(pop.police.prefab));

  const rivals: RivalSpawn[] = (pop.rivals ?? []).map((r) => ({ name: r.name, spec: vehicle(r.prefab), speedMs: r.speedMs }));

  const walkers: WalkerSpawn[] = [];
  const crossers: PedestrianLook[] = [];
  const peds = pop.pedestrians;
  if (peds) {
    const look = (): PedestrianLook => {
      const id = pickWeighted(rng, peds.pool).prefab;
      const prefab = catalog.get(ContentFormat.Pedestrian, id);
      if (!prefab) throw new Error(`Level "${level.id}" names unknown pedestrian "${id}"`);
      return pedestrianLook(rng, prefab);
    };
    const { paths } = peds;
    if (paths.length > 0) {
      for (let i = 0; i < peds.count; i++) {
        const [ax, az, bx, bz] = paths[i % paths.length];
        const o = i >= paths.length ? SECOND_LAP_OFFSET_M : 0;
        walkers.push({ ...look(), path: [ax + o, az + o, bx + o, bz + o] });
      }
    }
    for (let i = 0; i < peds.crossers; i++) crossers.push(look());
  }

  return { traffic, police, rivals, walkers, crossers };
}

function pedestrianLook(rng: () => number, prefab: PedestrianPrefab): PedestrianLook {
  const shirt = pickOne(rng, prefab.outfit.shirt);
  return {
    shirt: shirt.startsWith('#') ? shirt : FALLBACK_SHIRT,
    speedMs: sampleRange(rng, prefab.speedMs),
  };
}

/** Every distinct shirt colour in a population, for mesh upload. */
export function populationShirts(pop: ResolvedPopulation): string[] {
  return [...new Set([...pop.walkers, ...pop.crossers].map((p) => p.shirt))];
}

/** Every distinct vehicle in a population, for mesh upload. */
export function populationVehicles(pop: ResolvedPopulation): VehicleArchetypeSpec[] {
  const byId = new Map<string, VehicleArchetypeSpec>();
  for (const s of [...pop.traffic.map((t) => t.spec), ...pop.police, ...pop.rivals.map((r) => r.spec)]) byId.set(s.id, s);
  return [...byId.values()];
}

/** The game's default level, resolved against the bundled content. */
export function loadDefaultPopulation(catalog: ContentCatalog): ResolvedPopulation {
  const level = catalog.get(ContentFormat.Level, DEFAULT_LEVEL_ID);
  if (!level) throw new Error(`No level "${DEFAULT_LEVEL_ID}" in the content catalog`);
  return resolvePopulation(level, catalog);
}

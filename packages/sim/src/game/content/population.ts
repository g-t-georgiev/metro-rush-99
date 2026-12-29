import { fullestCurb } from '../streetFullness';
import { runKey } from '../mission/stages';
import { type RivalRank, rivalRanks } from '../raceSetup';
import {
  CarClass,
  PedestrianBuild,
  ContentCatalog,
  ContentFormat,
  DriverMood,
  createRng,
  Level,
  pickOne,
  pickWeighted,
  RacerCharacter,
  reservePool,
  PedestrianPrefab,
  sampleRange,
  Theme,
  TrafficProfile,
} from '@metro/content';
import { buildVehicleRoster, findVehicleSpec, isPoliceCar, VehicleArchetypeSpec } from '../vehicles';
import { dealMoods, profileInMood } from './driverMoods';
import { DEFAULT_LEVEL_ID, getLevel } from './levels';
import { POLICE_TUNING } from './policeTuning';
import { racerCharacter } from './racerCharacters';
import { DEFAULT_THEME_ID, getTheme, resolveColorRef } from './themes';
import { PEOPLE_TUNING } from './peopleTuning';
import { STREET_RULES } from './streetRules';
import { trafficProfile } from './trafficProfiles';

export { DEFAULT_LEVEL_ID };

/** Shirt colour for a `palette:` ref the theme has no palette for. */
const FALLBACK_SHIRT = '#8a8f99';
/** Trousers and skin for a prefab that names none. */
const DEFAULT_PANTS = ['#333d57', '#2b2b2b', '#4a3f35', '#1f3a5f'];
const DEFAULT_SKIN = ['#f1c9a5', '#e0ac85', '#c68863', '#8d5a3b', '#5c3a24'];

export interface TrafficSpawn {
  spec: VehicleArchetypeSpec;
  cruiseSpeedMs: number;
  /** How this type of vehicle drives with this driver. */
  profile: TrafficProfile;
  mood: DriverMood;
}

export interface RivalSpawn {
  name: string;
  spec: VehicleArchetypeSpec;
  speedMs: number;
  /** Races only in class races of this class; null for the open races. */
  carClass: CarClass | null;
  character: RacerCharacter;
  rank: RivalRank;
}

/** The car to follow in a `tail` mission, or in one step of a mission. */
export interface TailTargetSpawn {
  runKey: string;
  spec: VehicleArchetypeSpec;
}

export interface PedestrianLook {
  /** `#rrggbb` colours; one mesh is built per distinct body and colours (`pedestrianMeshKey`). */
  shirt: string;
  pants: string;
  skin: string;
  build: PedestrianBuild;
  /** Height over the 1.75 m the mesh is modelled at. */
  heightScale: number;
  speedMs: number;
  /** What they sound like when they shout, if they do. */
  voice?: { sound: string; pitch: number };
}

/** Someone in a crowd at a landmark: where they stand and the point they face. */
export interface CrowdSpawn extends PedestrianLook {
  at: { x: number; z: number };
  /** The crowd's middle, which they turn to face while standing. */
  facing: { x: number; z: number };
}

/** Height the pedestrian mesh is modelled at, m. */
export const PEDESTRIAN_MODEL_HEIGHT_M = 1.75;

export interface WalkerSpawn extends PedestrianLook {
  /** Sidewalk segment to pace: `[ax, az, bx, bz]`. */
  path: readonly [number, number, number, number];
  /** Walks with the walker at this place in the list, as their first or second friend. */
  with?: { walker: number; order: number };
}

/**
 * A level's population with every random choice made: which variant each
 * traffic car is, each walker's shirt and pace. The level's `seed` drives the
 * choices, so the same level file always fills the city the same way.
 */
export interface ResolvedPopulation {
  traffic: TrafficSpawn[];
  /** Cars that stand at the curb, and how they drive when they leave. */
  parked: TrafficSpawn[];
  police: VehicleArchetypeSpec[];
  /** Special police cars that only a hot chase brings out; none where there are no police. */
  policeReserve: VehicleArchetypeSpec[];
  rivals: RivalSpawn[];
  /** One car per `tail` mission or step. */
  tailTargets: TailTargetSpawn[];
  walkers: WalkerSpawn[];
  /** People standing about at landmarks. */
  crowd: CrowdSpawn[];
  crossers: PedestrianLook[];
}

const GROUP_SEED = 7331;
const MOOD_SEED = 4219;
const PARKED_SEED = 6151;
/** Walkers past the first lap of paths step this far off the line, so two don't overlap. */
const SECOND_LAP_OFFSET_M = 3.5;

/**
 * `theme` resolves `palette:` colour refs (pedestrian shirts); it defaults to
 * the level's own theme.
 */
export function resolvePopulation(level: Level, catalog: ContentCatalog, theme?: Theme): ResolvedPopulation {
  const skin = theme ?? catalog.get(ContentFormat.Theme, level.theme) ?? getTheme(DEFAULT_THEME_ID, catalog);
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

  const driven = (spec: VehicleArchetypeSpec, mood: DriverMood): TrafficSpawn => {
    const profile = trafficProfile(spec.trafficProfile, catalog);
    return { spec, cruiseSpeedMs: (spec.cruiseSpeedMs ?? profile.speed.cruiseMs) * mood.pace, profile: profileInMood(profile, mood), mood };
  };

  const traffic: TrafficSpawn[] = [];
  if (pop.traffic) {
    // Dealt with numbers of their own: every car stays the car it was.
    const moods = dealMoods(pop.traffic.count, createRng(level.seed + MOOD_SEED));
    for (const mood of moods) traffic.push(driven(vehicle(pickWeighted(rng, pop.traffic.pool).prefab), mood));
  }

  const parked: TrafficSpawn[] = [];
  const short = pop.traffic?.pool.filter((w) => vehicle(w.prefab).halfLength * 2 <= STREET_RULES.parked.mostLengthM) ?? [];
  if (short.length > 0) {
    // Numbers of their own here, too.
    const own = createRng(level.seed + PARKED_SEED);
    for (const mood of dealMoods(fullestCurb().cars, own)) parked.push(driven(vehicle(pickWeighted(own, short).prefab), mood));
  }

  const police: VehicleArchetypeSpec[] = [];
  if (pop.police) for (let i = 0; i < pop.police.count; i++) police.push(vehicle(pop.police.prefab));
  const policeReserve = police.length > 0 ? [...reservePool(POLICE_TUNING)].flatMap(([prefab, cars]) => new Array<VehicleArchetypeSpec>(cars).fill(policeCar(prefab))) : [];

  const ranks = rivalRanks(pop.rivals ?? []);
  const rivals: RivalSpawn[] = (pop.rivals ?? []).map((r, i) => ({ name: r.name, spec: vehicle(r.prefab), speedMs: r.speedMs, carClass: r.class ?? null, character: racerCharacter(r.character), rank: ranks[i] }));

  const tailTargets: TailTargetSpawn[] = [];
  for (const m of level.missions) {
    if (m.tail) tailTargets.push({ runKey: m.id, spec: vehicle(m.tail.prefab) });
    for (const step of m.steps ?? []) for (const g of step.goals) if (g.type === 'follow') tailTargets.push({ runKey: runKey({ id: m.id, stage: step }), spec: vehicle(g.prefab) });
  }

  const walkers: WalkerSpawn[] = [];
  const crossers: PedestrianLook[] = [];
  const crowd: CrowdSpawn[] = [];
  const peds = pop.pedestrians;
  if (peds) {
    const look = (pool = peds.pool): PedestrianLook => {
      const id = pickWeighted(rng, pool).prefab;
      const prefab = catalog.get(ContentFormat.Pedestrian, id);
      if (!prefab) throw new Error(`Level "${level.id}" names unknown pedestrian "${id}"`);
      return pedestrianLook(rng, prefab, skin);
    };
    const { paths } = peds;
    if (paths.length > 0) {
      for (let i = 0; i < peds.count; i++) {
        const [ax, az, bx, bz] = paths[i % paths.length];
        const o = i >= paths.length ? SECOND_LAP_OFFSET_M : 0;
        walkers.push({ ...look(), path: [ax + o, az + o, bx + o, bz + o] });
      }
    }
    pairUp(walkers, level.seed);
    for (let i = 0; i < peds.crossers; i++) crossers.push(look());
    for (const c of peds.crowds ?? []) {
      const [cx, cz] = c.at;
      for (let i = 0; i < c.count; i++) {
        // Spread round the middle, a little ragged, never on top of it.
        const angle = (i / c.count) * Math.PI * 2 + (rng() - 0.5) * 0.6;
        const r = c.radius * (0.45 + rng() * 0.55);
        crowd.push({ ...look(c.pool), at: { x: cx + Math.cos(angle) * r, z: cz + Math.sin(angle) * r }, facing: { x: cx, z: cz } });
      }
    }
  }

  return { traffic, parked, police, policeReserve, rivals, tailTargets, walkers, crowd, crossers };
}

/** From the game's own catalog: a level pack need not know the special cars. */
function policeCar(prefab: string): VehicleArchetypeSpec {
  const spec = findVehicleSpec(prefab);
  if (!spec || !isPoliceCar(spec)) throw new Error(`The police tuning names "${prefab}", which is no police car`);
  return spec;
}

/** Has some of the walkers go in twos and threes. Its own dice, so the rest of the city stays as it was. */
function pairUp(walkers: WalkerSpawn[], seed: number): void {
  const { share, largest } = PEOPLE_TUNING.groups;
  const rng = createRng(seed + GROUP_SEED);
  const mean = (2 + largest) / 2;
  const chance = share / (mean - share * (mean - 1));
  for (let i = 0; i < walkers.length; ) {
    const size = rng() < chance ? Math.min(2 + Math.floor(rng() * (largest - 1)), walkers.length - i) : 1;
    for (let k = 1; k < size; k++) walkers[i + k] = { ...walkers[i + k], path: walkers[i].path, with: { walker: i, order: k } };
    // All at the pace of the slowest.
    const speedMs = Math.min(...walkers.slice(i, i + size).map((w) => w.speedMs));
    for (let k = 0; k < size; k++) walkers[i + k] = { ...walkers[i + k], speedMs };
    i += size;
  }
}

function pedestrianLook(rng: () => number, prefab: PedestrianPrefab, theme: Theme): PedestrianLook {
  const index = (n: number) => Math.floor(rng() * n);
  const color = (refs: string | readonly string[], fallback: string) => resolveColorRef(theme, pickOne(rng, refs), index, fallback);
  const heightScale = Math.round((sampleRange(rng, prefab.body.heightM) / PEDESTRIAN_MODEL_HEIGHT_M) * 100) / 100;
  return {
    shirt: color(prefab.outfit.shirt, FALLBACK_SHIRT),
    pants: color(prefab.outfit.pants ?? DEFAULT_PANTS, DEFAULT_PANTS[0]),
    skin: color(prefab.body.skin ?? DEFAULT_SKIN, DEFAULT_SKIN[0]),
    build: pickOne(rng, prefab.body.build),
    heightScale,
    speedMs: sampleRange(rng, prefab.speedMs),
    // Shorter people sound higher.
    ...(prefab.voice ? { voice: { sound: prefab.voice, pitch: Math.round((1 / heightScale ** 2) * 100) / 100 } } : {}),
  };
}

/** Which mesh a look is drawn with: one per distinct build and colours (height is a scale). */
export function pedestrianMeshKey(look: Pick<PedestrianLook, 'build' | 'shirt' | 'pants' | 'skin'>): string {
  return `${look.build}|${look.shirt}|${look.pants}|${look.skin}`;
}

/** One look per distinct mesh in a population, for mesh upload. */
export function populationPedestrianLooks(pop: ResolvedPopulation): PedestrianLook[] {
  const byKey = new Map<string, PedestrianLook>();
  for (const p of [...pop.walkers, ...pop.crowd, ...pop.crossers]) byKey.set(pedestrianMeshKey(p), p);
  return [...byKey.values()];
}

/** Every distinct vehicle in a population, for mesh upload. */
export function populationVehicles(pop: ResolvedPopulation): VehicleArchetypeSpec[] {
  const byId = new Map<string, VehicleArchetypeSpec>();
  for (const s of [...pop.traffic.map((t) => t.spec), ...pop.parked.map((t) => t.spec), ...pop.police, ...pop.policeReserve, ...pop.rivals.map((r) => r.spec), ...pop.tailTargets.map((t) => t.spec)]) byId.set(s.id, s);
  return [...byId.values()];
}

/** The game's default level, resolved against the bundled content. */
export function loadDefaultPopulation(catalog: ContentCatalog, theme?: Theme): ResolvedPopulation {
  return resolvePopulation(getLevel(DEFAULT_LEVEL_ID, catalog), catalog, theme);
}

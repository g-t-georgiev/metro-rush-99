import { cellKey } from '../engine/cellKey';
import { clamp } from '../engine/math';
import { RaycastVehicle, StaticCollider } from '../engine/physics';
import type { CitySim } from './citySim';
import { lineOfSightClear } from './roadRoute';
import type { VehicleArchetypeSpec } from './vehicles';

/*
 * Concentric Traffic Bubble, Occlusion Culling, Dynamic Density Scaling, and
 * Pooled Rigid-Body Physics Promotion (Phase 5 / Guide 05).
 *
 * Pure @metro/sim module: zero DOM or GPU dependencies.
 */

export interface VelocityCameraFrustum {
  camX: number;
  camZ: number;
  /** Unit forward direction in XZ plane. */
  fwdX: number;
  fwdZ: number;
  /** cos(halfFovHorizontal), clamped conservatively for culling safety. */
  cosHalfFov: number;
  /** Maximum horizon / linear fog visibility range in metres. */
  fogRangeM: number;
}

export interface BubbleRingConfig {
  /** Radius of inner full-simulation & promoted rigid-body bubble (100..300 m). */
  innerRadiusM: number;
  /** Outer ring spawn radius where new vehicles enter out of view (300..600+ m). */
  outerSpawnRadiusM: number;
  /** Outer ring despawn radius; always >= outerSpawnRadiusM + 50 m for hysteresis. */
  outerDespawnRadiusM: number;
  /** Maximum velocity lead offset applied to bubble center (m). */
  velocityBiasMaxM: number;
}

export const DEFAULT_BUBBLE_RING_CONFIG: BubbleRingConfig = {
  innerRadiusM: 220,
  outerSpawnRadiusM: 360,
  outerDespawnRadiusM: 440,
  velocityBiasMaxM: 90,
};

/** How far behind the camera a car still shows in the rear-view mirror. */
const MIRROR_RANGE_M = 220;
/** With no camera (the server, tests), anything this near and in line of sight counts as seen. */
const HEADLESS_RANGE_M = 340;
/** Only things taller than this hide a car behind them. */
const SIGHT_BLOCK_M = 4;
/** Something that starts higher than this can be seen under. */
const SIGHT_UNDER_M = 1.5;
/** Half the room a car takes up seen from the side, and a little more. */
const SIGHT_SIDE_M = 3;

/** Minimum hysteresis gap between spawn & despawn radii to prevent edge thrashing. */
export const BUBBLE_HYSTERESIS_MIN_M = 50;

/**
 * Scales bubble bounds cleanly for smaller test maps (`halfExtent < 600`) while
 * keeping full 100–300 m / 300–600+ m rings on production open-world cities and
 * always maintaining >= 50 m despawn hysteresis.
 */
export function effectiveBubbleConfig(
  halfExtent: number,
  base: Readonly<BubbleRingConfig> = DEFAULT_BUBBLE_RING_CONFIG,
): BubbleRingConfig {
  if (halfExtent >= 650) {
    return {
      innerRadiusM: clamp(base.innerRadiusM, 100, 300),
      outerSpawnRadiusM: Math.max(300, base.outerSpawnRadiusM),
      outerDespawnRadiusM: Math.max(base.outerDespawnRadiusM, base.outerSpawnRadiusM + BUBBLE_HYSTERESIS_MIN_M),
      velocityBiasMaxM: base.velocityBiasMaxM,
    };
  }
  const outerDespawn = Math.max(240, halfExtent * 0.88);
  const outerSpawn = Math.max(170, outerDespawn - BUBBLE_HYSTERESIS_MIN_M);
  const innerRadius = clamp(Math.round(outerSpawn * 0.6), 100, 220);
  return {
    innerRadiusM: innerRadius,
    outerSpawnRadiusM: outerSpawn,
    outerDespawnRadiusM: outerDespawn,
    velocityBiasMaxM: Math.min(base.velocityBiasMaxM, 55),
  };
}

/** Shifts the active simulation bubble ahead of the player's velocity vector. */
export function computeTrafficBubbleCenter(
  playerX: number,
  playerZ: number,
  vx: number,
  vz: number,
  out: { x: number; z: number },
  maxBiasM = DEFAULT_BUBBLE_RING_CONFIG.velocityBiasMaxM,
  leadSec = 2.1,
): { x: number; z: number } {
  const speed = Math.hypot(vx, vz);
  if (speed < 3) {
    out.x = playerX;
    out.z = playerZ;
    return out;
  }
  const bias = Math.min(maxBiasM, speed * leadSec);
  out.x = playerX + (vx / speed) * bias;
  out.z = playerZ + (vz / speed) * bias;
  return out;
}

/** True when `(x, z)` falls inside the camera's forward horizontal cone. */
export function isInCameraFrustum(
  frustum: Readonly<VelocityCameraFrustum>,
  x: number,
  z: number,
  marginCos = 0.1,
): boolean {
  const dx = x - frustum.camX;
  const dz = z - frustum.camZ;
  const dist = Math.hypot(dx, dz);
  if (dist < 18) return true;
  const dot = (dx / dist) * frustum.fwdX + (dz / dist) * frustum.fwdZ;
  return dot >= frustum.cosHalfFov - marginCos;
}

/**
 * True if a candidate spawn/despawn point `(x, z)` is directly visible to the
 * player camera (within fog range, inside frustum cone, and not occluded by a
 * tall building/structure). Returns `false` when hidden and safe to recycle/spawn.
 */
export function isSpotVisibleToPlayer(
  city: Pick<CitySim, 'spatialGrid'>,
  frustum: Readonly<VelocityCameraFrustum> | null,
  playerX: number,
  playerZ: number,
  x: number,
  z: number,
  scratch: StaticCollider[],
): boolean {
  const distToPlayer = Math.hypot(x - playerX, z - playerZ);
  if (distToPlayer < 45) return true;

  // Ahead of the camera as far as the fog lets it see; behind it, what the mirror shows.
  const eyeX = frustum ? frustum.camX : playerX;
  const eyeZ = frustum ? frustum.camZ : playerZ;
  const dist = Math.hypot(x - eyeX, z - eyeZ);
  const range = frustum ? (isInCameraFrustum(frustum, x, z) ? frustum.fogRangeM : MIRROR_RANGE_M) : HEADLESS_RANGE_M;
  if (dist > range) return false;
  scratch.length = 0;
  const cols = city.spatialGrid.queryRadius((eyeX + x) * 0.5, (eyeZ + z) * 0.5, dist * 0.5 + 4, scratch);
  // Only something taller than a car that stands on the ground hides one: barriers, low walls and raised roads don't.
  let tall = 0;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (c.kind === 'box' && c.max.y > SIGHT_BLOCK_M && c.min.y < SIGHT_UNDER_M) cols[tall++] = c;
  }
  cols.length = tall;
  if (lineOfSightClear(cols, eyeX, eyeZ, x, z)) return true;
  // Behind a corner with its middle, a car can still stick out on either side.
  const sideX = (-(z - eyeZ) / dist) * SIGHT_SIDE_M;
  const sideZ = ((x - eyeX) / dist) * SIGHT_SIDE_M;
  return lineOfSightClear(cols, eyeX, eyeZ, x + sideX, z + sideZ) || lineOfSightClear(cols, eyeX, eyeZ, x - sideX, z - sideZ);
}

export type BubbleTimeOfDay = 'morning' | 'noon' | 'evening' | 'night';

/** Rush-hour morning/evening bump vs quieter night streets. */
export function timeOfDayTrafficMultiplier(tod: BubbleTimeOfDay): number {
  switch (tod) {
    case 'morning':
      return 1.1;
    case 'evening':
      return 1.15;
    case 'night':
      return 0.58;
    case 'noon':
    default:
      return 1.0;
  }
}

/** Junctions near each square of the map, in their own order; asked for every step. */
const zoneNodes = new WeakMap<object, Map<number, readonly number[]>>();
const ZONE_CELL_M = 64;
const ZONE_RADIUS_M = 280;

/** Every node that can be within `radiusM` of a point in the square (`ix`, `iz`), by its place in `nodes`. */
function nodesNearCell(nodes: ReadonlyArray<{ x: number; z: number }>, ix: number, iz: number, radiusM: number): readonly number[] {
  let cells = zoneNodes.get(nodes);
  if (!cells) zoneNodes.set(nodes, (cells = new Map()));
  const key = cellKey(ix, iz);
  let near = cells.get(key);
  if (!near) {
    const reach = radiusM + ZONE_CELL_M * 0.5 + 1;
    const [cx, cz] = [(ix + 0.5) * ZONE_CELL_M, (iz + 0.5) * ZONE_CELL_M];
    near = nodes.flatMap((n, i) => (Math.abs(n.x - cx) <= reach && Math.abs(n.z - cz) <= reach ? [i] : []));
    cells.set(key, near);
  }
  return near;
}

/** Estimates zone traffic density (dense downtown intersections vs outer roads) around bubble center. */
export function computeZoneDensityFactor(
  nodes: ReadonlyArray<{ x: number; z: number; neighbors: readonly number[] }>,
  centerX: number,
  centerZ: number,
): number {
  const r2 = ZONE_RADIUS_M * ZONE_RADIUS_M;
  let arterialCount = 0;
  const near = nodesNearCell(nodes, Math.floor(centerX / ZONE_CELL_M), Math.floor(centerZ / ZONE_CELL_M), ZONE_RADIUS_M);
  for (let i = 0; i < near.length; i++) {
    const n = nodes[near[i]];
    if (n.neighbors.length === 0) continue;
    const dx = n.x - centerX;
    const dz = n.z - centerZ;
    if (dx * dx + dz * dz <= r2) arterialCount += n.neighbors.length >= 3 ? 1 : 0.45;
  }
  return clamp(0.72 + (arterialCount / 14) * 0.53, 0.72, 1.25);
}

/** Thins out civilian traffic when an active race/sprint mission runs through nearby checkpoints. */
export function computeRaceRouteThinning(
  missionKind: string,
  checkpoints: ReadonlyArray<{ x: number; z: number }>,
  centerX: number,
  centerZ: number,
): number {
  if (missionKind !== 'circuit' && missionKind !== 'checkpoint' && missionKind !== 'blitz') return 1.0;
  const nearSq = 260 * 260;
  let nearCount = 0;
  for (let i = 0; i < checkpoints.length; i++) {
    const dx = checkpoints[i].x - centerX;
    const dz = checkpoints[i].z - centerZ;
    if (dx * dx + dz * dz <= nearSq) nearCount++;
  }
  if (missionKind === 'circuit') return nearCount > 0 ? 0.35 : 0.5;
  return nearCount > 0 ? 0.55 : 0.78;
}

export interface DynamicQuotaParams {
  poolSize: number;
  baseDensity: number;
  zoneDensityFactor: number;
  timeOfDay: BubbleTimeOfDay;
  frameBudgetScale: number;
  raceThinningFactor: number;
}

/** Computes target active civilian traffic count from all density & performance factors. */
export function computeDynamicTrafficQuota(p: DynamicQuotaParams): number {
  if (p.baseDensity <= 0.001 || p.poolSize <= 0) return 0;
  const raw =
    p.poolSize *
    clamp(p.baseDensity, 0, 1) *
    p.zoneDensityFactor *
    timeOfDayTrafficMultiplier(p.timeOfDay) *
    clamp(p.frameBudgetScale, 0.35, 1) *
    p.raceThinningFactor;
  return clamp(Math.round(raw), 1, p.poolSize);
}

/**
 * Bounded pre-allocated pool of `RaycastVehicle` rigid bodies.
 * Kinematic traffic cars borrow a rig here on collision with the player/racers
 * and release it back cleanly once settled outside the active bubble.
 */
export class VehiclePhysicsPool {
  private readonly free: RaycastVehicle[] = [];
  private readonly inUse = new Set<RaycastVehicle>();

  constructor(public readonly maxSize = 10) {
    for (let i = 0; i < maxSize; i++) {
      this.free.push(new RaycastVehicle(0, 0.65, 0, 0));
    }
  }

  public get activeCount(): number {
    return this.inUse.size;
  }

  public get availableCount(): number {
    return this.free.length;
  }

  public acquire(
    spec: VehicleArchetypeSpec,
    x: number,
    y: number,
    z: number,
    headingRad: number,
    vx = 0,
    vz = 0,
  ): RaycastVehicle | null {
    const vehicle = this.free.pop();
    if (!vehicle) return null;
    vehicle.applyArchetype(spec);
    vehicle.reset(x, y, z, headingRad);
    vehicle.velocity.x = vx;
    vehicle.velocity.z = vz;
    this.inUse.add(vehicle);
    return vehicle;
  }

  public release(vehicle: RaycastVehicle | null): void {
    if (!vehicle || !this.inUse.has(vehicle)) return;
    this.inUse.delete(vehicle);
    this.free.push(vehicle);
  }
}

/** 12 randomized shader paint tints applied per pooled traffic archetype mesh. */
export const TRAFFIC_PAINT_PALETTE: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.86, 0.22, 0.2, 1],
  [0.2, 0.42, 0.78, 1],
  [0.82, 0.85, 0.89, 1],
  [0.24, 0.56, 0.36, 1],
  [0.92, 0.72, 0.18, 1],
  [0.54, 0.18, 0.24, 1],
  [0.28, 0.32, 0.38, 1],
  [0.82, 0.5, 0.22, 1],
  [0.18, 0.52, 0.58, 1],
  [0.74, 0.68, 0.56, 1],
  [0.44, 0.46, 0.52, 1],
  [0.94, 0.94, 0.92, 1],
];

export function pickTrafficPaintTint(seed: number): [number, number, number, number] {
  const c = TRAFFIC_PAINT_PALETTE[((seed % TRAFFIC_PAINT_PALETTE.length) + TRAFFIC_PAINT_PALETTE.length) % TRAFFIC_PAINT_PALETTE.length];
  return [c[0], c[1], c[2], c[3]];
}

const PLATE_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';

export function generateTrafficPlateCode(seed: number): string {
  let s = (seed * 1664525 + 1013904223) >>> 0;
  const digit = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return String(s % 10);
  };
  const letter = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return PLATE_LETTERS[s % PLATE_LETTERS.length];
  };
  return `${digit()}${letter()}${letter()}${letter()}-${digit()}${digit()}${digit()}`;
}

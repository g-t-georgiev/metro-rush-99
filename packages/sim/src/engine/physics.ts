import { cellKey } from './cellKey';
import { SURFACE_MATERIAL_SPECS, SurfaceMaterialID } from '@metro/content';
import { DrivetrainType, VehicleArchetypeId, VehicleArchetypeSpec } from '../game/vehicles';
import { clamp, EPSILON, lerp, quat, Quat, vec3, Vec3 } from './math';
import { type DentPull, dentSteer } from './dentPull';
import { type Post, postsAmong } from './posts';
import { PropGrid } from './propGrid';
import { slabHeightAt, SlabSurface } from './slabSurface';

export type SurfaceType = 'asphalt' | 'sidewalk' | 'grass' | 'water';
export type TransmissionMode = 'auto' | 'manual';

export interface SurfaceMaterialQueryResult {
  surfaceId: SurfaceMaterialID;
  frictionMul?: number;
  rollingResistance?: number;
}

export type SurfaceMaterialResolver = (x: number, z: number, y?: number) => SurfaceMaterialQueryResult;

/** Fixed sub-step counts at a 60 Hz sim tick (ForzaTech/Gran Turismo 180–360 Hz suspension/tire cadence). */
export const MIN_VEHICLE_SUBSTEPS = 3; // 180 Hz
export const DEFAULT_VEHICLE_SUBSTEPS = 4; // 240 Hz
export const MAX_VEHICLE_SUBSTEPS = 6; // 360 Hz

export type DetachablePartKey = 'frontBumper' | 'rearBumper' | 'spoiler' | 'hood';

/** The end of a crash barrier acts like one laid at this angle to it (22 degrees), leading a car back to the road. */
const BARRIER_END_SIN = Math.sin(0.38);
const BARRIER_END_COS = Math.cos(0.38);
/** A hit this square onto the end counts as one; less is a brush along the side. */
const BARRIER_END_SQUARE = 0.35;
/** At most this far aside in one step. */
const BARRIER_END_PUSH_M = 0.12;
/** This near its middle a barrier's nose leads less and less to a side: met dead centre it stops a car. */
const NOSE_MIDDLE_M = 0.3;

export interface StaticBoxCollider {
  kind: 'box';
  /** Corners of the box in its own frame (as if unturned, centred where it stands). */
  min: Vec3;
  max: Vec3;
  /** A box turned about the vertical through (cx, cz) by `yaw`; missing for one lined up with the axes. */
  turn?: BoxTurn;
  /**
   * A crash barrier, with the way from it to its road (a unit vector): a car
   * is held off it, never lifted onto it as onto a kerb, and one that runs
   * into its end is led along it on the road's side instead of stopped. The
   * short `nose` where the barriers of two roads that part meet leads it round
   * to whichever side it is on.
   */
  barrier?: { x: number; z: number; nose?: true };
}

/** How a turned box is turned: about (cx, cz), with the yaw's cosine and sine kept. */
export interface BoxTurn {
  cx: number;
  cz: number;
  yaw: number;
  cos: number;
  sin: number;
}

/**
 * A box `w` x `h` x `d` standing at (cx, baseY, cz), turned `yawRad` about the
 * vertical as a render transform turns its mesh. Unturned (yaw a whole number
 * of half-turns) it is a plain axis-aligned box; a quarter-turn swaps w and d.
 */
export function createBoxCollider(cx: number, baseY: number, cz: number, w: number, h: number, d: number, yawRad = 0): StaticBoxCollider {
  const quarter = Math.round(yawRad / (Math.PI / 2));
  const aligned = Math.abs(yawRad - quarter * (Math.PI / 2)) < 1e-6;
  const [hw, hd] = aligned && quarter % 2 !== 0 ? [d * 0.5, w * 0.5] : [w * 0.5, d * 0.5];
  const box: StaticBoxCollider = {
    kind: 'box',
    min: { x: cx - hw, y: baseY, z: cz - hd },
    max: { x: cx + hw, y: baseY + h, z: cz + hd },
  };
  if (!aligned) box.turn = { cx, cz, yaw: yawRad, cos: Math.cos(yawRad), sin: Math.sin(yawRad) };
  return box;
}

/** A world point (x, z) in a turned box's own frame, written to `out`. */
export function boxLocalPoint(t: Readonly<BoxTurn>, x: number, z: number, out: { x: number; z: number }): { x: number; z: number } {
  const dx = x - t.cx;
  const dz = z - t.cz;
  out.x = dx * t.cos - dz * t.sin + t.cx;
  out.z = dx * t.sin + dz * t.cos + t.cz;
  return out;
}

/** A direction (x, z) in a turned box's frame, back in world terms, written to `out`. */
export function boxWorldDir(t: Readonly<BoxTurn>, x: number, z: number, out: { x: number; z: number }): { x: number; z: number } {
  out.x = x * t.cos + z * t.sin;
  out.z = -x * t.sin + z * t.cos;
  return out;
}

const scratchLocal = { x: 0, z: 0 };
const scratchLocal2 = { x: 0, z: 0 };

export interface StaticRampCollider {
  kind: 'ramp';
  center: Vec3;
  width: number;
  height: number;
  length: number;
  yaw: number;
  cosYaw: number;
  sinYaw: number;
  /** A road deck with crash barriers down its long sides: a car on it can't drive off them. */
  rails?: boolean;
  /** The slab where raised roads meet, or a raised road that narrows or ends on a slant: its outline as drawn, convex, round the centre. The rest of the box round it carries nothing. */
  padOutline?: ReadonlyArray<{ x: number; z: number }>;
  /** The top of a junction's slab, which follows its roads. Without it the slab is as high as the ramp. */
  padSurface?: SlabSurface;
  /** How far past the outline it still carries wheels; `PAD_RIM_M` when left out. */
  padRimM?: number;
}

export type StaticCollider = StaticBoxCollider | StaticRampCollider;

export function createRampCollider(
  cx: number,
  baseY: number,
  cz: number,
  width: number,
  height: number,
  length: number,
  yawRad = 0,
  rails = false,
): StaticRampCollider {
  const ramp: StaticRampCollider = {
    kind: 'ramp',
    center: { x: cx, y: baseY, z: cz },
    width,
    height,
    length,
    yaw: yawRad,
    cosYaw: Math.cos(yawRad),
    sinYaw: Math.sin(yawRad),
  };
  if (rails) ramp.rails = true;
  return ramp;
}

const NO_COLLIDERS: readonly StaticCollider[] = [];

/**
 * Broadphase 2D XZ Spatial Hash Grid for fast O(1) collision queries across
 * hundreds of city skyscrapers, sidewalk curbs, and ramps.
 */
/** Blocks of fewer cells a side than this are kept, this many of them, as far out as this many cells: any map, and the key is a small whole number. */
const BLOCK_CELLS = 4;
const BLOCK_FAR = 2048;
const MOST_BLOCKS = 1024;

/** One square of the grid: what stands in it, and beside each its number, to mark the ones a query has already taken. */
export interface GridCell {
  walls: StaticCollider[];
  ids: number[];
}

export class SpatialHashGrid {
  private readonly cellSize: number;
  private readonly cells = new Map<number, GridCell>();
  private readonly ids = new Map<StaticCollider, number>();
  /** What `near` gave for each block of cells asked about, until the grid changes. */
  private readonly blocks = new Map<number, readonly StaticCollider[]>();
  /** The same for `postsNear`. */
  private readonly posts = new Map<number, readonly Post[]>();
  private takenAt = new Uint32Array(0);
  private queryNo = 0;
  /** The number of the first one put in. */
  protected firstId = 0;

  constructor(cellSize = 32) {
    this.cellSize = cellSize;
  }

  public clear(): void {
    this.changed();
    this.cells.clear();
    this.ids.clear();
  }

  /** What stands in a square; nothing for one where nothing was put. */
  protected cell(_ix: number, _iz: number, key: number): GridCell | undefined {
    return this.cells.get(key);
  }

  /** What was put together from the squares does not hold any more. */
  protected changed(): void {
    this.blocks.clear();
    this.posts.clear();
  }

  /** The squares that a collider stands in, first and last ones. */
  public static cellsOf(col: StaticCollider, cellSize: number): { ix0: number; ix1: number; iz0: number; iz1: number } {
    const b = SpatialHashGrid.getBoundsXZ(col);
    return { ix0: Math.floor(b.minX / cellSize), ix1: Math.floor(b.maxX / cellSize), iz0: Math.floor(b.minZ / cellSize), iz1: Math.floor(b.maxZ / cellSize) };
  }

  private static getBoundsXZ(col: StaticCollider): { minX: number; maxX: number; minZ: number; maxZ: number } {
    if (col.kind === 'box') {
      const t = col.turn;
      if (!t) return { minX: col.min.x, maxX: col.max.x, minZ: col.min.z, maxZ: col.max.z };
      const hw = (col.max.x - col.min.x) * 0.5;
      const hd = (col.max.z - col.min.z) * 0.5;
      const ex = Math.abs(t.cos) * hw + Math.abs(t.sin) * hd;
      const ez = Math.abs(t.sin) * hw + Math.abs(t.cos) * hd;
      return { minX: t.cx - ex, maxX: t.cx + ex, minZ: t.cz - ez, maxZ: t.cz + ez };
    }
    const r = Math.hypot(col.width * 0.5, col.length * 0.5);
    return {
      minX: col.center.x - r,
      maxX: col.center.x + r,
      minZ: col.center.z - r,
      maxZ: col.center.z + r,
    };
  }

  public insert(col: StaticCollider): void {
    this.changed();
    const { ix0, ix1, iz0, iz1 } = SpatialHashGrid.cellsOf(col, this.cellSize);
    let id = this.ids.get(col);
    if (id === undefined) this.ids.set(col, (id = this.firstId + this.ids.size));

    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const key = cellKey(ix, iz);
        let bucket = this.cells.get(key);
        if (!bucket) this.cells.set(key, (bucket = { walls: [], ids: [] }));
        bucket.walls.push(col);
        bucket.ids.push(id);
      }
    }
  }

  /** Takes out the colliders put in last, which leaves the grid as it was before them. */
  public removeLast(colliders: readonly StaticCollider[]): void {
    this.changed();
    for (let i = colliders.length - 1; i >= 0; i--) {
      const col = colliders[i];
      const { ix0, ix1, iz0, iz1 } = SpatialHashGrid.cellsOf(col, this.cellSize);
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const bucket = this.cells.get(cellKey(ix, iz))!;
          bucket.walls.pop();
          bucket.ids.pop();
        }
      }
      this.ids.delete(col);
    }
  }

  public build(colliders: readonly StaticCollider[]): void {
    this.clear();
    for (let i = 0; i < colliders.length; i++) {
      this.insert(colliders[i]);
    }
  }

  /** `queryRadius`, only to be read: the same colliders in the same order, from the grid's own list or one it keeps, as who asks is mostly still where they were. `out` is for wide ones. */
  public near(x: number, z: number, radius: number, out: StaticCollider[]): readonly StaticCollider[] {
    const ix = Math.floor((x - radius) / this.cellSize);
    const iz = Math.floor((z - radius) / this.cellSize);
    const nx = Math.floor((x + radius) / this.cellSize) - ix;
    const nz = Math.floor((z + radius) / this.cellSize) - iz;
    if (nx === 0 && nz === 0) return this.cell(ix, iz, cellKey(ix, iz))?.walls ?? NO_COLLIDERS;
    if (nx >= BLOCK_CELLS || nz >= BLOCK_CELLS || Math.abs(ix) >= BLOCK_FAR || Math.abs(iz) >= BLOCK_FAR) return this.queryRadius(x, z, radius, out);
    const key = (((ix + BLOCK_FAR) * 2 * BLOCK_FAR + iz + BLOCK_FAR) * BLOCK_CELLS + nx) * BLOCK_CELLS + nz;
    let block = this.blocks.get(key);
    if (!block) {
      if (this.blocks.size >= MOST_BLOCKS) this.blocks.clear();
      this.blocks.set(key, (block = this.queryRadius(x, z, radius, [])));
    }
    return block;
  }

  /** The lamp posts and the like among what `near` gives, in its order; only to be read. */
  public postsNear(x: number, z: number, radius: number): readonly Post[] {
    const ix = Math.floor((x - radius) / this.cellSize);
    const iz = Math.floor((z - radius) / this.cellSize);
    const nx = Math.floor((x + radius) / this.cellSize) - ix;
    const nz = Math.floor((z + radius) / this.cellSize) - iz;
    if (nx >= BLOCK_CELLS || nz >= BLOCK_CELLS || Math.abs(ix) >= BLOCK_FAR || Math.abs(iz) >= BLOCK_FAR) return postsAmong(this.queryRadius(x, z, radius, []));
    const key = (((ix + BLOCK_FAR) * 2 * BLOCK_FAR + iz + BLOCK_FAR) * BLOCK_CELLS + nx) * BLOCK_CELLS + nz;
    let posts = this.posts.get(key);
    if (!posts) {
      if (this.posts.size >= MOST_BLOCKS) this.posts.clear();
      posts = postsAmong(this.queryRadius(x, z, radius, []));
      this.posts.set(key, posts);
    }
    return posts;
  }

  public queryRadius(x: number, z: number, radius: number, out: StaticCollider[]): StaticCollider[] {
    out.length = 0;

    const ix0 = Math.floor((x - radius) / this.cellSize);
    const ix1 = Math.floor((x + radius) / this.cellSize);
    const iz0 = Math.floor((z - radius) / this.cellSize);
    const iz1 = Math.floor((z + radius) / this.cellSize);

    if (ix0 === ix1 && iz0 === iz1) {
      const only = this.cell(ix0, iz0, cellKey(ix0, iz0));
      if (only) {
        for (let i = 0; i < only.walls.length; i++) out.push(only.walls[i]);
      }
      return out;
    }

    const count = this.firstId + this.ids.size;
    if (this.takenAt.length < count || this.queryNo === 0xffffffff) {
      this.takenAt = new Uint32Array(count);
      this.queryNo = 0;
    }
    const { takenAt } = this;
    const queryNo = ++this.queryNo;
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const bucket = this.cell(ix, iz, cellKey(ix, iz));
        if (!bucket) continue;
        const { walls, ids } = bucket;
        for (let i = 0; i < walls.length; i++) {
          if (takenAt[ids[i]] === queryNo) continue;
          takenAt[ids[i]] = queryNo;
          out.push(walls[i]);
        }
      }
    }
    return out;
  }
}

export interface RayHit {
  distance: number;
  point: Vec3;
  normal: Vec3;
}

function worldToRampLocal(ramp: StaticRampCollider, wx: number, wz: number): { lx: number; lz: number } {
  const dx = wx - ramp.center.x;
  const dz = wz - ramp.center.z;
  const lx = dx * ramp.cosYaw - dz * ramp.sinYaw;
  const lz = dx * ramp.sinYaw + dz * ramp.cosYaw;
  return { lx, lz };
}

function rampLocalNormalToWorld(ramp: StaticRampCollider, ly: number, lz: number): Vec3 {
  return { x: lz * ramp.sinYaw, y: ly, z: lz * ramp.cosYaw };
}

/** A junction's slab carries wheels this far past its outline, under the rails round it. */
export const PAD_RIM_M = 0.6;

/** The shortest way (written to `out`, its length returned) from (x, z) onto a convex outline: 0 when inside it. */
function wayIntoOutline(outline: ReadonlyArray<{ x: number; z: number }>, x: number, z: number, out: { x: number; z: number }): number {
  let left = false;
  let right = false;
  let best = Infinity;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[j];
    const ex = outline[i].x - a.x;
    const ez = outline[i].z - a.z;
    const px = x - a.x;
    const pz = z - a.z;
    if (ex * pz - ez * px >= 0) left = true;
    else right = true;
    const t = clamp((px * ex + pz * ez) / (ex * ex + ez * ez || 1), 0, 1);
    const dx = ex * t - px;
    const dz = ez * t - pz;
    const d = dx * dx + dz * dz;
    if (d < best) {
      best = d;
      out.x = dx;
      out.z = dz;
    }
  }
  if (left !== right) {
    out.x = 0;
    out.z = 0;
    return 0;
  }
  return Math.sqrt(best);
}

export function getRampSurfaceAt(
  ramp: StaticRampCollider,
  wx: number,
  wz: number,
): { y: number; normal: Vec3 } | null {
  const { lx, lz } = worldToRampLocal(ramp, wx, wz);
  const hw = ramp.width * 0.5;
  const hl = ramp.length * 0.5;
  if (lx < -hw || lx > hw || lz < -hl || lz > hl) {
    return null;
  }
  if (ramp.padOutline && wayIntoOutline(ramp.padOutline, wx - ramp.center.x, wz - ramp.center.z, slabWay) > (ramp.padRimM ?? PAD_RIM_M)) return null;
  if (ramp.padSurface) {
    const y = slabHeightAt(ramp.padSurface, wx, wz, slabClimb);
    const steep = Math.sqrt(1 + slabClimb.x * slabClimb.x + slabClimb.z * slabClimb.z);
    return { y, normal: { x: -slabClimb.x / steep, y: 1 / steep, z: -slabClimb.z / steep } };
  }
  const t = clamp((hl - lz) / ramp.length, 0, 1);
  const y = ramp.center.y + ramp.height * t;
  const slopeLen = Math.hypot(ramp.height, ramp.length);
  const ly = ramp.length / slopeLen;
  const lnz = ramp.height / slopeLen;
  return { y, normal: rampLocalNormalToWorld(ramp, ly, lnz) };
}

/** A car whose middle is at most this far below a slab's surface has sunk into it and is put back on top. */
const SLAB_LIFT_M = 1.2;
/** One that stands on the road below, or on the ground, only from this near: further down it is beside or under the slab.
 * Not at junctions: their slab may stand a little above the end of a steep road. */
const STANDING_LIFT_M = 0.3;
/**
 * Meeting a wall. Only the speed into it is lost, with a bounce that grows from
 * nothing (a brush) to `WALL_BOUNCE` (a crash) between these two speeds.
 */
const WALL_BOUNCE = 0.18;
const WALL_BOUNCE_FROM_MS = 3;
const WALL_BOUNCE_FULL_MS = 14;
/** Speed along the wall lost per speed into it, in full from this hard a hit: the tyres' steady push against the wall hardly rubs. */
const WALL_FRICTION = 0.42;
const WALL_FRICTION_FULL_MS = 5;
/** And the share of it lost each second while the car slides along: it settles at a pace and does not stop. */
const WALL_DRAG = 0.5;
/**
 * A car this near a wall touches it. One that slides along sits exactly at the
 * contact distance, where rounding would decide each step anew whether it
 * touches, and a replay on another machine would drift away from the run. The
 * wall's hold fades out over this distance.
 */
const WALL_SKIN_M = 0.001;
/** Slower than this along a wall is getting nowhere. */
const WALL_GRIND_MS = 3.5;
/** Faster than this, forward or back, the leading end of the car turns fully with the wall. */
const WALL_LEAD_FROM_MS = 2;
/** What is left of a scrape's strength a step after the last touch. */
const SCRAPE_HOLD = 0.8;
/**
 * A hit turns the touching end along the wall at this many rad/s for each radian
 * it points into it. The tyres stop that turn again just as the car is parallel:
 * a slower one leaves them gripping towards the wall, which grinds the car down.
 */
const WALL_ALIGN = 8;
const WALL_ALIGN_MAX = 4.5;
const WALL_ALIGN_GAIN = 100;
/** Slower than this along the wall it turns less: a car standing at a wall is not turned at all. */
const WALL_ALIGN_FROM_MS = 1.5;
/** One fixed simulation step. */
const STEP_S = 1 / 60;
/** Wheels hang about this far below the body. */
const WHEEL_DROP_M = 0.15;
/** A road this high or higher is one a car must not fall off. */
const RAISED_ROAD_M = 0.7;
/** A slab counts as the car's own from this far above its wheels to this far below (over a crest, in a hop). */
const SLAB_ABOVE_M = 1.35;
const SLAB_BELOW_M = 3;
/** Hard landings and steep slopes put the wheels this far into the car's own slab. */
const WHEELS_IN_M = 0.5;
/** A corner further out than this is not over the edge but somewhere else. */
const SLAB_REACH_M = 2.5;
/** As far as walls push a car in one step. */
const SHOVE_REACH_M = 8;
/** Another slab this much higher or lower beside the car's own is a step it may take; more is a drop. */
const SLAB_STEP_M = 1.7;
/** A car clips a narrowing with a corner, and is not at the edge for good, if its middle is still over road this many seconds on. */
const CLIP_AHEAD_S = 0.2;
/** No slab's top is further than this above or below its middle: a cheap first look. */
const SLAB_RELIEF_M = 6;
const slabWay = { x: 0, y: 0, z: 0 };
const slabClimb = { x: 0, z: 0 };
const slabPush = { x: 0, z: 0 };
const scratchWall = { x: 0, z: 0 };

/**
 * The height of the raised road the car is over at (x, z), -Infinity when
 * there is none at its height: the highest slab under its wheels, before one
 * that is a little over them (a steep crest, or the next road up beside it).
 */
function roadLevelUnder(colliders: readonly StaticCollider[], x: number, z: number, base: number): number {
  let level = -Infinity;
  let above = Infinity;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind !== 'ramp' || !(c.rails === true || c.padOutline !== undefined)) continue;
    if (wayOntoSlab(c, x, z, base - SLAB_BELOW_M, base + SLAB_ABOVE_M, 0, slabWay) !== 0) continue;
    if (slabWay.y <= base + WHEELS_IN_M) level = Math.max(level, slabWay.y);
    else above = Math.min(above, slabWay.y);
  }
  return level === -Infinity && above < Infinity ? above : level;
}

/** Whether there is raised road at (x, z), at most a step off `level`. */
function onSlab(colliders: readonly StaticCollider[], x: number, z: number, level: number): boolean {
  return colliders.some((c) => c.kind === 'ramp' && wayOntoSlab(c, x, z, level - SLAB_STEP_M, level + SLAB_STEP_M, 0, slabWay) === 0);
}

/** The height of a plain ramp at `lz` along it. */
function slopeHeightAt(c: Readonly<StaticRampCollider>, lz: number): number {
  return c.center.y + c.height * clamp((c.length * 0.5 - lz) / c.length, 0, 1);
}

/** The shortest way (written to `out`, its length returned) from (x, z) onto a slab whose surface there is between the two heights: 0 when on it, Infinity at another height or surely further than `reach`. */
function wayOntoSlab(c: Readonly<StaticRampCollider>, x: number, z: number, minY: number, maxY: number, reach: number, out: { x: number; y: number; z: number }): number {
  if (outOfReach(c, x, z, reach, reach)) return Infinity;
  if (c.padOutline) {
    const top = Math.max(0, c.height) + SLAB_RELIEF_M;
    if (c.center.y - SLAB_RELIEF_M > maxY || c.center.y + top < minY) return Infinity;
    const way = wayIntoOutline(c.padOutline, x - c.center.x, z - c.center.z, out);
    out.y = c.padSurface ? slabHeightAt(c.padSurface, x + out.x, z + out.z) : slopeHeightAt(c, worldToRampLocal(c, x + out.x, z + out.z).lz);
    return out.y > maxY || out.y < minY ? Infinity : way;
  }
  const { lx, lz } = worldToRampLocal(c, x, z);
  const ix = clamp(lx, -c.width * 0.5, c.width * 0.5);
  const iz = clamp(lz, -c.length * 0.5, c.length * 0.5);
  const y = slopeHeightAt(c, iz);
  if (y > maxY || y < minY) return Infinity;
  const dx = ix - lx;
  const dz = iz - lz;
  // From the slab's frame back to the world.
  out.y = y;
  out.x = dx * c.cosYaw + dz * c.sinYaw;
  out.z = -dx * c.sinYaw + dz * c.cosYaw;
  return Math.hypot(dx, dz);
}

/**
 * Whether a collider is further than (`reachX`, `reachZ`) from (x, z) for
 * sure: a cheap first look, before any turning into its own frame. Half its
 * width plus half its length is never less than the way to its corners.
 */
function outOfReach(col: StaticCollider, x: number, z: number, reachX: number, reachZ: number): boolean {
  if (col.kind === 'ramp') {
    const half = (col.width + col.length) * 0.5 + RAMP_MARGIN_M;
    return Math.abs(x - col.center.x) > half + reachX || Math.abs(z - col.center.z) > half + reachZ;
  }
  const t = col.turn;
  if (!t) return x + reachX < col.min.x || x - reachX > col.max.x || z + reachZ < col.min.z || z - reachZ > col.max.z;
  const half = (col.max.x - col.min.x + col.max.z - col.min.z) * 0.5;
  return Math.abs(x - t.cx) > half + reachX || Math.abs(z - t.cz) > half + reachZ;
}
/** A slab reaches a little past its own box (`PAD_RIM_M`). */
const RAMP_MARGIN_M = 2;
/** Rounding never makes the first look and the full test disagree. */
const REACH_MARGIN_M = 0.01;
/** How far past its own size a car's wheels may look for ground in one step: what it drives in a step, and the length of the look. */
const WHEELS_SLACK_M = 5;

export function raycastWorld(
  origin: Readonly<Vec3>,
  dir: Readonly<Vec3>,
  maxDist: number,
  colliders: readonly StaticCollider[],
): RayHit | null {
  let bestDist = maxDist + 1;
  let bestPoint: Vec3 | null = null;
  let bestNormal: Vec3 | null = null;

  if (dir.y < -EPSILON) {
    const t = -origin.y / dir.y;
    if (t >= 0 && t <= maxDist && t < bestDist) {
      bestDist = t;
      bestPoint = { x: origin.x + dir.x * t, y: 0, z: origin.z + dir.z * t };
      bestNormal = { x: 0, y: 1, z: 0 };
    }
  }

  const reachX = Math.abs(dir.x) * maxDist + REACH_MARGIN_M;
  const reachZ = Math.abs(dir.z) * maxDist + REACH_MARGIN_M;
  for (let i = 0; i < colliders.length; i++) {
    const col = colliders[i];
    if (outOfReach(col, origin.x, origin.z, reachX, reachZ)) continue;
    if (col.kind === 'box') {
      // A turned box: the ray in the box's own frame (distances along it are the same).
      let ox = origin.x;
      let oz = origin.z;
      let ddx = dir.x;
      let ddz = dir.z;
      if (col.turn) {
        boxLocalPoint(col.turn, origin.x, origin.z, scratchLocal);
        ox = scratchLocal.x;
        oz = scratchLocal.z;
        ddx = dir.x * col.turn.cos - dir.z * col.turn.sin;
        ddz = dir.x * col.turn.sin + dir.z * col.turn.cos;
      }
      let tmin = 0;
      let tmax = maxDist;
      let hitNx = 0;
      let hitNy = 0;
      let hitNz = 0;

      if (Math.abs(ddx) < EPSILON) {
        if (ox < col.min.x || ox > col.max.x) continue;
      } else {
        const inv = 1 / ddx;
        let t1 = (col.min.x - ox) * inv;
        let t2 = (col.max.x - ox) * inv;
        let nx = -1;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
          nx = 1;
        }
        if (t1 > tmin) {
          tmin = t1;
          hitNx = nx;
          hitNy = 0;
          hitNz = 0;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) continue;
      }

      if (Math.abs(dir.y) < EPSILON) {
        if (origin.y < col.min.y || origin.y > col.max.y) continue;
      } else {
        const inv = 1 / dir.y;
        let t1 = (col.min.y - origin.y) * inv;
        let t2 = (col.max.y - origin.y) * inv;
        let ny = -1;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
          ny = 1;
        }
        if (t1 > tmin) {
          tmin = t1;
          hitNx = 0;
          hitNy = ny;
          hitNz = 0;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) continue;
      }

      if (Math.abs(ddz) < EPSILON) {
        if (oz < col.min.z || oz > col.max.z) continue;
      } else {
        const inv = 1 / ddz;
        let t1 = (col.min.z - oz) * inv;
        let t2 = (col.max.z - oz) * inv;
        let nz = -1;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
          nz = 1;
        }
        if (t1 > tmin) {
          tmin = t1;
          hitNx = 0;
          hitNy = 0;
          hitNz = nz;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) continue;
      }

      if (tmin >= 0 && tmin < bestDist) {
        bestDist = tmin;
        bestPoint = {
          x: origin.x + dir.x * tmin,
          y: origin.y + dir.y * tmin,
          z: origin.z + dir.z * tmin,
        };
        bestNormal = { x: hitNx, y: hitNy, z: hitNz };
        if (col.turn) {
          boxWorldDir(col.turn, hitNx, hitNz, scratchLocal2);
          bestNormal.x = scratchLocal2.x;
          bestNormal.z = scratchLocal2.z;
        }
      }
    } else {
      if (dir.y >= -EPSILON) continue;
      let t = (col.center.y + col.height * 0.5 - origin.y) / dir.y;
      t = clamp(t, 0, maxDist);
      for (let iter = 0; iter < 3; iter++) {
        const px = origin.x + dir.x * t;
        const pz = origin.z + dir.z * t;
        const surf = getRampSurfaceAt(col, px, pz);
        if (!surf) {
          t = -1;
          break;
        }
        t = (surf.y - origin.y) / dir.y;
      }
      if (t >= 0 && t <= maxDist && t < bestDist) {
        const px = origin.x + dir.x * t;
        const py = origin.y + dir.y * t;
        const pz = origin.z + dir.z * t;
        const surf = getRampSurfaceAt(col, px, pz);
        if (surf && Math.abs(py - surf.y) < 0.45) {
          bestDist = t;
          bestPoint = { x: px, y: surf.y, z: pz };
          bestNormal = surf.normal;
        }
      }
    }
  }

  if (bestPoint && bestNormal) {
    return { distance: bestDist, point: bestPoint, normal: bestNormal };
  }
  return null;
}

export type PropKind = 'crate' | 'barrel' | 'pole' | 'hydrant' | 'barrier' | 'cone';

export interface DynamicPropBody {
  id: number;
  kind: PropKind;
  position: Vec3;
  prevPosition: Vec3;
  /** Immutable spawn position for zero-allocation delta prop resets and rewinds. */
  homePosition: Vec3;
  rotation: Quat;
  prevRotation: Quat;
  /** Immutable spawn orientation for zero-allocation delta prop resets and rewinds. */
  homeRotation: Quat;
  velocity: Vec3;
  angularVelocity: Vec3;
  halfExtents: Vec3;
  radius: number;
  mass: number;
  hitOnce: boolean;
  /** True once a rigid joint/anchor constraint has snapped from an impact. */
  jointBroken: boolean;
  tint: [number, number, number, number];
  /** Not in the city now: neither drawn nor in anyone's way (see propStore.ts). */
  stored?: boolean;
}

// Scratch values for stepDynamicProps, so the per-prop spin allocates nothing.
const propSpinAxis = vec3.create();
const propSpinQ: Quat = { x: 0, y: 0, z: 0, w: 1 };
const propNextQ: Quat = { x: 0, y: 0, z: 0, w: 1 };

export function stepDynamicProps(
  props: DynamicPropBody[],
  arenaHalfExtent: number,
  dt: number,
): void {
  const gravity = -24;
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    if (p.stored) continue;
    vec3.copy(p.prevPosition, p.position);
    quat.copy(p.prevRotation, p.rotation);

    const speedSq = vec3.lenSq(p.velocity) + vec3.lenSq(p.angularVelocity);
    const restingY = p.halfExtents.y;
    if (p.position.y <= restingY + 0.01 && speedSq < 0.002) {
      vec3.set(p.velocity, 0, 0, 0);
      vec3.set(p.angularVelocity, 0, 0, 0);
      p.position.y = restingY;
      continue;
    }

    p.velocity.y += gravity * dt;
    p.position.x += p.velocity.x * dt;
    p.position.y += p.velocity.y * dt;
    p.position.z += p.velocity.z * dt;

    const wx = p.angularVelocity.x;
    const wy = p.angularVelocity.y;
    const wz = p.angularVelocity.z;
    const wMag = Math.hypot(wx, wy, wz);
    if (wMag > EPSILON) {
      vec3.set(propSpinAxis, wx / wMag, wy / wMag, wz / wMag);
      quat.fromAxisAngle(propSpinQ, propSpinAxis, wMag * dt);
      quat.multiply(propNextQ, propSpinQ, p.rotation);
      quat.normalize(p.rotation, propNextQ);
    }

    const minCenterY = p.halfExtents.y * 0.85;
    if (p.position.y < minCenterY) {
      p.position.y = minCenterY;
      if (p.velocity.y < -1.5) {
        p.velocity.y = -p.velocity.y * 0.38;
      } else {
        p.velocity.y = 0;
      }
      p.velocity.x *= Math.pow(0.08, dt);
      p.velocity.z *= Math.pow(0.08, dt);
      p.angularVelocity.x *= Math.pow(0.06, dt);
      p.angularVelocity.y *= Math.pow(0.12, dt);
      p.angularVelocity.z *= Math.pow(0.06, dt);
    } else {
      p.velocity.x *= Math.pow(0.75, dt);
      p.velocity.z *= Math.pow(0.75, dt);
      p.angularVelocity.x *= Math.pow(0.65, dt);
      p.angularVelocity.y *= Math.pow(0.65, dt);
      p.angularVelocity.z *= Math.pow(0.65, dt);
    }

    const bound = arenaHalfExtent - p.radius;
    if (p.position.x < -bound) {
      p.position.x = -bound;
      p.velocity.x = Math.abs(p.velocity.x) * 0.5;
    } else if (p.position.x > bound) {
      p.position.x = bound;
      p.velocity.x = -Math.abs(p.velocity.x) * 0.5;
    }
    if (p.position.z < -bound) {
      p.position.z = -bound;
      p.velocity.z = Math.abs(p.velocity.z) * 0.5;
    } else if (p.position.z > bound) {
      p.position.z = bound;
      p.velocity.z = -Math.abs(p.velocity.z) * 0.5;
    }
  }
}

export interface WheelState {
  localOffset: Vec3;
  isFront: boolean;
  sideSign: -1 | 1;
  worldHitPoint: Vec3;
  surfaceNormal: Vec3;
  hitDistance: number;
  suspensionCompression: number;
  suspensionVel: number;
  normalLoadN: number;
  grounded: boolean;
  steerAngle: number;
  spinAngle: number;
  angularVelocityRadS: number;
  camberRad: number;
  toeRad: number;
  slipRatio: number;
  slipAngleRad: number;
  /** Thermal brake disc energy (0 cool .. 1 glowing red/orange hot). */
  brakeHeat: number;
  surfaceId: SurfaceMaterialID;
  bumpOffsetM: number;
  visualYOffset: number;
}

export interface VehicleConfig {
  archetypeId: VehicleArchetypeId;
  drivetrain: DrivetrainType;
  durability: number;
  mass: number;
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
  engineForce: number;
  reverseForce: number;
  brakeForce: number;
  topSpeedMs: number;
  maxSteerRad: number;
  lateralGrip: number;
  driftGrip: number;
  /** 0..1: how much of grass's lost grip and extra drag the car keeps (off-road tyres). */
  offroadGrip?: number;
  /** Fixed sub-steps per 60 Hz simulation tick (3..6 => 180..360 Hz). */
  physicsSubSteps?: number;
  camberDeg?: { front: number; rear: number };
  toeDeg?: { front: number; rear: number };
  detachableImpulse?: { frontBumperN: number; rearBumperN: number; spoilerN: number; hoodN: number };
}

export const DEFAULT_ARCADE_CAR_CONFIG: VehicleConfig = {
  archetypeId: 'kestrel_gt',
  drivetrain: 'RWD',
  durability: 1.15,
  mass: 1420,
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
  engineForce: 18600,
  reverseForce: 10200,
  brakeForce: 24500,
  topSpeedMs: 55,
  maxSteerRad: 0.56,
  lateralGrip: 11.2,
  driftGrip: 3.1,
  physicsSubSteps: DEFAULT_VEHICLE_SUBSTEPS,
};

export function vehicleConfigFromSpec(spec: VehicleArchetypeSpec): VehicleConfig {
  return {
    archetypeId: spec.id,
    drivetrain: spec.drivetrain,
    durability: spec.durability,
    mass: spec.mass,
    halfWidth: spec.halfWidth,
    halfHeight: spec.halfHeight,
    halfLength: spec.halfLength,
    wheelRadius: spec.wheelRadius,
    wheelWidth: spec.wheelWidth,
    wheelTrackX: spec.wheelTrackX,
    wheelBaseFrontZ: spec.wheelBaseFrontZ,
    wheelBaseRearZ: spec.wheelBaseRearZ,
    suspensionRestLength: spec.suspensionRestLength,
    springStiffness: spec.springStiffness,
    damperStiffness: spec.damperStiffness,
    engineForce: spec.engineForce,
    reverseForce: spec.reverseForce,
    brakeForce: spec.brakeForce,
    topSpeedMs: spec.topSpeedMs,
    maxSteerRad: spec.maxSteerRad,
    lateralGrip: spec.lateralGrip,
    driftGrip: spec.driftGrip,
    offroadGrip: spec.offroadGrip,
    physicsSubSteps: DEFAULT_VEHICLE_SUBSTEPS,
    camberDeg: spec.rig?.camberDeg,
    toeDeg: spec.rig?.toeDeg,
    detachableImpulse: spec.rig?.detachableImpulse,
  };
}

export interface VehicleTuning {
  /** -0.25 (short accel gears) .. +0.25 (tall top-speed gears). */
  gearRatio: number;
  /** 0.75 (soft) .. 1.35 (stiff track suspension). */
  suspensionStiffness: number;
  /** -0.08 (slammed) .. +0.10 (lifted). */
  rideHeightOffset: number;
  /** -0.25 (loose/drift) .. +0.25 (planted grip). */
  driftGripBias: number;
  /** 0.80 .. 1.30 brake power scale. */
  brakeBalance: number;
}

export const DEFAULT_VEHICLE_TUNING: Readonly<VehicleTuning> = {
  gearRatio: 0,
  suspensionStiffness: 1,
  rideHeightOffset: 0,
  driftGripBias: 0,
  brakeBalance: 1,
};

export interface AgentPhysicsBody {
  position: Vec3;
  velocity: Vec3;
  mass: number;
  radius: number;
  /** Tight vehicle geometry half-extents (m) used for accurate 2D OBB car-to-car collision. */
  halfWidth?: number;
  halfLength?: number;
  stunTimer: number;
  headingRad: number;
  /** Height of the body's origin above the ground it drives on; `position.y` follows the ground (a bridge deck). */
  rideHeight?: number;
}

export const ENGINE_REDLINE_NORM = 7500 / 9000;
export const MANUAL_GEAR_TOP_FRACTIONS = [0, 0.25, 0.45, 0.66, 0.85, 1.0] as const;

/** Plain-data copy of a vehicle's dynamic state (used to survive a world rebuild). */
export interface VehicleStateSnapshot {
  position: Vec3;
  rotation: Quat;
  velocity: Vec3;
  angularVelocity: Vec3;
  health: number;
  engineHealth?: number;
  engineHeat?: number;
  nitro?: number;
  engineTempC?: number;
  disabledTimer: number;
  propsSmashed: number;
  deformLevels: [number, number, number, number];
  transmissionMode: TransmissionMode;
  manualGear: number;
  weatherGripMultiplier: number;
  difficultyDamageScale: number;
}

/** The car's full dynamic state (see `RaycastVehicle.saveDynamics`), as plain numbers for the wire. */
export interface VehicleDynamics {
  position: [number, number, number];
  rotation: [number, number, number, number];
  velocity: [number, number, number];
  angularVelocity: [number, number, number];
  steer: number;
  suspension: [number, number, number, number];
  health: number;
  engineHealth?: number;
  engineHeat?: number;
  nitro?: number;
  engineTempC?: number;
  disabledTimer: number;
  deformLevels: [number, number, number, number];
  transmissionMode: TransmissionMode;
  manualGear: number;
  reverseArmed: boolean;
  stoppedSec: number;
}

export class RaycastVehicle {
  public config: VehicleConfig;

  public readonly position: Vec3 = vec3.create(0, 1.0, 0);
  public readonly prevPosition: Vec3 = vec3.create(0, 1.0, 0);
  public readonly rotation: Quat = quat.identity();
  public readonly prevRotation: Quat = quat.identity();

  public readonly velocity: Vec3 = vec3.create(0, 0, 0);
  public readonly angularVelocity: Vec3 = vec3.create(0, 0, 0);

  public readonly wheels: [WheelState, WheelState, WheelState, WheelState];

  public visualPitch = 0;
  public visualRoll = 0;
  public steerInputSmoothed = 0;
  public forwardSpeedMs = 0;
  public isDrifting = false;
  /** Automatic box: false after braking from speed, until the car has sat still for `REVERSE_DELAY_SEC`. */
  private reverseArmed = true;
  private stoppedSec = 0;
  public groundedCount = 0;
  public propsSmashed = 0;

  // Expanded Simulation State
  public transmissionMode: TransmissionMode = 'auto';
  public manualGear = 1; // -1 = R, 0 = N, 1..5 = Forward
  public health = 100;
  public maxHealth = 100;
  public engineHealth = 100;
  public engineHeat = 0;
  public engineTempC = 86;
  public nitro = 1.0;
  public isNitroActive = false;
  public nitroLocked = false;
  /** How much more the car has just now behind another one (see `SlipstreamSystem`); 1 on its own. */
  public readonly pull = { topSpeed: 1, engine: 1 };
  public isOverRevving = false;
  public cleanShifts = 0;
  public overRevEvents = 0;
  private wasOverRevving = false;
  public disabledTimer = 0;
  public difficultyDamageScale = 1.0;
  /** A dented side pulls the car to it; null for the cars of the AI, which would only steer against it. */
  public dentPull: Readonly<DentPull> | null = null;
  public currentSurface: SurfaceType = 'asphalt';
  public weatherGripMultiplier = 1.0;
  public lastImpactDeltaV = 0;
  public readonly lastImpactPoint: Vec3 = vec3.create();
  public deformLevels: [number, number, number, number] = [0, 0, 0, 0]; // Front, Rear, Left, Right
  public detachedParts: Record<DetachablePartKey, boolean> = {
    frontBumper: false,
    rearBumper: false,
    spoiler: false,
    hood: false,
  };
  public lastPartDetachments: DetachablePartKey[] = [];
  public lastWallMaterial: SurfaceMaterialID | null = null;
  public lastScrapeIntensity = 0;
  private subStepsValue = DEFAULT_VEHICLE_SUBSTEPS;
  /** The share of this substep's drag along walls already taken: once in all, however many pieces the car touches. */
  private wallDragDone = 0;
  private bumpTravelM = 0;

  private readonly spawnPos: Vec3 = vec3.create(0, 1.0, 0);
  private readonly spawnYaw: number;

  private readonly tmpForward = vec3.create();
  private readonly tmpRight = vec3.create();
  private readonly tmpUp = vec3.create();
  private readonly tmpDown = vec3.create();
  private readonly tmpForce = vec3.create();
  private readonly tmpTorque = vec3.create();
  private readonly tmpWheelAnchor = vec3.create();
  private readonly tmpWheelR = vec3.create();
  private readonly nearbyScratch: StaticCollider[] = [];
  /** Those of them the wheels can get to in this step, in the same order, and round where: `wheelsReach` to each side. */
  private readonly underWheels: StaticCollider[] = [];
  private readonly wheelsAt = { x: 0, z: 0 };
  private wheelsReach = -1;
  private readonly hullScratch: Array<{ x: number; z: number }> = [
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
  ];

  constructor(
    spawnX = 0,
    spawnY = 0.85,
    spawnZ = 32,
    spawnYawRad = 0,
    config: VehicleConfig = DEFAULT_ARCADE_CAR_CONFIG,
  ) {
    this.config = { ...config };
    this.subSteps = config.physicsSubSteps ?? DEFAULT_VEHICLE_SUBSTEPS;
    this.spawnYaw = spawnYawRad;
    vec3.set(this.spawnPos, spawnX, spawnY, spawnZ);

    const makeWheel = (x: number, y: number, z: number, isFront: boolean, sideSign: -1 | 1): WheelState => ({
      localOffset: { x, y, z },
      isFront,
      sideSign,
      worldHitPoint: vec3.create(),
      surfaceNormal: vec3.create(0, 1, 0),
      hitDistance: config.suspensionRestLength + config.wheelRadius,
      suspensionCompression: 0.4,
      suspensionVel: 0,
      normalLoadN: (config.mass * -VEHICLE_GRAVITY) * 0.25,
      grounded: false,
      steerAngle: 0,
      spinAngle: 0,
      angularVelocityRadS: 0,
      camberRad: (((isFront ? config.camberDeg?.front ?? -1.2 : config.camberDeg?.rear ?? -0.8) * Math.PI) / 180) * sideSign,
      toeRad: (((isFront ? config.toeDeg?.front ?? 0.1 : config.toeDeg?.rear ?? 0.2) * Math.PI) / 180) * sideSign,
      slipRatio: 0,
      slipAngleRad: 0,
      brakeHeat: 0,
      surfaceId: 'dry_asphalt',
      bumpOffsetM: 0,
      visualYOffset: -0.22,
    });

    this.wheels = [
      makeWheel(-config.wheelTrackX, 0.08, config.wheelBaseFrontZ, true, -1),
      makeWheel(config.wheelTrackX, 0.08, config.wheelBaseFrontZ, true, 1),
      makeWheel(-config.wheelTrackX, 0.08, config.wheelBaseRearZ, false, -1),
      makeWheel(config.wheelTrackX, 0.08, config.wheelBaseRearZ, false, 1),
    ];

    this.reset();
  }

  public get subSteps(): number {
    return this.subStepsValue;
  }

  public set subSteps(n: number) {
    this.subStepsValue = clamp(Math.round(n), MIN_VEHICLE_SUBSTEPS, MAX_VEHICLE_SUBSTEPS);
  }

  /** Effective physics update frequency (180–360 Hz at 60 Hz sim cadence). */
  public get physicsHz(): number {
    return 60 * this.subStepsValue;
  }

  public applyArchetype(spec: VehicleArchetypeSpec): void {
    this.config = vehicleConfigFromSpec(spec);
    this.subSteps = this.config.physicsSubSteps ?? DEFAULT_VEHICLE_SUBSTEPS;
    this.wheels[0].localOffset = { x: -spec.wheelTrackX, y: WHEEL_ANCHOR_Y, z: spec.wheelBaseFrontZ };
    this.wheels[1].localOffset = { x: spec.wheelTrackX, y: WHEEL_ANCHOR_Y, z: spec.wheelBaseFrontZ };
    this.wheels[2].localOffset = { x: -spec.wheelTrackX, y: WHEEL_ANCHOR_Y, z: spec.wheelBaseRearZ };
    this.wheels[3].localOffset = { x: spec.wheelTrackX, y: WHEEL_ANCHOR_Y, z: spec.wheelBaseRearZ };
    this.repairAll();
  }

  public applyTuning(spec: VehicleArchetypeSpec, tuning: Readonly<VehicleTuning>): void {
    const base = vehicleConfigFromSpec(spec);
    const gear = clamp(tuning.gearRatio, -0.25, 0.25);
    const susp = clamp(tuning.suspensionStiffness, 0.75, 1.35);
    const ride = clamp(tuning.rideHeightOffset, -0.08, 0.1);
    const grip = clamp(tuning.driftGripBias, -0.25, 0.25);
    const brake = clamp(tuning.brakeBalance, 0.8, 1.3);

    base.topSpeedMs = spec.topSpeedMs * (1 + gear * 0.48);
    base.engineForce = spec.engineForce * (1 - gear * 0.42);
    base.reverseForce = spec.reverseForce * (1 - gear * 0.3);
    base.springStiffness = spec.springStiffness * susp;
    base.damperStiffness = spec.damperStiffness * (0.85 + (susp - 0.75) * 0.35);
    base.suspensionRestLength = Math.max(0.14, spec.suspensionRestLength + ride);
    base.lateralGrip = spec.lateralGrip * (1 + grip * 0.65);
    base.driftGrip = spec.driftGrip * (1 + grip * 0.85);
    base.brakeForce = spec.brakeForce * brake;
    this.config = base;
    this.subSteps = base.physicsSubSteps ?? DEFAULT_VEHICLE_SUBSTEPS;
  }

  public repairAll(): void {
    this.health = 100;
    this.engineHealth = 100;
    this.engineHeat = 0;
    this.engineTempC = 86;
    this.nitro = 1.0;
    this.isNitroActive = false;
    this.isOverRevving = false;
    this.wasOverRevving = false;
    this.disabledTimer = 0;
    this.deformLevels = [0, 0, 0, 0];
    this.detachedParts = { frontBumper: false, rearBumper: false, spoiler: false, hood: false };
    this.lastPartDetachments = [];
    for (let i = 0; i < 4; i++) {
      this.wheels[i].brakeHeat = 0;
      this.wheels[i].slipRatio = 0;
      this.wheels[i].slipAngleRad = 0;
      this.wheels[i].bumpOffsetM = 0;
    }
  }

  public snapshot(): VehicleStateSnapshot {
    return {
      position: vec3.clone(this.position),
      rotation: { ...this.rotation },
      velocity: vec3.clone(this.velocity),
      angularVelocity: vec3.clone(this.angularVelocity),
      health: this.health,
      engineHealth: this.engineHealth,
      engineHeat: this.engineHeat,
      nitro: this.nitro,
      engineTempC: this.engineTempC,
      disabledTimer: this.disabledTimer,
      propsSmashed: this.propsSmashed,
      deformLevels: [...this.deformLevels],
      transmissionMode: this.transmissionMode,
      manualGear: this.manualGear,
      weatherGripMultiplier: this.weatherGripMultiplier,
      difficultyDamageScale: this.difficultyDamageScale,
    };
  }

  /** Restore dynamic state captured by snapshot(); call after applyArchetype. */
  public restore(s: VehicleStateSnapshot): void {
    vec3.copy(this.position, s.position);
    vec3.copy(this.prevPosition, s.position);
    quat.copy(this.rotation, s.rotation);
    quat.copy(this.prevRotation, s.rotation);
    vec3.copy(this.velocity, s.velocity);
    vec3.copy(this.angularVelocity, s.angularVelocity);
    this.health = s.health;
    this.engineHealth = s.engineHealth ?? 100;
    this.engineHeat = s.engineHeat ?? 0;
    this.nitro = s.nitro ?? 1.0;
    this.engineTempC = s.engineTempC ?? 86;
    this.isNitroActive = false;
    this.isOverRevving = false;
    this.wasOverRevving = false;
    this.disabledTimer = s.disabledTimer;
    this.propsSmashed = s.propsSmashed;
    this.deformLevels = [...s.deformLevels];
    this.transmissionMode = s.transmissionMode;
    this.manualGear = s.manualGear;
    this.weatherGripMultiplier = s.weatherGripMultiplier;
    this.difficultyDamageScale = s.difficultyDamageScale;
  }

  /**
   * Everything a step reads from the car besides its inputs and the world, so
   * that loading it and replaying the same inputs gives the same result: the
   * server's correction and the client's replay of unacknowledged inputs.
   */
  public saveDynamics(): VehicleDynamics {
    const out: VehicleDynamics = {
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      velocity: [0, 0, 0],
      angularVelocity: [0, 0, 0],
      steer: 0,
      suspension: [0, 0, 0, 0],
      health: 100,
      engineHealth: 100,
      engineHeat: 0,
      nitro: 1.0,
      engineTempC: 86,
      disabledTimer: 0,
      deformLevels: [0, 0, 0, 0],
      transmissionMode: 'auto',
      manualGear: 1,
      reverseArmed: true,
      stoppedSec: 0,
    };
    this.writeDynamicsInto(out);
    return out;
  }

  public writeDynamicsInto(out: VehicleDynamics): void {
    out.position[0] = this.position.x;
    out.position[1] = this.position.y;
    out.position[2] = this.position.z;
    out.rotation[0] = this.rotation.x;
    out.rotation[1] = this.rotation.y;
    out.rotation[2] = this.rotation.z;
    out.rotation[3] = this.rotation.w;
    out.velocity[0] = this.velocity.x;
    out.velocity[1] = this.velocity.y;
    out.velocity[2] = this.velocity.z;
    out.angularVelocity[0] = this.angularVelocity.x;
    out.angularVelocity[1] = this.angularVelocity.y;
    out.angularVelocity[2] = this.angularVelocity.z;
    out.steer = this.steerInputSmoothed;
    for (let i = 0; i < 4; i++) out.suspension[i] = this.wheels[i].suspensionCompression;
    out.health = this.health;
    out.engineHealth = this.engineHealth;
    out.engineHeat = this.engineHeat;
    out.nitro = this.nitro;
    out.engineTempC = this.engineTempC;
    out.disabledTimer = this.disabledTimer;
    for (let i = 0; i < 4; i++) out.deformLevels[i] = this.deformLevels[i];
    out.transmissionMode = this.transmissionMode;
    out.manualGear = this.manualGear;
    out.reverseArmed = this.reverseArmed;
    out.stoppedSec = this.stoppedSec;
  }

  public loadDynamics(d: VehicleDynamics): void {
    vec3.set(this.position, d.position[0], d.position[1], d.position[2]);
    vec3.copy(this.prevPosition, this.position);
    this.rotation.x = d.rotation[0];
    this.rotation.y = d.rotation[1];
    this.rotation.z = d.rotation[2];
    this.rotation.w = d.rotation[3];
    quat.copy(this.prevRotation, this.rotation);
    vec3.set(this.velocity, d.velocity[0], d.velocity[1], d.velocity[2]);
    vec3.set(this.angularVelocity, d.angularVelocity[0], d.angularVelocity[1], d.angularVelocity[2]);
    quat.getForward(this.tmpForward, this.rotation);
    this.forwardSpeedMs = vec3.dot(this.velocity, this.tmpForward);
    this.steerInputSmoothed = d.steer;
    for (let i = 0; i < 4; i++) this.wheels[i].suspensionCompression = d.suspension[i];
    this.health = d.health;
    this.engineHealth = d.engineHealth ?? 100;
    this.engineHeat = d.engineHeat ?? 0;
    this.nitro = d.nitro ?? 1.0;
    this.engineTempC = d.engineTempC ?? 86;
    this.disabledTimer = d.disabledTimer;
    this.deformLevels = [...d.deformLevels];
    this.transmissionMode = d.transmissionMode;
    this.manualGear = d.manualGear;
    this.reverseArmed = d.reverseArmed;
    this.stoppedSec = d.stoppedSec;
  }

  public shiftUp(): void {
    if (this.transmissionMode !== 'manual') return;
    if (this.manualGear < 5) {
      if (this.manualGear >= 1) {
        const gearTop = Math.max(1, this.config.topSpeedMs * (MANUAL_GEAR_TOP_FRACTIONS[this.manualGear] ?? 1));
        const ratio = this.forwardSpeedMs / gearTop;
        if (ratio >= 0.52 && !this.isOverRevving && this.engineHeat < 0.7) {
          this.cleanShifts++;
        }
      }
      this.manualGear++;
    }
  }

  public shiftDown(): void {
    if (this.transmissionMode !== 'manual') return;
    if (this.manualGear > -1) {
      this.manualGear--;
    }
  }

  public reset(x = this.spawnPos.x, y = this.spawnPos.y, z = this.spawnPos.z, yaw = this.spawnYaw): void {
    vec3.set(this.position, x, y, z);
    vec3.set(this.prevPosition, x, y, z);
    quat.fromEulerYXZ(this.rotation, yaw, 0, 0);
    quat.copy(this.prevRotation, this.rotation);
    vec3.set(this.velocity, 0, 0, 0);
    vec3.set(this.angularVelocity, 0, 0, 0);
    this.visualPitch = 0;
    this.visualRoll = 0;
    this.reverseArmed = true;
    this.stoppedSec = 0;
    this.steerInputSmoothed = 0;
    this.forwardSpeedMs = 0;
    this.isDrifting = false;
    this.health = 100;
    this.engineHealth = 100;
    this.engineHeat = 0;
    this.engineTempC = 86;
    this.nitro = 1.0;
    this.isNitroActive = false;
    this.pull.topSpeed = this.pull.engine = 1;
    this.isOverRevving = false;
    this.wasOverRevving = false;
    this.cleanShifts = 0;
    this.overRevEvents = 0;
    this.disabledTimer = 0;
    this.manualGear = 1;
    this.lastImpactDeltaV = 0;
    this.lastWallMaterial = null;
    this.lastScrapeIntensity = 0;
    this.bumpTravelM = 0;
    this.deformLevels = [0, 0, 0, 0];
    this.detachedParts = { frontBumper: false, rearBumper: false, spoiler: false, hood: false };
    this.lastPartDetachments = [];
    for (let i = 0; i < 4; i++) {
      this.wheels[i].brakeHeat = 0;
      this.wheels[i].slipRatio = 0;
      this.wheels[i].slipAngleRad = 0;
      this.wheels[i].angularVelocityRadS = 0;
      this.wheels[i].bumpOffsetM = 0;
      this.wheels[i].surfaceId = 'dry_asphalt';
    }
  }

  /**
   * Settles the vehicle onto the queried ground height with steady-state static
   * suspension compression in a single step (for Fast Travel drops and live swaps).
   */
  public settleToGroundHeight(
    x: number,
    z: number,
    yawRad: number,
    groundHeightAt: (x: number, z: number, y?: number) => number,
    hintY?: number,
  ): void {
    const groundY = groundHeightAt(x, z, hintY ?? this.position.y);
    const staticComp = clamp((this.config.mass * -VEHICLE_GRAVITY) / (4 * this.config.springStiffness), 0, 1);
    const restHeight = restRideHeight(this.config);
    const bodyY = groundY + restHeight;

    vec3.set(this.position, x, bodyY, z);
    vec3.set(this.prevPosition, x, bodyY, z);
    quat.fromEulerYXZ(this.rotation, yawRad, 0, 0);
    quat.copy(this.prevRotation, this.rotation);
    vec3.set(this.velocity, 0, 0, 0);
    vec3.set(this.angularVelocity, 0, 0, 0);
    this.visualPitch = 0;
    this.visualRoll = 0;
    this.forwardSpeedMs = 0;
    this.isDrifting = false;
    this.steerInputSmoothed = 0;
    this.groundedCount = 4;

    const springLen = this.config.suspensionRestLength * (1 - staticComp);
    const loadPerWheel = (this.config.mass * -VEHICLE_GRAVITY) * 0.25;
    const cy = Math.cos(yawRad);
    const sy = Math.sin(yawRad);

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.suspensionCompression = staticComp;
      w.suspensionVel = 0;
      w.normalLoadN = loadPerWheel;
      w.grounded = true;
      w.steerAngle = 0;
      w.angularVelocityRadS = 0;
      w.slipRatio = 0;
      w.slipAngleRad = 0;
      w.bumpOffsetM = 0;
      w.hitDistance = springLen + this.config.wheelRadius;
      w.visualYOffset = w.localOffset.y - springLen;
      vec3.set(w.surfaceNormal, 0, 1, 0);
      const wx = x + w.localOffset.x * cy + w.localOffset.z * sy;
      const wz = z - w.localOffset.x * sy + w.localOffset.z * cy;
      vec3.set(w.worldHitPoint, wx, groundY, wz);
    }
  }

  public applyDamageImpulse(deltaV: number, contactNormalX = 0, contactNormalZ = 0): void {
    this.lastImpactDeltaV = Math.max(this.lastImpactDeltaV, deltaV);
    if (deltaV <= 5.0) return;

    const rawDamage = ((deltaV - 5.0) * 1.9 * this.difficultyDamageScale) / Math.max(0.5, this.config.durability);
    this.health = Math.max(0, this.health - rawDamage);

    // Local quadrant deformation tracking (Front=0, Rear=1, Left=2, Right=3)
    quat.getForward(this.tmpForward, this.rotation);
    quat.getRight(this.tmpRight, this.rotation);
    // contactNormal points from the car toward what it hit, so a positive dot
    // with forward means the nose took the hit.
    const fDot = contactNormalX * this.tmpForward.x + contactNormalZ * this.tmpForward.z;
    const rDot = contactNormalX * this.tmpRight.x + contactNormalZ * this.tmpRight.z;
    const mag = clamp(rawDamage / 35, 0.08, 0.45);
    if (fDot > 0.35) this.deformLevels[0] = clamp(this.deformLevels[0] + mag, 0, 1);
    else if (fDot < -0.35) this.deformLevels[1] = clamp(this.deformLevels[1] + mag, 0, 1);
    if (rDot < -0.35) this.deformLevels[2] = clamp(this.deformLevels[2] + mag, 0, 1);
    else if (rDot > 0.35) this.deformLevels[3] = clamp(this.deformLevels[3] + mag, 0, 1);

    // Evaluate detachable modular part thresholds against impact Newtons.
    const impactForceN = deltaV * this.config.mass * 0.95;
    const imp = this.config.detachableImpulse;
    const fThresh = imp?.frontBumperN ?? 22000;
    const rThresh = imp?.rearBumperN ?? 22000;
    const sThresh = imp?.spoilerN ?? 16000;
    const hThresh = imp?.hoodN ?? 28000;
    if (fDot > 0.35) {
      if (!this.detachedParts.frontBumper && impactForceN >= fThresh) {
        this.detachedParts.frontBumper = true;
        this.lastPartDetachments.push('frontBumper');
      }
      if (!this.detachedParts.hood && impactForceN >= hThresh) {
        this.detachedParts.hood = true;
        this.lastPartDetachments.push('hood');
      }
    } else if (fDot < -0.35) {
      if (!this.detachedParts.rearBumper && impactForceN >= rThresh) {
        this.detachedParts.rearBumper = true;
        this.lastPartDetachments.push('rearBumper');
      }
      if (!this.detachedParts.spoiler && impactForceN >= sThresh) {
        this.detachedParts.spoiler = true;
        this.lastPartDetachments.push('spoiler');
      }
    }

    if (this.health <= 0 && this.disabledTimer <= 0) {
      this.disabledTimer = 2.6;
    }
  }

  public step(
    inputs: { throttle: number; brake: number; steer: number; handbrake: boolean; nitro?: boolean },
    collidersOrGrid: readonly StaticCollider[] | SpatialHashGrid,
    props: DynamicPropBody[] | PropGrid,
    arenaHalfExtent: number,
    dt: number,
    surfaceAt?: (x: number, z: number, y?: number) => SurfaceType,
    surfaceMaterialAt?: SurfaceMaterialResolver,
    subStepsOverride?: number,
  ): void {
    this.lastImpactDeltaV = 0;
    this.lastPartDetachments.length = 0;
    // A scrape along a wall touches it on and off: it sparks and sounds on over the gaps.
    this.lastScrapeIntensity = this.lastScrapeIntensity > 0.12 ? this.lastScrapeIntensity * SCRAPE_HOLD : 0;
    if (this.lastScrapeIntensity === 0) this.lastWallMaterial = null;
    // Capture start-of-tick transforms once so frame `alpha` interpolates cleanly across all sub-steps.
    vec3.copy(this.prevPosition, this.position);
    quat.copy(this.prevRotation, this.rotation);

    if (this.disabledTimer > 0) {
      this.disabledTimer -= dt;
      if (this.disabledTimer <= 0) {
        this.disabledTimer = 0;
        this.health = 50; // Roadside tow repair
        this.engineHealth = Math.max(this.engineHealth, 65);
        this.engineHeat = 0;
        this.isOverRevving = false;
        this.wasOverRevving = false;
      }
    }

    const colliders =
      collidersOrGrid instanceof SpatialHashGrid
        ? collidersOrGrid.near(this.position.x, this.position.z, 26, this.nearbyScratch)
        : collidersOrGrid;
    this.gatherUnderWheels(colliders);

    const steps =
      subStepsOverride !== undefined
        ? clamp(Math.round(subStepsOverride), 1, MAX_VEHICLE_SUBSTEPS)
        : this.subStepsValue;
    const subDt = dt / steps;
    for (let s = 0; s < steps; s++) {
      this.stepSubstep(inputs, colliders, arenaHalfExtent, subDt, surfaceAt, surfaceMaterialAt);
    }

    this.resolvePropCollisions(props);
  }

  /** Downtown hundreds of colliders are near, and a car's wheels look down on them up to twelve times a step: once is enough to leave out all that is too far off. */
  private gatherUnderWheels(colliders: readonly StaticCollider[]): void {
    const { x, z } = this.position;
    this.wheelsAt.x = x;
    this.wheelsAt.z = z;
    this.wheelsReach = this.config.halfLength + this.config.halfWidth + WHEELS_SLACK_M;
    // To be left out for sure, not by rounding.
    const reach = this.wheelsReach + REACH_MARGIN_M;
    this.underWheels.length = 0;
    for (let i = 0; i < colliders.length; i++) if (!outOfReach(colliders[i], x, z, reach, reach)) this.underWheels.push(colliders[i]);
  }

  /** What a ray of this length from here may hit: the few gathered for the step, or all of them for a car thrown further than that. */
  private rayColliders(from: Readonly<Vec3>, length: number, all: readonly StaticCollider[]): readonly StaticCollider[] {
    const off = Math.max(Math.abs(from.x - this.wheelsAt.x), Math.abs(from.z - this.wheelsAt.z));
    return off + length + REACH_MARGIN_M <= this.wheelsReach ? this.underWheels : all;
  }

  private stepSubstep(
    inputs: { throttle: number; brake: number; steer: number; handbrake: boolean; nitro?: boolean },
    colliders: readonly StaticCollider[],
    arenaHalfExtent: number,
    dt: number,
    surfaceAt?: (x: number, z: number, y?: number) => SurfaceType,
    surfaceMaterialAt?: SurfaceMaterialResolver,
  ): void {
    // A wrecked (disabled) vehicle ignores driver input and is dragged to a halt
    // by the tow drag below. It must never fall into the automatic reverse branch.
    const disabled = this.disabledTimer > 0;
    const effThrottle = disabled ? 0 : inputs.throttle;
    const effBrake = disabled ? 0 : inputs.brake;
    const effHandbrake = disabled ? false : inputs.handbrake;

    this.currentSurface = surfaceAt ? surfaceAt(this.position.x, this.position.z, this.position.y) : 'asphalt';
    const awdBonus = this.config.drivetrain === 'AWD' ? 0.12 : 0;
    const offroad = this.config.offroadGrip ?? 0;

    const cfg = this.config;
    const gravity = VEHICLE_GRAVITY;

    quat.getForward(this.tmpForward, this.rotation);
    quat.getRight(this.tmpRight, this.rotation);
    quat.getUp(this.tmpUp, this.rotation);

    vec3.set(
      this.tmpDown,
      -this.tmpUp.x * 0.55,
      lerp(-1, -this.tmpUp.y, 0.55),
      -this.tmpUp.z * 0.55,
    );
    vec3.normalize(this.tmpDown, this.tmpDown);

    vec3.set(this.tmpForce, 0, cfg.mass * gravity, 0);
    vec3.set(this.tmpTorque, 0, 0, 0);

    const rayMax = cfg.suspensionRestLength + cfg.wheelRadius;
    this.groundedCount = 0;

    const steerRate = Math.abs(inputs.steer) > 0.05 ? 9.5 : 13.0;
    this.steerInputSmoothed = lerp(this.steerInputSmoothed, inputs.steer, 1 - Math.exp(-steerRate * dt));

    const speedAbs = vec3.len(this.velocity);
    const speedNorm = clamp(speedAbs / cfg.topSpeedMs, 0, 1);
    const maxSteerAngle = lerp(cfg.maxSteerRad, cfg.maxSteerRad * 0.44, Math.pow(speedNorm, 0.75));
    this.forwardSpeedMs = vec3.dot(this.velocity, this.tmpForward);
    const pulled = this.dentPull ? dentSteer(this.deformLevels, this.forwardSpeedMs, this.dentPull) : 0;
    const steer = clamp(this.steerInputSmoothed + pulled, -1, 1);
    const frontSteerAngle = steer * maxSteerAngle;
    const lateralSpeed = vec3.dot(this.velocity, this.tmpRight);
    const yawRate = vec3.dot(this.angularVelocity, this.tmpUp);
    this.bumpTravelM += Math.abs(this.forwardSpeedMs) * dt;

    let wheelGripSum = 0;
    let wheelDragSum = 0;
    let wheelLoadSum = 0;

    const baseFrontCamber = ((cfg.camberDeg?.front ?? -1.2) * Math.PI) / 180;
    const baseRearCamber = ((cfg.camberDeg?.rear ?? -0.8) * Math.PI) / 180;
    const baseFrontToe = ((cfg.toeDeg?.front ?? 0.1) * Math.PI) / 180;
    const baseRearToe = ((cfg.toeDeg?.rear ?? 0.2) * Math.PI) / 180;

    const brakingActive =
      (effBrake > 0.02 && this.forwardSpeedMs > 1.8) ||
      (effHandbrake && Math.abs(this.forwardSpeedMs) > 1.0);

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const worldAnchor = this.tmpWheelAnchor;
      quat.rotateVec3(worldAnchor, this.rotation, w.localOffset);
      const rVec = this.tmpWheelR;
      vec3.copy(rVec, worldAnchor);
      vec3.add(worldAnchor, worldAnchor, this.position);

      const hit = raycastWorld(worldAnchor, this.tmpDown, rayMax, this.rayColliders(worldAnchor, rayMax, colliders));
      w.steerAngle = w.isFront ? frontSteerAngle : 0;

      if (hit) {
        this.groundedCount++;
        w.grounded = true;
        w.hitDistance = hit.distance;
        vec3.copy(w.worldHitPoint, hit.point);
        vec3.copy(w.surfaceNormal, hit.normal);

        // Per-wheel SurfaceMaterialID lookup (drives grip, drag, high-freq kerb bumps, audio & VFX).
        let surfId: SurfaceMaterialID;
        let zoneFrictionMul = 1.0;
        let zoneRollingDrag: number | undefined;
        if (surfaceMaterialAt) {
          const matRes = surfaceMaterialAt(hit.point.x, hit.point.z, hit.point.y);
          surfId = matRes.surfaceId;
          if (matRes.frictionMul !== undefined) zoneFrictionMul = matRes.frictionMul;
          zoneRollingDrag = matRes.rollingResistance;
        } else {
          const st = surfaceAt ? surfaceAt(hit.point.x, hit.point.z, hit.point.y) : this.currentSurface;
          surfId = st === 'water' ? 'water' : st === 'grass' ? 'grass' : st === 'sidewalk' ? 'concrete' : 'dry_asphalt';
        }
        w.surfaceId = surfId;
        const spec = SURFACE_MATERIAL_SPECS[surfId];

        const currentLength = clamp(hit.distance - cfg.wheelRadius, 0, cfg.suspensionRestLength);
        const compression = clamp(
          (cfg.suspensionRestLength - currentLength) / cfg.suspensionRestLength,
          0,
          1,
        );
        const compressionVel = (compression - w.suspensionCompression) / dt;
        w.suspensionCompression = compression;
        w.suspensionVel = compressionVel;

        // High-frequency kerb / rumble-strip / gravel sinusoidal suspension jitter.
        const freq = surfId === 'rumble_strip' ? 14.0 : 9.0;
        const speedFactor = clamp(Math.abs(this.forwardSpeedMs) / 8, 0, 1);
        const bumpVal =
          spec.bumpAmplitudeM * speedFactor * Math.sin(this.bumpTravelM * freq + i * 1.45);
        w.bumpOffsetM = bumpVal;

        const springForce = compression * cfg.springStiffness;
        const damperForce = compressionVel * cfg.damperStiffness * cfg.suspensionRestLength;
        const bumpForce = bumpVal * cfg.springStiffness * 0.42;
        const normalForce = clamp(springForce + damperForce + bumpForce, 0, cfg.mass * 44);
        w.normalLoadN = normalForce;

        const fDirX = lerp(hit.normal.x, 0, 0.25);
        const fDirY = lerp(hit.normal.y, 1, 0.25);
        const fDirZ = lerp(hit.normal.z, 0, 0.25);
        const fx = fDirX * normalForce;
        const fy = fDirY * normalForce;
        const fz = fDirZ * normalForce;

        this.tmpForce.x += fx;
        this.tmpForce.y += fy;
        this.tmpForce.z += fz;

        this.tmpTorque.x += (rVec.y * fz - rVec.z * fy) * 0.65;
        this.tmpTorque.z += (rVec.x * fy - rVec.y * fx) * 0.65;

        w.visualYOffset = -currentLength + w.localOffset.y + bumpVal * 0.65;

        // Accumulate grip & drag weighted by wheel normal load.
        let wheelGrip = spec.gripMultiplier * zoneFrictionMul;
        if (surfId === 'grass' || surfId === 'gravel' || surfId === 'sand') {
          wheelGrip = Math.min(1.0, wheelGrip + awdBonus + (1 - wheelGrip - awdBonus) * offroad);
        } else if (surfId === 'water') {
          wheelGrip += awdBonus;
        }
        const rawRoll = zoneRollingDrag ?? spec.rollingResistance;
        const wheelDragMul =
          surfId === 'water'
            ? 2.8
            : surfId === 'grass' || surfId === 'gravel' || surfId === 'sand'
              ? 1 + (rawRoll / 0.012 - 1) * 0.085 * (1 - offroad)
              : 1 + Math.max(0, rawRoll - 0.012) * 2.5;
        wheelGripSum += wheelGrip * normalForce;
        wheelDragSum += wheelDragMul * normalForce;
        wheelLoadSum += normalForce;

        // Lateral slip angle at wheel contact patch (steering vs velocity vector at corner).
        const cornerLatV = lateralSpeed + yawRate * -w.localOffset.z;
        const patchHeadingAngle = Math.atan2(cornerLatV, Math.max(Math.abs(this.forwardSpeedMs), 1.5));
        w.slipAngleRad = clamp(
          (w.isFront ? -w.steerAngle : 0) + patchHeadingAngle,
          -1.4,
          1.4,
        );
      } else {
        w.grounded = false;
        w.hitDistance = rayMax;
        w.normalLoadN = 0;
        w.bumpOffsetM = 0;
        w.suspensionVel = (0 - w.suspensionCompression) * 10;
        w.suspensionCompression = lerp(w.suspensionCompression, 0, 10 * dt);
        w.visualYOffset = -cfg.suspensionRestLength + w.localOffset.y;
        w.slipAngleRad = 0;
      }

      // Dynamic camber (bump gain + roll compensation) & toe.
      const baseCamber = w.isFront ? baseFrontCamber : baseRearCamber;
      const baseToe = w.isFront ? baseFrontToe : baseRearToe;
      w.camberRad = baseCamber * w.sideSign - w.suspensionCompression * 0.038 * w.sideSign + this.visualRoll * 0.25;
      w.toeRad = baseToe * w.sideSign + w.steerAngle;

      // Wheel angular spin & longitudinal slip ratio (wheelspin under throttle / lockup under hard braking).
      const wheelNominalOmega = -this.forwardSpeedMs / cfg.wheelRadius;
      const drivenWheel =
        cfg.drivetrain === 'AWD' || (cfg.drivetrain === 'FWD' && w.isFront) || (cfg.drivetrain === 'RWD' && !w.isFront);
      let wheelSlipImpulse = 0;
      if (!disabled && drivenWheel && effThrottle > 0.05 && w.grounded) {
        const surfGrip = SURFACE_MATERIAL_SPECS[w.surfaceId].gripMultiplier;
        wheelSlipImpulse = effThrottle * (1.25 - clamp(surfGrip, 0.35, 1.0)) * 22.0;
      }
      const lockupScale = !disabled && effHandbrake && !w.isFront ? 0.12 : !disabled && brakingActive ? 0.62 : 1.0;
      w.angularVelocityRadS = wheelNominalOmega * lockupScale - Math.sign(this.forwardSpeedMs || 1) * wheelSlipImpulse;
      w.spinAngle += w.angularVelocityRadS * dt;

      const wheelRimLinearMs = -w.angularVelocityRadS * cfg.wheelRadius;
      w.slipRatio = w.grounded
        ? clamp((wheelRimLinearMs - this.forwardSpeedMs) / Math.max(Math.abs(this.forwardSpeedMs), 3.0), -1, 1)
        : 0;

      // Rotor thermal buildup under braking/handbrake + speed-scaled airflow cooling.
      const brakeLoad = !disabled
        ? (effBrake > 0.02 && this.forwardSpeedMs > 1.8 ? effBrake * (w.isFront ? 1.0 : 0.72) : 0) +
          (effHandbrake && !w.isFront ? 0.78 : 0)
        : 0;
      const heatIn = brakeLoad * clamp(speedAbs / 28, 0.1, 1.65) * 0.62;
      const coolOut = (0.14 + clamp(speedAbs / 45, 0, 0.38)) * (0.25 + w.brakeHeat);
      w.brakeHeat = clamp(w.brakeHeat + (heatIn - coolOut) * dt, 0, 1);
    }

    const avgWheelGrip = wheelLoadSum > EPSILON ? wheelGripSum / wheelLoadSum : 1.0;
    const surfaceDrag = wheelLoadSum > EPSILON ? wheelDragSum / wheelLoadSum : 1.0;
    const totalGripScale = clamp(avgWheelGrip * this.weatherGripMultiplier, 0.35, 1.15);

    const enginePowerScale = this.engineHealth < 100 ? 0.8 + (0.2 * this.engineHealth) / 100 : 1;
    const engineForceScale = this.engineHealth < 100 ? 0.84 + (0.16 * this.engineHealth) / 100 : 1;
    const wantNitro =
      !disabled &&
      !this.nitroLocked &&
      Boolean(inputs.nitro) &&
      effThrottle > 0.15 &&
      this.forwardSpeedMs > -1.0 &&
      this.nitro > 0.02;
    this.isNitroActive = wantNitro;
    if (wantNitro) {
      this.nitro = Math.max(0, this.nitro - 0.24 * dt);
    } else if (!disabled && !this.nitroLocked) {
      const recharge = (this.isDrifting ? 0.14 : 0.045) + (effBrake > 0.2 ? 0.04 : 0);
      this.nitro = clamp(this.nitro + recharge * dt, 0, 1);
    }

    const effectiveTopSpeed = cfg.topSpeedMs * enginePowerScale * (wantNitro ? 1.14 : 1) * this.pull.topSpeed;
    const effectiveEngineForce = cfg.engineForce * engineForceScale * (wantNitro ? 1.38 : 1) * this.pull.engine;

    if (this.transmissionMode === 'manual' && this.manualGear >= 1 && !disabled) {
      const gearCeiling = Math.max(1, effectiveTopSpeed * (MANUAL_GEAR_TOP_FRACTIONS[this.manualGear] ?? 1.0));
      const revRatio = this.forwardSpeedMs / gearCeiling;
      const overRev = revRatio >= ENGINE_REDLINE_NORM && (effThrottle > 0.25 || revRatio >= 0.96);
      this.isOverRevving = overRev;
      if (overRev) {
        if (!this.wasOverRevving) this.overRevEvents++;
        this.wasOverRevving = true;
        this.engineHeat = clamp(this.engineHeat + 0.42 * dt, 0, 1.25);
        if (this.engineHeat >= 1.0) {
          this.engineHealth = Math.max(20, this.engineHealth - 8.5 * dt);
        }
      } else {
        this.wasOverRevving = false;
        this.engineHeat = Math.max(0, this.engineHeat - 0.18 * dt);
      }
    } else {
      this.isOverRevving = false;
      this.wasOverRevving = false;
      this.engineHeat = Math.max(0, this.engineHeat - 0.22 * dt);
    }

    const targetTempC =
      82 +
      effThrottle * 14 +
      speedNorm * 8 +
      (wantNitro ? 16 : 0) +
      this.engineHeat * 26 -
      (this.isOverRevving ? 0 : speedNorm * 4);
    const tempRate = targetTempC > this.engineTempC ? 0.5 : 0.28;
    this.engineTempC = clamp(lerp(this.engineTempC, targetTempC, 1 - Math.exp(-tempRate * dt)), 65, 132);

    if (this.groundedCount > 0) {
      const tractionScale = (0.4 + 0.6 * (this.groundedCount / 4)) * Math.min(1.05, totalGripScale + 0.15);

      let longForce = 0;
      if (this.transmissionMode === 'manual') {
        // Manual Gear Curve (-1=R, 0=N, 1..5=Forward)
        if (this.manualGear === -1) {
          if (effThrottle > 0.01 && this.forwardSpeedMs > -22) {
            longForce -= cfg.reverseForce * effThrottle;
          }
          if (effBrake > 0.01) {
            longForce += Math.sign(-this.forwardSpeedMs) * cfg.brakeForce * effBrake;
          }
        } else if (this.manualGear === 0) {
          if (effBrake > 0.01 && Math.abs(this.forwardSpeedMs) > 0.4) {
            longForce -= Math.sign(this.forwardSpeedMs) * cfg.brakeForce * effBrake;
          }
        } else {
          const gearMaxSpeed = effectiveTopSpeed * (MANUAL_GEAR_TOP_FRACTIONS[this.manualGear] ?? 1.0);
          const gearPowerBoost = 1.25 - this.manualGear * 0.08;
          if (effThrottle > 0.01) {
            if (this.forwardSpeedMs < gearMaxSpeed) {
              const ratio = clamp(this.forwardSpeedMs / gearMaxSpeed, 0, 1);
              longForce += effectiveEngineForce * gearPowerBoost * effThrottle * (1 - Math.pow(ratio, 2.5));
            } else {
              // Rev limiter drag above current gear ceiling
              longForce -= (this.forwardSpeedMs - gearMaxSpeed) * cfg.mass * 1.8;
            }
          }
          if (effBrake > 0.01 && this.forwardSpeedMs > 0.5) {
            longForce -= cfg.brakeForce * effBrake;
          }
        }
      } else {
        // Automatic Arcade Mode
        if (effThrottle > 0.01) {
          if (this.forwardSpeedMs < -2.0) {
            longForce += cfg.brakeForce * effThrottle;
          } else {
            const topRatio = clamp(this.forwardSpeedMs / effectiveTopSpeed, 0, 1);
            const accelCurve = 1.0 - Math.pow(topRatio, 2.2);
            longForce += effectiveEngineForce * effThrottle * accelCurve;
          }
        }

        if (effBrake > 0.01) {
          if (this.forwardSpeedMs > 1.8) {
            longForce -= cfg.brakeForce * effBrake;
            this.reverseArmed = false;
            this.stoppedSec = 0;
          } else if (!this.reverseArmed) {
            // Braked down from speed: come to a full stop and pause before reverse
            // engages, instead of rolling straight on into reverse.
            longForce -= this.forwardSpeedMs * cfg.mass * COAST_HOLD_RATE * 2;
            this.stoppedSec = Math.abs(this.forwardSpeedMs) < 0.3 ? this.stoppedSec + dt : 0;
            if (this.stoppedSec >= REVERSE_DELAY_SEC) this.reverseArmed = true;
          } else if (this.forwardSpeedMs > -22) {
            longForce -= cfg.reverseForce * effBrake;
          }
        } else {
          this.reverseArmed = true;
          this.stoppedSec = 0;
        }
      }

      if (effHandbrake && Math.abs(this.forwardSpeedMs) > 1.0) {
        longForce -= Math.sign(this.forwardSpeedMs) * cfg.brakeForce * 0.42;
      }

      // Surface drag + rolling resistance (wrecked cars get a heavy tow drag instead)
      if (disabled) {
        longForce -= this.forwardSpeedMs * cfg.mass * 1.6;
      } else if (effThrottle < 0.01 && effBrake < 0.01) {
        // Light rolling drag at speed; near a standstill the brakes hold, so a car
        // that just stopped (or backed up) settles instead of creeping on.
        const hold = Math.abs(this.forwardSpeedMs) < COAST_HOLD_SPEED_MS ? COAST_HOLD_RATE : 0.09 * surfaceDrag;
        longForce -= this.forwardSpeedMs * cfg.mass * hold;
      } else if (surfaceDrag > 1.05) {
        longForce -= this.forwardSpeedMs * cfg.mass * 0.25 * (surfaceDrag - 1);
      }

      this.tmpForce.x += this.tmpForward.x * longForce * tractionScale;
      this.tmpForce.y += this.tmpForward.y * longForce * tractionScale;
      this.tmpForce.z += this.tmpForward.z * longForce * tractionScale;

      const driftActive =
        (effHandbrake && Math.abs(this.forwardSpeedMs) > 6.0) ||
        (Math.abs(lateralSpeed) > 5.5 && Math.abs(this.forwardSpeedMs) > 9.0);
      this.isDrifting = driftActive;

      const baseLateralGrip = effHandbrake ? cfg.driftGrip : cfg.lateralGrip;
      const latKillAccel = -lateralSpeed * baseLateralGrip * totalGripScale * (0.4 + 0.6 * (this.groundedCount / 4));
      this.tmpForce.x += this.tmpRight.x * latKillAccel * cfg.mass;
      this.tmpForce.z += this.tmpRight.z * latKillAccel * cfg.mass;

      const forwardSign = this.forwardSpeedMs >= -0.5 ? 1 : -1;
      const steerSpeedFactor = clamp(Math.abs(this.forwardSpeedMs) / 7.5, 0, 1);
      const drivetrainYawFactor = cfg.drivetrain === 'FWD' ? 0.92 : cfg.drivetrain === 'RWD' ? 1.06 : 1.0;
      const driftTurnBoost = effHandbrake ? 1.38 : 1.0;
      const targetYawRate =
        steer *
        2.95 *
        steerSpeedFactor *
        forwardSign *
        driftTurnBoost *
        drivetrainYawFactor *
        clamp(totalGripScale, 0.62, 1.05) *
        lerp(1.0, 0.65, speedNorm);

      const currentYaw = vec3.dot(this.angularVelocity, this.tmpUp);
      const yawAccel = (targetYawRate - currentYaw) * (effHandbrake ? 10.0 : 14.5);
      const yawTorqueScale = cfg.mass * 0.64;
      this.tmpTorque.x += this.tmpUp.x * yawAccel * yawTorqueScale;
      this.tmpTorque.y += this.tmpUp.y * yawAccel * yawTorqueScale;
      this.tmpTorque.z += this.tmpUp.z * yawAccel * yawTorqueScale;
    } else {
      this.isDrifting = false;
      const pitchErr = this.tmpForward.y;
      const rollErr = -this.tmpRight.y;
      this.angularVelocity.x = lerp(this.angularVelocity.x, -pitchErr * 1.4, 2.2 * dt);
      this.angularVelocity.z = lerp(this.angularVelocity.z, -rollErr * 1.4, 2.2 * dt);
    }

    const invMass = 1 / cfg.mass;
    this.velocity.x += this.tmpForce.x * invMass * dt;
    this.velocity.y += this.tmpForce.y * invMass * dt;
    this.velocity.z += this.tmpForce.z * invMass * dt;

    // Inertia tensor scaled by mass/dimensions
    const massRatio = cfg.mass / 1420;
    const ixInv = 1 / (1900 * massRatio);
    const iyInv = 1 / (2500 * massRatio);
    const izInv = 1 / (1200 * massRatio);

    const localTx = vec3.dot(this.tmpTorque, this.tmpRight);
    const localTy = vec3.dot(this.tmpTorque, this.tmpUp);
    const localTz = vec3.dot(this.tmpTorque, this.tmpForward);

    this.angularVelocity.x +=
      (this.tmpRight.x * localTx * ixInv + this.tmpUp.x * localTy * iyInv + this.tmpForward.x * localTz * izInv) * dt;
    this.angularVelocity.y +=
      (this.tmpRight.y * localTx * ixInv + this.tmpUp.y * localTy * iyInv + this.tmpForward.y * localTz * izInv) * dt;
    this.angularVelocity.z +=
      (this.tmpRight.z * localTx * ixInv + this.tmpUp.z * localTy * iyInv + this.tmpForward.z * localTz * izInv) * dt;

    const angDamp = this.groundedCount > 0 ? Math.pow(0.015, dt) : Math.pow(0.35, dt);
    const yawDamp = Math.pow(0.08, dt);
    this.angularVelocity.x *= angDamp;
    this.angularVelocity.z *= angDamp;
    this.angularVelocity.y *= yawDamp;

    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    const wMag = vec3.len(this.angularVelocity);
    if (wMag > EPSILON) {
      const dq: Quat = { x: 0, y: 0, z: 0, w: 1 };
      quat.fromAxisAngle(
        dq,
        {
          x: this.angularVelocity.x / wMag,
          y: this.angularVelocity.y / wMag,
          z: this.angularVelocity.z / wMag,
        },
        wMag * dt,
      );
      const nextQ: Quat = { x: 0, y: 0, z: 0, w: 1 };
      quat.multiply(nextQ, dq, this.rotation);
      quat.normalize(this.rotation, nextQ);
    }

    this.resolveStaticCollisions(colliders, arenaHalfExtent, dt);

    quat.getUp(this.tmpUp, this.rotation);
    if (this.tmpUp.y < 0.25 && speedAbs < 2.2) {
      const upright: Quat = { x: 0, y: this.rotation.y, z: 0, w: this.rotation.w };
      quat.normalize(upright, upright);
      quat.slerp(this.rotation, this.rotation, upright, 6 * dt);
      this.position.y = Math.max(this.position.y, 0.85);
    }

    const accelSign = effThrottle - effBrake;
    const targetPitch =
      this.groundedCount > 0
        ? clamp(accelSign * 0.045 - this.velocity.y * 0.008, -0.09, 0.09)
        : clamp(this.velocity.y * 0.012, -0.15, 0.15);
    const targetRoll =
      this.groundedCount > 0
        ? clamp(-lateralSpeed * 0.013 - this.steerInputSmoothed * (speedNorm * 0.055), -0.13, 0.13)
        : 0;

    this.visualPitch = lerp(this.visualPitch, targetPitch, 10 * dt);
    this.visualRoll = lerp(this.visualRoll, targetRoll, 11 * dt);
  }

  /**
   * 8-point chamfered convex hull chassis boundary in XZ, inset slightly from
   * decorative trim and contracting front/rear overhangs when bumpers detach.
   */
  public getConvexHullBounds(): ReadonlyArray<{ x: number; z: number }> {
    const cfg = this.config;
    quat.getForward(this.tmpForward, this.rotation);
    quat.getRight(this.tmpRight, this.rotation);
    const hw = cfg.halfWidth * 0.94;
    const frontL = Math.max(0.9, cfg.halfLength * 0.94 - (this.detachedParts.frontBumper ? 0.12 : 0));
    const rearL = Math.max(0.9, cfg.halfLength * 0.94 - (this.detachedParts.rearBumper ? 0.12 : 0));
    const chamferW = hw * 0.78;
    const chamferFrontL = frontL * 0.82;
    const chamferRearL = rearL * 0.82;
    const fx = this.tmpForward.x;
    const fz = this.tmpForward.z;
    const rx = this.tmpRight.x;
    const rz = this.tmpRight.z;
    const px = this.position.x;
    const pz = this.position.z;

    const setPt = (idx: number, sx: number, sz: number) => {
      this.hullScratch[idx].x = px + rx * sx + fx * sz;
      this.hullScratch[idx].z = pz + rz * sx + fz * sz;
    };
    setPt(0, -chamferW, frontL);
    setPt(1, chamferW, frontL);
    setPt(2, hw, chamferFrontL);
    setPt(3, hw, -chamferRearL);
    setPt(4, chamferW, -rearL);
    setPt(5, -chamferW, -rearL);
    setPt(6, -hw, -chamferRearL);
    setPt(7, -hw, chamferFrontL);
    return this.hullScratch;
  }

  private resolveStaticCollisions(colliders: readonly StaticCollider[], arenaHalfExtent: number, dt: number): void {
    this.wallDragDone = 0;
    const cfg = this.config;
    const bodyRadius = Math.max(0.95, cfg.halfWidth * 1.02);
    const minChassisY = cfg.halfHeight;
    if (this.position.y < minChassisY) {
      this.position.y = minChassisY;
      if (this.velocity.y < 0) this.velocity.y = 0;
    }

    const hullPts = this.getConvexHullBounds();
    const hullMargin = 0.22;
    const wallLimit = arenaHalfExtent - hullMargin;

    for (let s = 0; s < hullPts.length; s++) {
      const sx = hullPts[s].x;
      const sz = hullPts[s].z;

      const pushX = sx < -wallLimit ? -wallLimit - sx : sx > wallLimit ? wallLimit - sx : 0;
      const pushZ = sz < -wallLimit ? -wallLimit - sz : sz > wallLimit ? wallLimit - sz : 0;
      if (pushX === 0 && pushZ === 0) continue;
      const lead = (sx - this.position.x) * this.tmpForward.x + (sz - this.position.z) * this.tmpForward.z;
      this.position.x += pushX;
      this.position.z += pushZ;
      for (let k = 0; k < hullPts.length; k++) {
        hullPts[k].x += pushX;
        hullPts[k].z += pushZ;
      }
      if (pushX !== 0) this.meetWorldWall(Math.sign(pushX), 0, lead, sx, sz, dt);
      if (pushZ !== 0) this.meetWorldWall(0, Math.sign(pushZ), lead, sx, sz, dt);
    }

    const span = Math.max(1.0, cfg.halfLength - 0.85 - (this.detachedParts.frontBumper || this.detachedParts.rearBumper ? 0.1 : 0));
    const sampleOffsets = [-span, 0, span];

    const fromX = this.position.x - this.velocity.x * STEP_S;
    const fromZ = this.position.z - this.velocity.z * STEP_S;
    // Flat sides first: a car sliding along a row of rail pieces would otherwise catch on the corner of the next one.
    let cornered = false;
    for (let i = 0; i < colliders.length; i++) {
      const col = colliders[i];
      if (col.kind === 'box') {
        if (this.collideStaticBox(col, sampleOffsets, bodyRadius, dt, false)) cornered = true;
      } else {
        const surf = getRampSurfaceAt(col, this.position.x, this.position.z);
        if (surf) {
          const minBodyY = surf.y + cfg.halfHeight + 0.08;
          if (this.position.y < minBodyY && this.position.y > surf.y - SLAB_LIFT_M && !(col.rails && this.position.y < surf.y - STANDING_LIFT_M && this.standsOnAnotherSlab(colliders, col))) {
            this.position.y = minBodyY;
            const vn = vec3.dot(this.velocity, surf.normal);
            if (vn < 0) {
              this.velocity.x -= surf.normal.x * vn;
              this.velocity.y -= surf.normal.y * vn;
              this.velocity.z -= surf.normal.z * vn;
            }
          }
        }
      }
    }
    for (let i = 0; cornered && i < colliders.length; i++) {
      const col = colliders[i];
      if (col.kind === 'box') this.collideStaticBox(col, sampleOffsets, bodyRadius, dt, true);
    }
    this.keepOnRaisedRoads(colliders, fromX, fromZ, dt);
  }

  /** Whether the car only creeps along with its side or nose on a wall: walls do not stop a car dead, so a driver who wants to get on should back out. */
  public get grindsOnWall(): boolean {
    return this.lastWallMaterial !== null && Math.hypot(this.velocity.x, this.velocity.z) < WALL_GRIND_MS;
  }

  /**
   * The car against a wall, whatever kind: `v` is its velocity, (nx, nz) points
   * out of the wall, (fx, fz) is where the car faces, all in one frame turned
   * only about the vertical. `lead` says which end touches (above 0: the nose).
   * Everything grows with the angle, from a brush to a crash, and counts what
   * the hit takes, so it does not matter how many samples, pieces of wall or
   * substeps see the same contact. Gives the change of speed for the damage.
   */
  private meetWall(v: { x: number; z: number }, nx: number, nz: number, fx: number, fz: number, lead: number, metal: boolean, dt: number, friction = WALL_FRICTION, touch = 1): number {
    const speedIn = Math.max(0, -(v.x * nx + v.z * nz));
    const into = speedIn * touch;
    const left = speedIn - into;
    const tx = -nz;
    const tz = nx;
    let along = v.x * tx + v.z * tz;
    const out = into * WALL_BOUNCE * clamp((into - WALL_BOUNCE_FROM_MS) / (WALL_BOUNCE_FULL_MS - WALL_BOUNCE_FROM_MS), 0, 1);
    const rub = friction * into * Math.min(1, into / WALL_FRICTION_FULL_MS) + Math.abs(along) * WALL_DRAG * dt * Math.max(0, touch - this.wallDragDone);
    this.wallDragDone = Math.max(this.wallDragDone, touch);
    along = Math.sign(along) * Math.max(0, Math.abs(along) - rub);
    if (into > 0) {
      v.x = tx * along + nx * (out - left);
      v.z = tz * along + nz * (out - left);
    } else {
      const off = v.x * nx + v.z * nz;
      v.x = tx * along + nx * off;
      v.z = tz * along + nz * off;
    }

    // The end that leads the way turns along the wall and never further into it; the other end just slides.
    const ahead = this.forwardSpeedMs >= 0 ? 1 : -1;
    const dx = fx * ahead;
    const dz = fz * ahead;
    const pointsIn = -(dx * nx + dz * nz);
    if (lead * ahead > 0) {
      // How a turn about the vertical moves that end off the wall; nothing when it stands square to it.
      const turn = dz * nx - dx * nz;
      const side = Math.sign(turn);
      const share = Math.abs(turn);
      // Which end leads is a toss-up at a standstill, so there neither does.
      const hold = touch * Math.min(1, Math.abs(this.forwardSpeedMs) / WALL_LEAD_FROM_MS);
      let spin = this.angularVelocity.y * side;
      if (spin < 0) spin *= 1 - share * hold;
      const want = Math.min(WALL_ALIGN_MAX, WALL_ALIGN * Math.max(0, pointsIn)) * share * clamp(Math.abs(along) / WALL_ALIGN_FROM_MS, 0, 1);
      if (spin < want) spin += (want - spin) * (1 - Math.exp(-WALL_ALIGN_GAIN * dt)) * hold;
      if (side !== 0) this.angularVelocity.y = spin * side;
    }

    this.lastWallMaterial = metal ? 'metal_guardrail' : 'concrete';
    this.lastScrapeIntensity = Math.max(this.lastScrapeIntensity, Math.abs(along) > 1.5 ? clamp(Math.abs(along) / 25, 0.2, 1) : 0);
    return into + out;
  }

  /** `meetWall` for a wall given in world terms. (`x`, `z`) is where they touch. */
  private meetWorldWall(nx: number, nz: number, lead: number, x: number, z: number, dt: number, friction = WALL_FRICTION): void {
    const dv = this.meetWall(this.velocity, nx, nz, this.tmpForward.x, this.tmpForward.z, lead, true, dt, friction);
    this.applyDamageImpulse(dv, -nx, -nz);
    vec3.set(this.lastImpactPoint, x, this.position.y, z);
  }

  /**
   * The car against one static box: stepping up onto a low one (a curb, a
   * bridge deck), or pushed out of its sides losing the speed it had into
   * it. Worked in the box's own frame, so a turned building is solid too.
   */
  private collideStaticBox(col: StaticBoxCollider, sampleOffsets: readonly number[], bodyRadius: number, dt: number, corners: boolean): boolean {
    const reach = sampleOffsets[sampleOffsets.length - 1] + bodyRadius + REACH_MARGIN_M;
    if (outOfReach(col, this.position.x, this.position.z, reach, reach)) {
      if (col.turn) this.throughFrameOf(col.turn);
      return false;
    }
    const cfg = this.config;
    const t = col.turn;
    let px = this.position.x;
    let pz = this.position.z;
    let fx = this.tmpForward.x;
    let fz = this.tmpForward.z;
    let vx = this.velocity.x;
    let vz = this.velocity.z;
    if (t) {
      boxLocalPoint(t, px, pz, scratchLocal);
      px = scratchLocal.x;
      pz = scratchLocal.z;
      [fx, fz] = [fx * t.cos - fz * t.sin, fx * t.sin + fz * t.cos];
      [vx, vz] = [vx * t.cos - vz * t.sin, vx * t.sin + vz * t.cos];
    }
    /** The car's `lead` end meets the box at (x, z), whose side there faces (nx, nz). */
    const meet = (nx: number, nz: number, lead: number, x: number, z: number, friction = WALL_FRICTION, touch = 1): void => {
      [scratchWall.x, scratchWall.z] = [vx, vz];
      const dv = this.meetWall(scratchWall, nx, nz, fx, fz, lead, col.barrier !== undefined, dt, friction, touch);
      [vx, vz] = [scratchWall.x, scratchWall.z];
      if (t) {
        boxWorldDir(t, -nx, -nz, scratchLocal2);
        this.applyDamageImpulse(dv, scratchLocal2.x, scratchLocal2.z);

        boxWorldDir(t, x - t.cx, z - t.cz, scratchLocal2);
        vec3.set(this.lastImpactPoint, scratchLocal2.x + t.cx, this.position.y, scratchLocal2.z + t.cz);
      } else {
        this.applyDamageImpulse(dv, -nx, -nz);
        vec3.set(this.lastImpactPoint, x, this.position.y, z);
      }
    };
    const fy = this.tmpForward.y;
    const effR = bodyRadius;
    let skipped = false;
    let guard: { alongX: boolean; inX: number; inZ: number; nose: boolean } | null = null;
    if (col.barrier) {
      const { x, z } = col.barrier;
      const alongX = col.max.x - col.min.x > col.max.z - col.min.z;
      const across = t ? (alongX ? x * t.sin + z * t.cos : x * t.cos - z * t.sin) : alongX ? z : x;
      guard = { alongX, inX: alongX ? 0 : Math.sign(across), inZ: alongX ? Math.sign(across) : 0, nose: col.barrier.nose === true };
    }
    const vertR = cfg.halfHeight + 0.18;
    for (let s = 0; s < sampleOffsets.length; s++) {
      const off = sampleOffsets[s];
      const sx = px + fx * off;
      const sy = this.position.y + fy * off;
      const sz = pz + fz * off;

      const closestX = clamp(sx, col.min.x, col.max.x);
      const closestY = clamp(sy, col.min.y, col.max.y);
      const closestZ = clamp(sz, col.min.z, col.max.z);

      const dx = sx - closestX;
      const dy = sy - closestY;
      const dz = sz - closestZ;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq >= (effR + WALL_SKIN_M) ** 2) continue;

      if (!col.barrier && sy >= col.max.y - 0.15 && Math.abs(dy) < vertR) {
        const pushY = col.max.y + vertR - sy;
        if (pushY > 0 && pushY < 0.7) {
          this.position.y += pushY;
          if (this.velocity.y < 0) this.velocity.y = 0;
          continue;
        }
      }
      if (!(sy + vertR > col.min.y + 0.1 && sy - vertR < col.max.y - 0.15)) continue;

      const hDist = Math.hypot(dx, dz);
      const corner = dx !== 0 && dz !== 0;
      if (corner !== corners) {
        skipped = true;
        continue;
      }
      if (hDist > EPSILON) {
        let nx = dx / hDist;
        let nz = dz / hDist;
        let pen = effR - hDist;
        let friction = WALL_FRICTION;
        if (guard?.nose) {
          const face = guard.alongX ? nz : nx;
          const speedInto = guard.alongX ? vz * nz : vx * nx;
          if (Math.abs(face) > BARRIER_END_SQUARE && speedInto < 0) {
            const aside = guard.alongX ? sx - (col.min.x + col.max.x) * 0.5 : sz - (col.min.z + col.max.z) * 0.5;
            const round = BARRIER_END_COS * clamp(aside / NOSE_MIDDLE_M, -1, 1);
            const back = Math.sign(face) * Math.sqrt(1 - round * round);
            [nx, nz] = guard.alongX ? [round, back] : [back, round];
            pen = Math.min(pen / Math.abs(back), BARRIER_END_PUSH_M);
            friction = 0;
          }
        } else if (guard) {
          // How squarely the car meets the barrier's end, along its length.
          const square = guard.alongX ? nx : nz;
          const speedInto = guard.alongX ? vx * nx : vz * nz;
          if (Math.abs(square) > BARRIER_END_SQUARE && speedInto < 0) {
            nx = guard.alongX ? Math.sign(nx) * BARRIER_END_SIN : guard.inX * BARRIER_END_COS;
            nz = guard.alongX ? guard.inZ * BARRIER_END_COS : Math.sign(nz) * BARRIER_END_SIN;
            // Far enough along the new direction to be clear of the end.
            pen = Math.min(pen / BARRIER_END_SIN, BARRIER_END_PUSH_M);
            // It leads the car round, it does not hold it.
            friction = 0;
          }
        }
        if (pen > (corner ? 0 : -WALL_SKIN_M)) {
          px += nx * Math.max(0, pen);
          pz += nz * Math.max(0, pen);
          meet(nx, nz, off, closestX, closestZ, friction, Math.min(1, 1 + pen / WALL_SKIN_M));
        }
      } else {
        const penLeft = sx - col.min.x;
        const penRight = col.max.x - sx;
        const penFront = sz - col.min.z;
        const penBack = col.max.z - sz;
        let minPen = Math.min(penLeft, penRight, penFront, penBack);
        if (guard) {
          // A rail is thinner than a fast car's step: back out on the side it came in by, not the nearer one.
          const fromX = sx - vx * STEP_S;
          const fromZ = sz - vz * STEP_S;
          if (guard.alongX && fromX > col.min.x && fromX < col.max.x) minPen = fromZ < (col.min.z + col.max.z) * 0.5 ? penFront : penBack;
          else if (!guard.alongX && fromZ > col.min.z && fromZ < col.max.z) minPen = fromX < (col.min.x + col.max.x) * 0.5 ? penLeft : penRight;
        }
        if (minPen === penLeft) {
          px -= penLeft + effR;
          meet(-1, 0, off, sx, sz);
        } else if (minPen === penRight) {
          px += penRight + effR;
          meet(1, 0, off, sx, sz);
        } else if (minPen === penFront) {
          pz -= penFront + effR;
          meet(0, -1, off, sx, sz);
        } else {
          pz += penBack + effR;
          meet(0, 1, off, sx, sz);
        }
      }
    }
    if (t) {
      boxWorldDir(t, px - t.cx, pz - t.cz, scratchLocal2);
      px = scratchLocal2.x + t.cx;
      pz = scratchLocal2.z + t.cz;
      boxWorldDir(t, vx, vz, scratchLocal2);
      vx = scratchLocal2.x;
      vz = scratchLocal2.z;
    }
    this.position.x = px;
    this.position.z = pz;
    this.velocity.x = vx;
    this.velocity.z = vz;
    return skipped;
  }

  /**
   * Into a turned box's frame and back, as a car that touches it goes. It ends
   * where it was but for the last digits, and those are kept: replays and the
   * server's copy of a car must come out the same to the bit.
   */
  private throughFrameOf(t: Readonly<BoxTurn>): void {
    const { position, velocity } = this;
    boxLocalPoint(t, position.x, position.z, scratchLocal);
    boxWorldDir(t, scratchLocal.x - t.cx, scratchLocal.z - t.cz, scratchLocal2);
    position.x = scratchLocal2.x + t.cx;
    position.z = scratchLocal2.z + t.cz;
    const vx = velocity.x * t.cos - velocity.z * t.sin;
    const vz = velocity.x * t.sin + velocity.z * t.cos;
    boxWorldDir(t, vx, vz, scratchLocal2);
    velocity.x = scratchLocal2.x;
    velocity.z = scratchLocal2.z;
  }

  /** Whether the wheels are at the surface of a slab other than `slab`, or on the ground. */
  private standsOnAnotherSlab(colliders: readonly StaticCollider[], slab: StaticCollider): boolean {
    const base = this.position.y - this.config.halfHeight - WHEEL_DROP_M;
    if (base < WHEELS_IN_M) return true;
    return colliders.some((c) => c !== slab && c.kind === 'ramp' && wayOntoSlab(c, this.position.x, this.position.z, base - WHEELS_IN_M, base + WHEELS_IN_M, 0, slabWay) === 0);
  }

  /**
   * The last word on staying up: a car on a raised road never gets a corner
   * past the edge of all the raised roads together, whatever the rails there
   * do. That edge crosses no lane, so this holds nobody who stays on the road.
   * (`fromX`, `fromZ`) is where the car was a step ago: the road there is the
   * one it must stay on, as a hard shove can put all of it past the edge.
   */
  private keepOnRaisedRoads(colliders: readonly StaticCollider[], fromX: number, fromZ: number, dt: number): void {
    const base = this.position.y - this.config.halfHeight - WHEEL_DROP_M;
    if (base < RAISED_ROAD_M) return;
    let level = roadLevelUnder(colliders, fromX, fromZ, base);
    if (level === -Infinity) level = roadLevelUnder(colliders, this.position.x, this.position.z, base);
    if (level < RAISED_ROAD_M) return;
    quat.getForward(this.tmpForward, this.rotation);
    quat.getRight(this.tmpRight, this.rotation);
    const halfW = this.config.halfWidth * 0.92;
    const halfL = this.config.halfLength * 0.9;
    // Its middle, then its corners.
    for (let s = -1; s < 4; s++) {
      const across = s < 0 ? 0 : s < 2 ? halfW : -halfW;
      const along = s < 0 ? 0 : s % 2 === 0 ? halfL : -halfL;
      const x = this.position.x + this.tmpRight.x * across + this.tmpForward.x * along;
      const z = this.position.z + this.tmpRight.z * across + this.tmpForward.z * along;
      let nearest = Infinity;
      for (let i = 0; i < colliders.length && nearest > 0; i++) {
        const c = colliders[i];
        if (c.kind !== 'ramp') continue;
        const d = wayOntoSlab(c, x, z, level - SLAB_STEP_M, level + SLAB_STEP_M, SHOVE_REACH_M, slabWay);
        if (d < nearest) {
          nearest = d;
          slabPush.x = slabWay.x;
          slabPush.z = slabWay.z;
        }
      }
      if (nearest < 1e-4 || nearest > (s < 0 ? SHOVE_REACH_M : SLAB_REACH_M)) continue;
      this.position.x += slabPush.x;
      this.position.z += slabPush.z;
      const nx = -slabPush.x / nearest;
      const nz = -slabPush.z / nearest;
      // Only a corner clips the edge where the road gets narrower and the lane goes on: led along the edge, as round a barrier's end.
      const clips = s >= 0 && onSlab(colliders, this.position.x + this.velocity.x * CLIP_AHEAD_S, this.position.z + this.velocity.z * CLIP_AHEAD_S, level);
      this.meetWorldWall(-nx, -nz, s < 0 ? 0 : along, x, z, dt, clips ? 0 : WALL_FRICTION);
    }
  }

  private readonly nearbyProps: DynamicPropBody[] = [];

  private resolvePropCollisions(propsOrGrid: DynamicPropBody[] | PropGrid): void {
    quat.getForward(this.tmpForward, this.rotation);
    const carRadius = Math.max(1.2, this.config.halfWidth * 1.25);
    const span = Math.max(0.95, this.config.halfLength - 0.9);
    const props =
      propsOrGrid instanceof PropGrid
        ? propsOrGrid.query(this.position.x, this.position.z, span + carRadius + 3, this.nearbyProps)
        : propsOrGrid;

    for (let i = 0; i < props.length; i++) {
      const prop = props[i];
      if (prop.stored) continue;
      if (prop.kind === 'barrier') {
        this.hitBarrier(prop);
        continue;
      }
      for (let s = 0; s < 3; s++) {
        const off = s === 0 ? -span : s === 1 ? 0 : span;
        const cx = this.position.x + this.tmpForward.x * off;
        const cy = this.position.y;
        const cz = this.position.z + this.tmpForward.z * off;

        const dx = prop.position.x - cx;
        const dy = prop.position.y - cy;
        const dz = prop.position.z - cz;
        const minDist = carRadius + prop.radius;
        const distSq = dx * dx + dz * dz;

        if (distSq < minDist * minDist && Math.abs(dy) < 2.4) {
          const dist = Math.sqrt(distSq) || 0.01;
          const nx = dx / dist;
          const nz = dz / dist;
          const pen = minDist - dist;

          prop.position.x += nx * pen * 1.05;
          prop.position.z += nz * pen * 1.05;

          this.knockAway(prop, nx, nz);

          // Heavy vehicles barely feel street props
          const propDrag = clamp(prop.mass / this.config.mass, 0.004, 0.03);
          this.velocity.x *= 1 - propDrag;
          this.velocity.z *= 1 - propDrag;
          break;
        }
      }
    }
  }

  /** Sends a prop flying off along (nx, nz), away from the car; true the first time it is hit hard. */
  private knockAway(prop: DynamicPropBody, nx: number, nz: number): boolean {
    const carSpeed = vec3.len(this.velocity);
    const launchScale = Math.max(carSpeed * 1.35, 8.5);
    const massFactor = clamp(this.config.mass / (prop.mass * 12), 0.7, 2.2);

    prop.velocity.x = this.velocity.x * 1.15 + nx * launchScale * 0.45 * massFactor;
    prop.velocity.z = this.velocity.z * 1.15 + nz * launchScale * 0.45 * massFactor;
    prop.velocity.y = Math.max(prop.velocity.y, clamp(carSpeed * 0.36 + 3.8, 3.5, 16) * massFactor);

    prop.angularVelocity.x = (nz * 11 + (prop.id % 5) - 2) * massFactor;
    prop.angularVelocity.y = ((prop.id % 7) - 3) * 2.5;
    prop.angularVelocity.z = (-nx * 11 + (prop.id % 3) - 1) * massFactor;

    prop.jointBroken = true;
    if (prop.hitOnce || carSpeed <= 3.5) return false;
    prop.hitOnce = true;
    this.propsSmashed++;
    return true;
  }

  /**
   * A police barrier: it stands to be driven round, so it is met by its real
   * outline, and takes its share of the car's speed by weight, with the damage
   * a knock of that size does.
   */
  private hitBarrier(prop: DynamicPropBody): void {
    if (Math.abs(prop.position.y - this.position.y) > this.config.halfHeight + prop.halfExtents.y) return;
    quat.getRight(this.tmpRight, prop.rotation);
    const across = Math.hypot(this.tmpRight.x, this.tmpRight.z);
    const flat = Math.hypot(this.tmpForward.x, this.tmpForward.z);
    // On its end or its side it lies about any way round.
    const [rx, rz] = across > 0.3 ? [this.tmpRight.x / across, this.tmpRight.z / across] : [1, 0];
    if (flat < 0.1) return;
    const hit = obbHitScratch;
    if (
      !intersectObb2D(
        this.position.x, this.position.z, this.tmpForward.x / flat, this.tmpForward.z / flat, this.config.halfWidth, this.config.halfLength,
        prop.position.x, prop.position.z, rz, -rx, prop.halfExtents.x, prop.halfExtents.z,
        hit,
      )
    ) return;
    const { nx, nz } = hit;
    prop.position.x += nx * hit.pen * 1.05;
    prop.position.z += nz * hit.pen * 1.05;
    const speed = vec3.len(this.velocity);
    if (!this.knockAway(prop, nx, nz)) return;
    const share = prop.mass / (prop.mass + this.config.mass);
    this.velocity.x *= 1 - share;
    this.velocity.z *= 1 - share;
    this.applyDamageImpulse(speed * share, nx, nz);
  }
}

export interface VehicleAgentHit {
  collided: boolean;
  deltaV: number;
  contactPoint: Vec3;
}

/** Reused result of resolveVehicleAgentCollision: read it before the next call. */
const agentHit: VehicleAgentHit = { collided: false, deltaV: 0, contactPoint: vec3.create() };

export interface ObbHit2D {
  nx: number;
  nz: number;
  pen: number;
  cx: number;
  cz: number;
}

const obbHitScratch: ObbHit2D = { nx: 1, nz: 0, pen: 0, cx: 0, cz: 0 };

/**
 * Exact 2D Separating Axis Theorem intersection between two oriented car footprints in XZ.
 * `aFx, aFz` and `bFx, bFz` are unit horizontal forward vectors (`0, -1` at yaw 0).
 * Normal `(nx, nz)` points from A toward B.
 */
export function intersectObb2D(
  ax: number,
  az: number,
  aFx: number,
  aFz: number,
  aHw: number,
  aHl: number,
  bx: number,
  bz: number,
  bFx: number,
  bFz: number,
  bHw: number,
  bHl: number,
  out: ObbHit2D = obbHitScratch,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const aRx = -aFz;
  const aRz = aFx;
  const bRx = -bFz;
  const bRz = bFx;

  let minPen = Infinity;
  let bestNx = 1;
  let bestNz = 0;

  const testAxis = (ux: number, uz: number): boolean => {
    const dist = dx * ux + dz * uz;
    const ra = aHw * Math.abs(aRx * ux + aRz * uz) + aHl * Math.abs(aFx * ux + aFz * uz);
    const rb = bHw * Math.abs(bRx * ux + bRz * uz) + bHl * Math.abs(bFx * ux + bFz * uz);
    const pen = ra + rb - Math.abs(dist);
    if (pen <= 0) return false;
    if (pen < minPen) {
      minPen = pen;
      const sign = dist < 0 ? -1 : 1;
      bestNx = ux * sign;
      bestNz = uz * sign;
    }
    return true;
  };

  if (!testAxis(aRx, aRz)) return false;
  if (!testAxis(aFx, aFz)) return false;
  if (!testAxis(bRx, bRz)) return false;
  if (!testAxis(bFx, bFz)) return false;

  // True world-space contact center: intersection midpoint along tangent & normal axes.
  const tx = -bestNz;
  const tz = bestNx;
  const cAn = ax * bestNx + az * bestNz;
  const cBn = bx * bestNx + bz * bestNz;
  const rAn = aHw * Math.abs(aRx * bestNx + aRz * bestNz) + aHl * Math.abs(aFx * bestNx + aFz * bestNz);
  const rBn = bHw * Math.abs(bRx * bestNx + bRz * bestNz) + bHl * Math.abs(bFx * bestNx + bFz * bestNz);
  const nMid = (Math.max(cAn - rAn, cBn - rBn) + Math.min(cAn + rAn, cBn + rBn)) * 0.5;

  const cAt = ax * tx + az * tz;
  const cBt = bx * tx + bz * tz;
  const rAt = aHw * Math.abs(aRx * tx + aRz * tz) + aHl * Math.abs(aFx * tx + aFz * tz);
  const rBt = bHw * Math.abs(bRx * tx + bRz * tz) + bHl * Math.abs(bFx * tx + bFz * tz);
  const tLo = Math.max(cAt - rAt, cBt - rBt);
  const tHi = Math.min(cAt + rAt, cBt + rBt);
  const tMid = tLo <= tHi ? (tLo + tHi) * 0.5 : (cAt + cBt) * 0.5;

  out.nx = bestNx;
  out.nz = bestNz;
  out.pen = minPen;
  out.cx = bestNx * nMid + tx * tMid;
  out.cz = bestNz * nMid + tz * tMid;
  return true;
}

/** A hit at least this hard (m/s) leaves an AI driver without control for this long; a softer one for less. */
const KNOCK_MS = 4;
const KNOCKED_SEC = 1.4;

/**
 * Mass-ratio elastic/momentum collision resolution between the Player RaycastVehicle
 * and an AI/Traffic/Police/Rival vehicle body using tight OBB geometry bounds.
 */
export function resolveVehicleAgentCollision(
  player: RaycastVehicle,
  agent: AgentPhysicsBody,
): Readonly<VehicleAgentHit> {
  const pHw = player.config.halfWidth * 0.95;
  const pHl = player.config.halfLength * 0.95;
  const aHw = agent.halfWidth ?? Math.max(0.82, agent.radius * 0.56);
  const aHl = agent.halfLength ?? Math.max(1.6, agent.radius * 1.15);

  const broad = Math.hypot(pHw, pHl) + Math.hypot(aHw, aHl);
  const dx = agent.position.x - player.position.x;
  const dz = agent.position.z - player.position.z;
  if (dx * dx + dz * dz >= broad * broad || Math.abs(player.position.y - agent.position.y) > 2.6) {
    agentHit.collided = false;
    agentHit.deltaV = 0;
    return agentHit;
  }

  const pq = player.rotation;
  const pfxRaw = -2 * (pq.x * pq.z + pq.w * pq.y);
  const pfzRaw = -(1 - 2 * (pq.x * pq.x + pq.y * pq.y));
  const pLen = Math.hypot(pfxRaw, pfzRaw) || 1;
  const pFx = pfxRaw / pLen;
  const pFz = pfzRaw / pLen;
  const aFx = -Math.sin(agent.headingRad);
  const aFz = -Math.cos(agent.headingRad);

  if (
    !intersectObb2D(
      player.position.x,
      player.position.z,
      pFx,
      pFz,
      pHw,
      pHl,
      agent.position.x,
      agent.position.z,
      aFx,
      aFz,
      aHw,
      aHl,
      obbHitScratch,
    )
  ) {
    agentHit.collided = false;
    agentHit.deltaV = 0;
    return agentHit;
  }

  const { nx, nz, pen, cx, cz } = obbHitScratch;
  const invMassP = 1 / player.config.mass;
  const invMassA = 1 / agent.mass;
  const invSum = invMassP + invMassA;

  // Positional separation weighted by inverse mass
  player.position.x -= nx * pen * (invMassP / invSum);
  player.position.z -= nz * pen * (invMassP / invSum);
  agent.position.x += nx * pen * (invMassA / invSum);
  agent.position.z += nz * pen * (invMassA / invSum);

  const rvx = agent.velocity.x - player.velocity.x;
  const rvz = agent.velocity.z - player.velocity.z;
  const velAlongNormal = rvx * nx + rvz * nz;

  const contactPoint = vec3.set(
    agentHit.contactPoint,
    cx,
    Math.max(player.position.y, agent.position.y) + 0.4,
    cz,
  );

  if (velAlongNormal > 0) {
    agentHit.collided = false;
    agentHit.deltaV = 0;
    return agentHit;
  }

  const restitution = 0.42;
  const j = (-(1 + restitution) * velAlongNormal) / invSum;

  const pDeltaVx = -j * invMassP * nx;
  const pDeltaVz = -j * invMassP * nz;
  player.velocity.x += pDeltaVx;
  player.velocity.z += pDeltaVz;

  // Subtle realistic yaw torque when clipping a car's front/rear bumper corner off-center.
  const rPx = cx - player.position.x;
  const rPz = cz - player.position.z;
  const pImpulseX = -j * nx;
  const pImpulseZ = -j * nz;
  const yawTorque = rPz * pImpulseX - rPx * pImpulseZ;
  const yawInertia = player.config.mass * (pHw * pHw + pHl * pHl) * 0.45;
  player.angularVelocity.y = clamp(player.angularVelocity.y + yawTorque / yawInertia, -6, 6);

  const aDeltaVx = j * invMassA * nx;
  const aDeltaVz = j * invMassA * nz;
  agent.velocity.x += aDeltaVx;
  agent.velocity.z += aDeltaVz;
  // A knock leaves the other driver without control for a while; brushing past hardly does.
  agent.stunTimer = Math.max(agent.stunTimer, KNOCKED_SEC * Math.min(1, -velAlongNormal / KNOCK_MS));

  const playerDeltaV = Math.hypot(pDeltaVx, pDeltaVz);
  const totalImpactSpeed = Math.abs(velAlongNormal);
  if (playerDeltaV > 3.5) {
    player.applyDamageImpulse(playerDeltaV, nx, nz);
    vec3.copy(player.lastImpactPoint, contactPoint);
  } else if (totalImpactSpeed > 4.0) {
    player.lastImpactDeltaV = Math.max(player.lastImpactDeltaV, totalImpactSpeed * 0.5);
    vec3.copy(player.lastImpactPoint, contactPoint);
  }

  agentHit.collided = true;
  agentHit.deltaV = totalImpactSpeed;
  return agentHit;
}

/**
 * Two AI vehicles bumping: uses 2D OBB SAT when vehicle geometry extents are populated,
 * falling back to circular radius separation for synthetic physics-unit test bodies.
 */
export function resolveAgentAgentCollision(a: AgentPhysicsBody, b: AgentPhysicsBody): number {
  let nx = 1;
  let nz = 0;
  let pen = 0;
  if (a.halfWidth !== undefined && a.halfLength !== undefined && b.halfWidth !== undefined && b.halfLength !== undefined) {
    const broad = Math.hypot(a.halfWidth, a.halfLength) + Math.hypot(b.halfWidth, b.halfLength);
    const dx = b.position.x - a.position.x;
    const dz = b.position.z - a.position.z;
    if (dx * dx + dz * dz >= broad * broad) return 0;
    const aFx = -Math.sin(a.headingRad);
    const aFz = -Math.cos(a.headingRad);
    const bFx = -Math.sin(b.headingRad);
    const bFz = -Math.cos(b.headingRad);
    if (
      !intersectObb2D(
        a.position.x,
        a.position.z,
        aFx,
        aFz,
        a.halfWidth,
        a.halfLength,
        b.position.x,
        b.position.z,
        bFx,
        bFz,
        b.halfWidth,
        b.halfLength,
        obbHitScratch,
      )
    ) {
      return 0;
    }
    nx = obbHitScratch.nx;
    nz = obbHitScratch.nz;
    pen = obbHitScratch.pen;
  } else {
    const dx = b.position.x - a.position.x;
    const dz = b.position.z - a.position.z;
    const minDist = a.radius + b.radius;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return 0;
    const dist = Math.sqrt(distSq) || 0.01;
    nx = distSq > 1e-8 ? dx / dist : 1;
    nz = distSq > 1e-8 ? dz / dist : 0;
    pen = minDist - dist;
  }

  const invA = 1 / a.mass;
  const invB = 1 / b.mass;
  const invSum = invA + invB;
  a.position.x -= nx * pen * (invA / invSum);
  a.position.z -= nz * pen * (invA / invSum);
  b.position.x += nx * pen * (invB / invSum);
  b.position.z += nz * pen * (invB / invSum);

  const closing = (b.velocity.x - a.velocity.x) * nx + (b.velocity.z - a.velocity.z) * nz;
  if (closing >= 0) return 0;
  const j = (-(1 + 0.35) * closing) / invSum;
  a.velocity.x -= j * invA * nx;
  a.velocity.z -= j * invA * nz;
  b.velocity.x += j * invB * nx;
  b.velocity.z += j * invB * nz;
  if (-closing > 4) {
    a.stunTimer = Math.max(a.stunTimer, 0.8);
    b.stunTimer = Math.max(b.stunTimer, 0.8);
  }
  return -closing;
}

/** An AI vehicle hitting a street prop sends it flying, the same way the player's car does (minus the score). */
export function resolveAgentPropCollision(agent: AgentPhysicsBody, prop: DynamicPropBody): boolean {
  const dx = prop.position.x - agent.position.x;
  const dz = prop.position.z - agent.position.z;
  const minDist = agent.radius + prop.radius;
  const distSq = dx * dx + dz * dz;
  if (distSq >= minDist * minDist || Math.abs(prop.position.y - agent.position.y) > 2.4) return false;
  const dist = Math.sqrt(distSq) || 0.01;
  const nx = dx / dist;
  const nz = dz / dist;
  prop.position.x += nx * (minDist - dist) * 1.05;
  prop.position.z += nz * (minDist - dist) * 1.05;
  prop.jointBroken = true;
  const speed = Math.hypot(agent.velocity.x, agent.velocity.z);
  if (speed < 1) return true; // a parked or queuing car just nudges it
  const launch = Math.max(speed * 1.2, 6);
  prop.velocity.x = agent.velocity.x * 1.05 + nx * launch * 0.4;
  prop.velocity.z = agent.velocity.z * 1.05 + nz * launch * 0.4;
  prop.velocity.y = Math.max(prop.velocity.y, clamp(speed * 0.3 + 3, 3, 13));
  prop.angularVelocity.x = nz * 9 + (prop.id % 5) - 2;
  prop.angularVelocity.y = ((prop.id % 7) - 3) * 2;
  prop.angularVelocity.z = -nx * 9 + (prop.id % 3) - 1;
  const drag = clamp(prop.mass / agent.mass, 0.004, 0.03);
  agent.velocity.x *= 1 - drag;
  agent.velocity.z *= 1 - drag;
  return true;
}

/** Downward acceleration on player cars (m/s², arcade-heavy). */
export const VEHICLE_GRAVITY = -24.5;
/** Wheel anchors sit this far above the body origin (`localOffset.y`). */
const WHEEL_ANCHOR_Y = 0.08;

/**
 * Height of a car's body origin above flat ground once its suspension has
 * settled: wheel radius plus the spring length left after carrying the car's
 * weight on four wheels, less the anchor offset. AI cars ride at this height so
 * they sit on their wheels exactly like the player's car.
 */
export function restRideHeight(spec: Pick<VehicleArchetypeSpec, 'mass' | 'wheelRadius' | 'suspensionRestLength' | 'springStiffness'>): number {
  const compression = clamp((spec.mass * -VEHICLE_GRAVITY) / (4 * spec.springStiffness), 0, 1);
  return spec.wheelRadius + spec.suspensionRestLength * (1 - compression) - WHEEL_ANCHOR_Y;
}

/** Below this speed (m/s) with no pedal pressed, a car is held to a stop. */
export const COAST_HOLD_SPEED_MS = 1.5;
/** How hard that hold pulls the speed to zero (1/s): about 0.3 s to settle. */
const COAST_HOLD_RATE = 3.5;
/** Seconds a car braked to a stop waits, brake still held, before reverse engages. */
export const REVERSE_DELAY_SEC = 0.5;

/** AI bodies drive over anything lower than this (curbs, bridge decks); taller boxes block them. */
export const AGENT_STEP_HEIGHT = 0.9;
/** The widest circle an AI body meets walls with: fits a one-lane ramp (5.2 m between its rails). */
const AGENT_MAX_CIRCLE_M = 1.9;

/**
 * Push an AI body out of every tall static box it overlaps and remove the
 * velocity component driving into it. The body is a circle; for a truck or bus
 * that one would be wider than a one-lane ramp, so it is a row of smaller ones
 * along it, inside the big one. Returns true on contact.
 */
export function resolveAgentStaticCollision(agent: AgentPhysicsBody, colliders: readonly StaticCollider[]): boolean {
  const r = Math.min(agent.radius, AGENT_MAX_CIRCLE_M);
  const reach = agent.radius - r;
  if (reach <= 0) return pushOutOfBoxes(agent, colliders, 0, r);
  const gaps = Math.ceil((2 * reach) / (r * 1.5));
  let touched = false;
  for (let k = 0; k <= gaps; k++) touched = pushOutOfBoxes(agent, colliders, reach * ((2 * k) / gaps - 1), r) || touched;
  return touched;
}

/** One circle of a body, `ahead` metres in front of its middle: pushes the whole body out. */
function pushOutOfBoxes(agent: AgentPhysicsBody, colliders: readonly StaticCollider[], ahead: number, r: number): boolean {
  let touched = false;
  const aheadX = -Math.sin(agent.headingRad) * ahead;
  const aheadZ = -Math.cos(agent.headingRad) * ahead;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind !== 'box') continue;
    if (c.min.y > agent.position.y + 1.4) continue;
    if (c.max.y <= AGENT_STEP_HEIGHT) continue;
    if (c.max.y <= agent.position.y - 0.5) continue;
    // A turned box: work in its frame, then turn the push and velocity back.
    const t = c.turn;
    let px = agent.position.x + aheadX;
    let pz = agent.position.z + aheadZ;
    if (t) {
      boxLocalPoint(t, px, pz, scratchLocal);
      px = scratchLocal.x;
      pz = scratchLocal.z;
    }
    const cx = clamp(px, c.min.x, c.max.x);
    const cz = clamp(pz, c.min.z, c.max.z);
    let dx = px - cx;
    let dz = pz - cz;
    const distSq = dx * dx + dz * dz;
    if (distSq >= r * r) continue;

    let nx: number;
    let nz: number;
    let pen: number;
    if (distSq > EPSILON) {
      const dist = Math.sqrt(distSq);
      nx = dx / dist;
      nz = dz / dist;
      pen = r - dist;
    } else {
      // Centre is inside the box: leave through the nearest face.
      const toMinX = px - c.min.x;
      const toMaxX = c.max.x - px;
      const toMinZ = pz - c.min.z;
      const toMaxZ = c.max.z - pz;
      const m = Math.min(toMinX, toMaxX, toMinZ, toMaxZ);
      dx = 0;
      dz = 0;
      if (m === toMinX) dx = -1;
      else if (m === toMaxX) dx = 1;
      else if (m === toMinZ) dz = -1;
      else dz = 1;
      nx = dx;
      nz = dz;
      pen = m + r;
    }
    if (t) {
      boxWorldDir(t, nx, nz, scratchLocal2);
      nx = scratchLocal2.x;
      nz = scratchLocal2.z;
    }

    agent.position.x += nx * pen;
    agent.position.z += nz * pen;
    const into = agent.velocity.x * nx + agent.velocity.z * nz;
    if (into < 0) {
      agent.velocity.x -= into * nx;
      agent.velocity.z -= into * nz;
    }
    touched = true;
  }
  return touched;
}

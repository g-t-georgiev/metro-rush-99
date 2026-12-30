import { flatLength } from '../engine/math';
import { runSteps, type Steps } from '../engine/steps';
import type { CityRoadNode } from './cityBake';
import { PEOPLE_TUNING } from './content/peopleTuning';
import type { CrosswalkSpan } from './crosswalks';
import { distanceToEdge, edgesNear, type EdgeBand } from './roadNetwork';

/** A vehicle as a pedestrian sees it: where it is and how it's moving (m, m/s). */
export interface PedestrianHazard {
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Vehicle elevation (m). Elevated overpass traffic (> 2.8m above street level) is not a threat to street walkers. */
  y?: number;
  /** How fast its heading is turning (rad/s); missing is straight on. */
  turnRate?: number;
  /** Half its width and length; an ordinary car's when missing. */
  halfWidth?: number;
  halfLength?: number;
}

const { dive: DIVE, startle: STARTLE } = PEOPLE_TUNING;
/** Max vertical gap between a ground walker (y≈0.8) and a threatening vehicle (ignores overpass traffic). */
const MAX_THREAT_DY_M = 2.8;
/** Whether something at this height (m) is down in the street with the walkers, not up on a road over it. */
export const isOnStreetLevel = (y: number): boolean => Math.abs(y - 0.8) <= MAX_THREAT_DY_M;
/** A hazard without a size is a car. */
const CAR_HALF_WIDTH_M = 0.9;
const CAR_HALF_LENGTH_M = 2;
/** A path is followed in steps this long. */
const PATH_STEP_SEC = 0.1;
/** Room for rounding where a quick look may only rule out what the full one would, m. */
const ROUNDING_M = 0.001;
/** Turning slower than this (rad/s) is driving straight on. */
const STRAIGHT_TURN = 0.02;

/** What the two below give, used again for each call: people ask many times a step. */
const AT = { x: 0, z: 0, vx: 0, vz: 0 };
const GAP = { gap: 0, ahead: 0 };

/** Where a vehicle turning at `turn` rad/s all the way has got to after `t` seconds, and which way it then moves. */
function pathAt(h: Readonly<PedestrianHazard>, turn: number, t: number): Readonly<typeof AT> {
  if (Math.abs(turn) <= STRAIGHT_TURN) {
    AT.x = h.x + h.vx * t;
    AT.z = h.z + h.vz * t;
    AT.vx = h.vx;
    AT.vz = h.vz;
    return AT;
  }
  const sin = Math.sin(turn * t);
  const cos = Math.cos(turn * t);
  const along = sin / turn;
  const across = (1 - cos) / turn;
  AT.x = h.x + h.vx * along + h.vz * across;
  AT.z = h.z + h.vz * along - h.vx * across;
  AT.vx = h.vx * cos + h.vz * sin;
  AT.vz = h.vz * cos - h.vx * sin;
  return AT;
}

/** Gap between (px, pz) and the sides of `h` when it is at `at`; `ahead` is how far the point is in front of its middle. */
function gapTo(px: number, pz: number, h: Readonly<PedestrianHazard>, at: Readonly<typeof AT>): Readonly<typeof GAP> {
  const speed = flatLength(at.vx, at.vz) || 1;
  const dx = px - at.x;
  const dz = pz - at.z;
  const ahead = (dx * at.vx + dz * at.vz) / speed;
  const side = Math.abs(dx * at.vz - dz * at.vx) / speed;
  const past = Math.max(0, Math.abs(ahead) - (h.halfLength ?? CAR_HALF_LENGTH_M));
  GAP.gap = flatLength(past, Math.max(0, side - (h.halfWidth ?? CAR_HALF_WIDTH_M)));
  GAP.ahead = ahead;
  return GAP;
}

/** Seconds until `h`, turning at `turn` rad/s all the way, comes within `missM` of (px, pz); Infinity when it won't by `aheadSec`. */
function timeToPass(px: number, pz: number, h: Readonly<PedestrianHazard>, turn: number, aheadSec: number, missM: number): number {
  // Straight on it passes them as far to the side as they are now: no need to follow it.
  if (Math.abs(turn) <= STRAIGHT_TURN) {
    const side = Math.abs((px - h.x) * h.vz - (pz - h.z) * h.vx);
    if (side > ((h.halfWidth ?? CAR_HALF_WIDTH_M) + missM + ROUNDING_M) * (flatLength(h.vx, h.vz) || 1)) return Infinity;
  }
  for (let t = 0; t <= aheadSec + 1e-6; t += PATH_STEP_SEC) {
    const { gap, ahead } = gapTo(px, pz, h, pathAt(h, turn, t));
    // Level with them or past them at the start: what counts is a vehicle still coming.
    if (gap < missM && (t > 0 || ahead > 0)) return t;
    if (t === 0 && ahead <= 0) return Infinity;
  }
  return Infinity;
}

/**
 * Whether `h` is really coming at (px, pz). A car in its lane passes by, and
 * one in a bend points at the sidewalk for a moment without going there, so
 * both the way it points and the way it is turning must lead to them.
 */
function isComingAt(px: number, pz: number, h: Readonly<PedestrianHazard>, rangeM: number, aheadSec: number, missM: number): boolean {
  if (h.y !== undefined && !isOnStreetLevel(h.y)) return false;
  const dist = flatLength(px - h.x, pz - h.z);
  const speed = flatLength(h.vx, h.vz);
  if (dist > rangeM || speed < STARTLE.minSpeedMs) return false;
  // Level with them or past them already, or too far off to get here in time whichever way it goes.
  if ((px - h.x) * h.vx + (pz - h.z) * h.vz <= 0) return false;
  const size = (h.halfLength ?? CAR_HALF_LENGTH_M) + (h.halfWidth ?? CAR_HALF_WIDTH_M);
  if (dist - size - missM > speed * aheadSec + 0.01) return false;
  const straight = timeToPass(px, pz, h, 0, aheadSec, missM);
  const turn = h.turnRate ?? 0;
  if (Math.abs(turn) <= STRAIGHT_TURN) return straight < Infinity;
  // Both ways must lead here, unless one does at the last moment.
  if (straight <= DIVE.lastMomentSec) return true;
  const turning = timeToPass(px, pz, h, turn, straight === Infinity ? DIVE.lastMomentSec : aheadSec, missM);
  return Math.min(straight, turning) <= DIVE.lastMomentSec || Math.max(straight, turning) < Infinity;
}

/**
 * Should a pedestrian at (px, pz) dive out of the way of `h`? Only when it
 * is about to hit them. A stopped car at a red light, one on an overpass,
 * one driving away or one passing in its lane is no threat.
 */
export function isDiveThreat(px: number, pz: number, h: Readonly<PedestrianHazard>): boolean {
  return isComingAt(px, pz, h, DIVE.rangeM, DIVE.aheadSec, DIVE.missM);
}

/** Tier 1 alertness: a vehicle on course for them triggers a startled hop before dive range. */
export function isHopThreat(px: number, pz: number, h: Readonly<PedestrianHazard>): boolean {
  return isComingAt(px, pz, h, STARTLE.rangeM, STARTLE.aheadSec, STARTLE.missM);
}

/** How long people leap for. */
export const DIVE_SEC = DIVE.sec;
/** Leaps tried either side of straight away from its path. */
const DIVE_TURNS = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6, 2.2, -2.2, Math.PI];

/**
 * Which way (and how fast) to leap out of the way of `h`: sideways off its
 * path, turned as far as it takes to land off the road when `onRoad` tells
 * where that is. Being clear of the vehicle always comes first.
 */
export function pickDive(px: number, pz: number, h: Readonly<PedestrianHazard>, onRoad?: (x: number, z: number) => boolean): { x: number; z: number } {
  const dx = px - h.x;
  const dz = pz - h.z;
  const dist = flatLength(dx, dz);
  const speed = flatLength(h.vx, h.vz) || 1;
  const nx = dist > 0.01 ? dx / dist : 1;
  const nz = dist > 0.01 ? dz / dist : 0;
  // Off to the side of its path they are already on, and away from it.
  const side = -h.vz * nx + h.vx * nz >= 0 ? 1 : -1;
  const awayX = (-h.vz / speed) * side * 0.7 + nx * 0.65;
  const awayZ = (h.vx / speed) * side * 0.7 + nz * 0.65;
  const away = Math.atan2(awayX, awayZ);
  const turn = h.turnRate ?? 0;
  let best = { x: Math.sin(away) * DIVE.speedMs, z: Math.cos(away) * DIVE.speedMs };
  let bestScore = -Infinity;
  for (const off of DIVE_TURNS) {
    const x = Math.sin(away + off) * DIVE.speedMs;
    const z = Math.cos(away + off) * DIVE.speedMs;
    let room = Infinity;
    for (let t = PATH_STEP_SEC; t <= DIVE.aheadSec; t += PATH_STEP_SEC) {
      const leapt = Math.min(t, DIVE_SEC);
      for (const w of [0, turn]) room = Math.min(room, gapTo(px + x * leapt, pz + z * leapt, h, pathAt(h, w, t)).gap);
    }
    const lands = onRoad?.(px + x * DIVE_SEC, pz + z * DIVE_SEC) ? 1 : 0;
    const score = Math.min(room, DIVE.clearM) * 100 - lands * 10 - Math.abs(off);
    if (score > bestScore) {
      bestScore = score;
      best = { x, z };
    }
  }
  return best;
}

/** Someone a vehicle still reaches within this long slips aside, to this far from its body. */
const SLIP_SEC = 0.4;
const SLIP_ROOM_M = 0.3;
/** Slower than this it only stands in the way. */
export const SLIP_MIN_MS = 0.3;
/** After a crash they are looked a clear place for in rings this far apart and this far out, m, in so many directions, with this much room. */
const CLEAR_STEP_M = 0.2;
const CLEAR_REACH_M = 6;
const CLEAR_WAYS = 16;
const CLEAR_ROOM_M = 0.1;
/** Up to this fast a vehicle creeps. */
const CREEPS_MS = 2.2;

/**
 * Where someone at (px, pz), moving at (vx, vz), has to be after `dt` seconds so
 * that `h` never touches them; null when it won't anyway. They go to the nearer
 * side of it that is free, just fast enough to be there in time, and only where
 * both are walled off are they driven on ahead of it.
 */
export function stepClear(
  px: number,
  pz: number,
  vx: number,
  vz: number,
  h: Readonly<PedestrianHazard & { fx: number; fz: number }>,
  dt: number,
  isBlocked?: (x: number, z: number) => boolean,
): { x: number; z: number } | null {
  const halfW = (h.halfWidth ?? CAR_HALF_WIDTH_M) + SLIP_ROOM_M;
  const halfL = (h.halfLength ?? CAR_HALF_LENGTH_M) + SLIP_ROOM_M;
  // Nearly all of them are too far off to get here by then, whichever way they point.
  const reach = halfW + halfL + ROUNDING_M;
  if (Math.abs(px - h.x) > reach + Math.abs(vx - h.vx) * SLIP_SEC || Math.abs(pz - h.z) > reach + Math.abs(vz - h.vz) * SLIP_SEC) return null;
  const speed = flatLength(h.vx, h.vz);
  if (speed < SLIP_MIN_MS || (h.y !== undefined && !isOnStreetLevel(h.y))) return null;
  // In the frame of its body, moving with it.
  const along = (x: number, z: number): number => x * h.fx + z * h.fz;
  const across = (x: number, z: number): number => -x * h.fz + z * h.fx;
  const [dx, dz] = [px - h.x, pz - h.z];
  const [relX, relZ] = [vx - h.vx, vz - h.vz];
  const [a, s, va, vs] = [along(dx, dz), across(dx, dz), along(relX, relZ), across(relX, relZ)];
  // From when to when they are level with it, and whether they are beside it by then.
  let from = 0;
  let to = SLIP_SEC;
  for (const [at, v, half] of [
    [a, va, halfL],
    [s, vs, halfW],
  ]) {
    if (Math.abs(v) < 1e-3) {
      if (Math.abs(at) >= half) return null;
      continue;
    }
    const [t0, t1] = [(-half - at) / v, (half - at) / v];
    from = Math.max(from, Math.min(t0, t1));
    to = Math.min(to, Math.max(t0, t1));
  }
  if (from >= to) return null;
  const end = a >= 0 ? 1 : -1;
  const pastEnd = end * (halfL + 0.02) - (a + va * dt);
  // Already at the nose or tail of one that creeps: a small step back does.
  if (from === 0 && speed < CREEPS_MS && Math.abs(pastEnd) < halfW - Math.abs(s) && !isBlocked?.(px + h.fx * pastEnd, pz + h.fz * pastEnd)) {
    return { x: px + h.fx * pastEnd, z: pz + h.fz * pastEnd };
  }
  const sec = Math.max(dt, from);
  const sideThen = s + vs * sec;
  const nearer = sideThen >= 0 ? 1 : -1;
  for (const side of [nearer, -nearer]) {
    const m = ((side * (halfW + 0.02) - sideThen) * dt) / sec;
    const spot = side * (halfW + 0.02) - s;
    if (isBlocked?.(px - h.fz * spot, pz + h.fx * spot)) continue;
    return { x: px - h.fz * m, z: pz + h.fx * m };
  }
  const push = Math.max(0, halfL + 0.02 - (a + va * dt));
  return { x: px + h.fx * push, z: pz + h.fz * push };
}

type Box = Readonly<PedestrianHazard & { fx: number; fz: number }>;

/** Whether (x, z) is on `h`, or less than `roomM` beside it. */
export const isOn = (x: number, z: number, h: Box, roomM: number): boolean => {
  const [dx, dz] = [x - h.x, z - h.z];
  return Math.abs(dx * h.fx + dz * h.fz) < (h.halfLength ?? CAR_HALF_LENGTH_M) + roomM && Math.abs(-dx * h.fz + dz * h.fx) < (h.halfWidth ?? CAR_HALF_WIDTH_M) + roomM;
};

/**
 * The nearest place for someone whom a moving vehicle stands on right now, clear
 * of all the others too (two that crashed may have them in between); null when
 * none does, or there is no such place.
 */
export function clearSpot(px: number, pz: number, vehicles: readonly Box[], isBlocked?: (x: number, z: number) => boolean): { x: number; z: number } | null {
  const about = vehicles.filter((h) => h.y === undefined || isOnStreetLevel(h.y));
  if (!about.some((h) => flatLength(h.vx, h.vz) >= SLIP_MIN_MS && isOn(px, pz, h, 0))) return null;
  for (let r = CLEAR_STEP_M; r <= CLEAR_REACH_M; r += CLEAR_STEP_M) {
    for (let k = 0; k < CLEAR_WAYS; k++) {
      const turn = (k / CLEAR_WAYS) * Math.PI * 2;
      const [x, z] = [px + Math.cos(turn) * r, pz + Math.sin(turn) * r];
      if (!about.some((h) => isOn(x, z, h, CLEAR_ROOM_M)) && !isBlocked?.(x, z)) return { x, z };
    }
  }
  return null;
}

/** Is a horn sounded at (x, z) by a car facing `headingRad` meant for someone at (px, pz)? */
export function isHonkedAt(px: number, pz: number, honk: { x: number; z: number; headingRad?: number }): boolean {
  const dx = px - honk.x;
  const dz = pz - honk.z;
  const dist = flatLength(dx, dz);
  if (dist >= STARTLE.hornM) return false;
  if (honk.headingRad === undefined || dist < 1) return true;
  return (-Math.sin(honk.headingRad) * dx - Math.cos(honk.headingRad) * dz) / dist > STARTLE.hornCos;
}

export interface SidewalkSegment {
  key: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** Non-null when this segment is a signalized crosswalk. */
  crossing: { node: CityRoadNode; span: CrosswalkSpan } | null;
}

interface EndpointRef {
  segIndex: number;
  atB: boolean;
}

export interface SidewalkNetwork {
  readonly segments: readonly SidewalkSegment[];
  readonly buckets: ReadonlyMap<number, readonly EndpointRef[]>;
  readonly cellSize: number;
  /** True where a car drives at street level: only a crosswalk may lead over it. */
  readonly onRoad: (x: number, z: number) => boolean;
}

const BUCKET_CELL_M = 24;
const CORNER_CONNECT_M = 14;
const MIN_SIDEWALK_SEG_M = 5;
/** How far apart a strip or a link between two strips is tested for roads. */
const ROAD_TEST_STEP_M = 1;
/** Walkers keep this far out of the carriageway. */
const ROAD_CLEAR_M = 0.4;

function bucketKey(cx: number, cz: number): number {
  return ((cx + 4096) << 13) ^ (cz + 4096);
}

/** True when (x, z) lies inside any ground road carriageway (`margin` metres wider, 0.5 at most). */
export function isPointOnGroundRoad(
  nodes: readonly CityRoadNode[],
  groundEdges: readonly EdgeBand[],
  x: number,
  z: number,
  margin = 0.25,
): boolean {
  for (const e of edgesNear(nodes, groundEdges, x, z)) if (distanceToEdge(nodes, e, x, z) < e.halfWidth + margin) return true;
  return false;
}

/** May someone walk straight from one point to the other without stepping onto a road? */
export function isWalkClear(net: Pick<SidewalkNetwork, 'onRoad'>, ax: number, az: number, bx: number, bz: number): boolean {
  const steps = Math.max(1, Math.ceil(flatLength(bx - ax, bz - az) / ROAD_TEST_STEP_M));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (net.onRoad(ax + (bx - ax) * t, az + (bz - az) * t)) return false;
  }
  return true;
}

/**
 * Builds a spatial network of sidewalk strips (both sides of ground non-freeway
 * path streets) and signalized crosswalks so walkers traverse blocks and wait
 * at curbs for walk signals instead of pacing a single strip forever.
 *
 * A strip is cut wherever another road (`groundEdges`) runs over it or
 * `isBlocked` (a building, water) stands on it, so nobody walks along it into
 * traffic. Crosswalks whose curbs are themselves in a road are left out.
 */
export function buildSidewalkNetwork(...args: Parameters<typeof sidewalkNetworkSteps>): SidewalkNetwork {
  return runSteps(sidewalkNetworkSteps(...args));
}

/** `buildSidewalkNetwork`, with places to take a break. */
export function* sidewalkNetworkSteps(
  nodes: readonly CityRoadNode[],
  sidewalkEdges: readonly EdgeBand[],
  crosswalks: readonly { node: CityRoadNode; span: CrosswalkSpan }[],
  groundEdges: readonly EdgeBand[] = [],
  isBlocked: (x: number, z: number) => boolean = () => false,
): Steps<SidewalkNetwork> {
  const segments: SidewalkSegment[] = [];
  const buckets = new Map<number, EndpointRef[]>();
  const onRoad = (x: number, z: number): boolean => isPointOnGroundRoad(nodes, groundEdges, x, z, ROAD_CLEAR_M);

  const addBucket = (x: number, z: number, ref: EndpointRef) => {
    const k = bucketKey(Math.floor(x / BUCKET_CELL_M), Math.floor(z / BUCKET_CELL_M));
    let list = buckets.get(k);
    if (!list) {
      list = [];
      buckets.set(k, list);
    }
    list.push(ref);
  };

  const pushSeg = (ax: number, az: number, bx: number, bz: number, crossing: SidewalkSegment['crossing']): void => {
    const segIndex = segments.length;
    segments.push({ key: segIndex, ax, az, bx, bz, crossing });
    addBucket(ax, az, { segIndex, atB: false });
    addBucket(bx, bz, { segIndex, atB: true });
  };

  /** Adds the clear stretches of the line from a to b. */
  const layStrip = (ax: number, az: number, bx: number, bz: number): void => {
    const len = flatLength(bx - ax, bz - az);
    const steps = Math.ceil(len / ROAD_TEST_STEP_M);
    let from = -1;
    for (let i = 0; i <= steps + 1; i++) {
      const t = i / steps;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      if (i <= steps && !onRoad(x, z) && !isBlocked(x, z)) {
        if (from < 0) from = t;
        continue;
      }
      if (from >= 0) {
        const to = (i - 1) / steps;
        if ((to - from) * len >= MIN_SIDEWALK_SEG_M) {
          pushSeg(ax + (bx - ax) * from, az + (bz - az) * from, ax + (bx - ax) * to, az + (bz - az) * to, null);
        }
        from = -1;
      }
    }
  };

  for (let i = 0; i < sidewalkEdges.length; i++) {
    if (i % 4 === 0) yield { part: 'sidewalks', done: i / sidewalkEdges.length };
    const e = sidewalkEdges[i];
    const na = nodes[e.a];
    const nb = nodes[e.b];
    if (!na || !nb) continue;
    if ((na.y ?? 0) > 0.3 || (nb.y ?? 0) > 0.3) continue;
    const dx = nb.x - na.x;
    const dz = nb.z - na.z;
    const len = flatLength(dx, dz);
    if (len < MIN_SIDEWALK_SEG_M) continue;
    const offset = Math.max(2, e.halfWidth - 1.5);
    const nx = (-dz / len) * offset;
    const nz = (dx / len) * offset;
    layStrip(na.x + nx, na.z + nz, nb.x + nx, nb.z + nz);
    layStrip(na.x - nx, na.z - nz, nb.x - nx, nb.z - nz);
  }

  for (let i = 0; i < crosswalks.length; i++) {
    const cw = crosswalks[i];
    const { a, b } = cw.span;
    if ((cw.node.y ?? 0) > 0.3 || onRoad(a.x, a.z) || onRoad(b.x, b.z)) continue;
    pushSeg(a.x, a.z, b.x, b.z, cw);
  }

  return { segments, buckets, cellSize: BUCKET_CELL_M, onRoad };
}

export interface NextSidewalkChoice {
  segKey: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  crossing: SidewalkSegment['crossing'];
}

/**
 * Picks a connected sidewalk leg or crosswalk starting near (x, z), avoiding
 * immediate reversal down `lastSegKey` whenever another corner connection exists.
 */
export function pickNextSidewalkSegment(
  net: SidewalkNetwork,
  x: number,
  z: number,
  lastSegKey: number,
  seed: number,
  isBlocked?: (px: number, pz: number) => boolean,
): NextSidewalkChoice | null {
  if (net.segments.length === 0) return null;
  const cx = Math.floor(x / net.cellSize);
  const cz = Math.floor(z / net.cellSize);
  const candidates: Array<{ choice: NextSidewalkChoice; distSq: number }> = [];
  const maxDistSq = CORNER_CONNECT_M * CORNER_CONNECT_M;

  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const list = net.buckets.get(bucketKey(cx + ox, cz + oz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const ref = list[i];
        const seg = net.segments[ref.segIndex];
        if (seg.key === lastSegKey) continue;
        const sx = ref.atB ? seg.bx : seg.ax;
        const sz = ref.atB ? seg.bz : seg.az;
        const ex = ref.atB ? seg.ax : seg.bx;
        const ez = ref.atB ? seg.az : seg.bz;
        const dSq = (sx - x) * (sx - x) + (sz - z) * (sz - z);
        if (dSq > maxDistSq) continue;
        if (isBlocked && (isBlocked(sx, sz) || isBlocked(ex, ez))) continue;
        if (!isWalkClear(net, x, z, sx, sz)) continue;
        candidates.push({
          choice: { segKey: seg.key, ax: sx, az: sz, bx: ex, bz: ez, crossing: seg.crossing },
          distSq: dSq,
        });
      }
    }
  }

  if (candidates.length === 0) return null;
  // Prefer corners closely attached to the current curb (within 6.5m) if any exist.
  const close = candidates.filter((c) => c.distSq <= 6.5 * 6.5);
  const pool = close.length > 0 ? close : candidates;
  const idx = Math.abs(seed) % pool.length;
  return pool[idx].choice;
}

/**
 * Plans a multi-leg connected sidewalk & crosswalk errand using bounded A*
 * over the `SidewalkNetwork`, starting near `(startX, startZ)` and heading
 * toward a reachable destination segment selected by `seed` (80–260 m away).
 * Returns an ordered list of legs (empty if unreachable within expansion budget).
 */
export function planSidewalkErrand(
  net: SidewalkNetwork,
  startX: number,
  startZ: number,
  lastSegKey: number,
  seed: number,
  isBlocked?: (px: number, pz: number) => boolean,
  maxExpansions = 96,
): NextSidewalkChoice[] {
  const segCount = net.segments.length;
  if (segCount === 0) return [];

  // Pick a reasonable errand goal segment 60..260 m away.
  let goalSeg = -1;
  const startIdx = Math.abs(seed) % segCount;
  const step = Math.max(1, Math.floor(segCount / 24));
  for (let k = 0; k < Math.min(24, segCount); k++) {
    const s = net.segments[(startIdx + k * step) % segCount];
    if (s.key === lastSegKey) continue;
    const mx = (s.ax + s.bx) * 0.5;
    const mz = (s.az + s.bz) * 0.5;
    const d = flatLength(mx - startX, mz - startZ);
    if (d >= 60 && d <= 260) {
      goalSeg = s.key;
      break;
    }
  }
  if (goalSeg < 0) return [];
  const goal = net.segments[goalSeg];
  const gx = (goal.ax + goal.bx) * 0.5;
  const gz = (goal.az + goal.bz) * 0.5;

  const first = pickNextSidewalkSegment(net, startX, startZ, lastSegKey, seed, isBlocked);
  if (!first) return [];

  interface AStarNode {
    choice: NextSidewalkChoice;
    g: number;
    f: number;
    parent: number;
  }

  const nodes: AStarNode[] = [{ choice: first, g: 0, f: flatLength(first.bx - gx, first.bz - gz), parent: -1 }];
  const open: number[] = [0];
  const visited = new Set<number>([first.segKey]);
  const maxDistSq = CORNER_CONNECT_M * CORNER_CONNECT_M;

  let bestIdx = 0;
  let bestH = flatLength(first.bx - gx, first.bz - gz);
  let expansions = 0;

  while (open.length > 0 && expansions < maxExpansions) {
    expansions++;
    // Pop lowest f-score node.
    let openPos = 0;
    for (let i = 1; i < open.length; i++) {
      if (nodes[open[i]].f < nodes[open[openPos]].f) openPos = i;
    }
    const curIdx = open.splice(openPos, 1)[0];
    const cur = nodes[curIdx];
    const curH = flatLength(cur.choice.bx - gx, cur.choice.bz - gz);
    if (curH < bestH) {
      bestH = curH;
      bestIdx = curIdx;
    }
    if (cur.choice.segKey === goalSeg || curH < 18) {
      bestIdx = curIdx;
      break;
    }

    const cx = Math.floor(cur.choice.bx / net.cellSize);
    const cz = Math.floor(cur.choice.bz / net.cellSize);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = net.buckets.get(bucketKey(cx + ox, cz + oz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const ref = list[i];
          const seg = net.segments[ref.segIndex];
          if (visited.has(seg.key)) continue;
          const sx = ref.atB ? seg.bx : seg.ax;
          const sz = ref.atB ? seg.bz : seg.az;
          const ex = ref.atB ? seg.ax : seg.bx;
          const ez = ref.atB ? seg.az : seg.bz;
          const dSq = (sx - cur.choice.bx) * (sx - cur.choice.bx) + (sz - cur.choice.bz) * (sz - cur.choice.bz);
          if (dSq > maxDistSq) continue;
          if (isBlocked && (isBlocked(sx, sz) || isBlocked(ex, ez))) continue;
          if (!isWalkClear(net, cur.choice.bx, cur.choice.bz, sx, sz)) continue;
          visited.add(seg.key);
          const legLen = flatLength(ex - sx, ez - sz);
          // Slightly prefer sidewalks over crossing streets when cost is comparable.
          const g = cur.g + legLen + (seg.crossing ? 6 : 0);
          const h = flatLength(ex - gx, ez - gz);
          const newIdx = nodes.length;
          nodes.push({
            choice: { segKey: seg.key, ax: sx, az: sz, bx: ex, bz: ez, crossing: seg.crossing },
            g,
            f: g + h,
            parent: curIdx,
          });
          open.push(newIdx);
        }
      }
    }
  }

  // Reconstruct path (limit to 8 legs so errands refresh naturally).
  const path: NextSidewalkChoice[] = [];
  let trace = bestIdx;
  while (trace >= 0) {
    path.push(nodes[trace].choice);
    trace = nodes[trace].parent;
  }
  path.reverse();
  return path.slice(0, 8);
}

/**
 * Computes a clean staggered waiting spot along a crosswalk curb so multiple
 * pedestrians queued at a red signal line up neatly instead of overlapping.
 */
export function crosswalkQueueOffset(
  span: CrosswalkSpan,
  atEndB: boolean,
  queueSlot: number,
): { ox: number; oz: number } {
  if (queueSlot <= 0) return { ox: 0, oz: 0 };
  const dx = span.b.x - span.a.x;
  const dz = span.b.z - span.a.z;
  const len = flatLength(dx, dz) || 1;
  // Direction pointing back onto the sidewalk away from the curb.
  const backSign = atEndB ? 1 : -1;
  const bx = (dx / len) * backSign;
  const bz = (dz / len) * backSign;
  const tx = -bz;
  const tz = bx;
  const row = Math.floor(queueSlot / 2);
  const col = queueSlot % 2 === 0 ? -0.45 : 0.45;
  const backDist = Math.min(2.4, 0.7 * row);
  return {
    ox: tx * col + bx * backDist,
    oz: tz * col + bz * backDist,
  };
}

/**
 * Standing or no faster than this, a vehicle is walked round (from a fast one people leap); this
 * near to its middle.
 */
export const AVOID_MAX_MS = 3.8;
export const AVOID_RADIUS_M = 3.8;
const NOTHING_NEAR = { sx: 0, sz: 0 } as const;

/**
 * Dynamic pedestrian steering offset around stopped/yielded ground vehicles
 * and nearby street props. Strictly ignores elevated vehicles (> 2.8 m above ground).
 */
export function computePedestrianAvoidance(
  px: number,
  pz: number,
  hazards: ReadonlyArray<Readonly<PedestrianHazard>>,
  hazardCount: number,
  props?: ReadonlyArray<{ position: { x: number; y: number; z: number }; radius?: number }>,
): Readonly<{ sx: number; sz: number }> {
  if (hazardCount === 0 && !props?.length) return NOTHING_NEAR;
  let sx = 0;
  let sz = 0;

  for (let i = 0; i < hazardCount; i++) {
    const h = hazards[i];
    const radius = AVOID_RADIUS_M;
    const dx = px - h.x;
    const dz = pz - h.z;
    // Nearly every vehicle is streets away: this check runs for each of them and each walker.
    if (dx > radius || dx < -radius || dz > radius || dz < -radius) continue;
    if (h.y !== undefined && !isOnStreetLevel(h.y)) continue;
    const speed = flatLength(h.vx, h.vz);
    // Only steer smoothly around stopped/slow cars (fast cars trigger dive/hop instead).
    if (speed > AVOID_MAX_MS) continue;
    const dist = flatLength(dx, dz);
    if (dist > 0.05 && dist < radius) {
      const push = (1 - dist / radius) * 2.2;
      sx += (dx / dist) * push;
      sz += (dz / dist) * push;
    }
  }

  if (props) {
    for (let i = 0; i < props.length; i++) {
      const pr = props[i];
      if (Math.abs(pr.position.y - 0.5) > 2.5) continue;
      const dx = px - pr.position.x;
      const dz = pz - pr.position.z;
      const dist = flatLength(dx, dz);
      const radius = (pr.radius ?? 0.7) + 1.1;
      if (dist > 0.05 && dist < radius) {
        const push = (1 - dist / radius) * 1.4;
        sx += (dx / dist) * push;
        sz += (dz / dist) * push;
      }
    }
  }

  const mag = flatLength(sx, sz);
  if (mag > 2.0) {
    sx = (sx / mag) * 2.0;
    sz = (sz / mag) * 2.0;
  }
  return { sx, sz };
}

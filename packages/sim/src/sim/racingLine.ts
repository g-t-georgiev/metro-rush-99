import { leastCurvatureOffsets } from './leastCurvature';
import { clamp } from '../engine/math';
import { runSteps, type Steps } from '../engine/steps';
import { raycastWorld, SpatialHashGrid, StaticCollider } from '../engine/physics';
import type { CityRoadGraph } from '../game/cityBake';
import { distanceToEdge, edgesNear } from '../game/roadNetwork';
import { planRoadRoute, RoutePoint } from '../game/roadRoute';
import type { CorridorRoom } from './roadCorridor';

/** Standard gravitational acceleration for lateral grip curve v = sqrt(mu * g * R). */
export const GRAVITY_MS2 = 9.81;
const MIN_RACING_SPEED_MS = 6.5;
const DEFAULT_STEP_M = 10;
const DEFAULT_HALF_WIDTH_M = 9.5;
/** A car's middle keeps this far from the edge of the room it has. */
export const DEFAULT_MARGIN_M = 1.65;
const DEFAULT_SWING_M = 18;

export interface TrackRibbonSample {
  index: number;
  /** Arc distance from start of ribbon centerline (m). */
  s: number;
  /** Segment length from this sample to next sample (m). */
  segLenM: number;
  /** Centerline X/Z (m). */
  cx: number;
  cz: number;
  /** The road's height, where the points of the line had one, m. */
  y?: number;
  /** Unit forward tangent along centerline. */
  tx: number;
  tz: number;
  /** Unit right-hand lateral normal (-tz, tx). */
  nx: number;
  nz: number;
  /** Usable distance from centerline to left boundary (m, positive). */
  leftBoundM: number;
  /** Usable distance from centerline to right boundary (m, positive). */
  rightBoundM: number;
  /** The same for the racing line, which may use the strip beside the road too. */
  lineLeftM: number;
  lineRightM: number;
  /** Surface friction multiplier at this sample (dry asphalt ~ 1.0). */
  surfaceGrip: number;
  /** Optimal racing line offset from centerline (negative = left, positive = right). */
  racingOffsetM: number;
  /** Optimal outside-apex-outside world X/Z (m). */
  rx: number;
  rz: number;
  /** Signed curvature along solved racing line (1/m; positive = turns right). */
  curvatureSigned: number;
  /** Local curvature radius R along solved racing line (m). */
  curvatureRadiusM: number;
  /** Local curvature radius R along raw centerline (m), for geometry benchmarks. */
  centerCurvatureRadiusM: number;
}

export interface TrackRibbon {
  closed: boolean;
  totalLengthM: number;
  samples: TrackRibbonSample[];
}

export interface TrackRibbonOptions {
  closed?: boolean;
  stepM?: number;
  defaultHalfWidthM?: number;
  vehicleMarginM?: number;
  /** Looking round a point for walls and roads takes a while: `trackRibbonSteps` offers a break after this many. */
  pointsPerStep?: number;
  /** The line swings out for a bend over about this many metres. */
  swingM?: number;
  roadGraph?: CityRoadGraph;
  spatialGrid?: SpatialHashGrid;
  getSurfaceGrip?: (x: number, z: number) => number;
  /** Half the width there is at a point, where the line has less than the road. */
  halfWidthAt?: (x: number, z: number) => number;
  /** The room beside a point of a line along (tx, tz), for `halfStepM` either way; else the road's width up to the first wall. */
  roomAt?: (x: number, z: number, tx: number, tz: number, halfStepM: number, y?: number) => CorridorRoom;
}

export interface RacingSpeedProfileParams {
  topSpeedMs: number;
  /** Effective tire lateral mu (e.g. vehicle.lateralGrip / 9.81, typically 0.85..1.45). */
  mu: number;
  /** Maximum braking deceleration capability, m/s². */
  brakeDecelMs2: number;
  /** Cornering confidence scalar (0.5..1.6), modulates mu utilization. */
  corneringConfidence?: number;
  /** Braking safety margin (>1 brakes earlier, <1 brakes deeper). */
  brakingMargin?: number;
  /** Minimum corner floor speed, m/s. */
  minSpeedMs?: number;
}

export interface TrackSpeedProfile {
  targetSpeeds: Float32Array;
  curvatureSpeeds: Float32Array;
  /** True at samples where the car is actively decelerating into an upcoming apex. */
  brakingZone: Uint8Array;
}

export interface RibbonProjection {
  sampleIndex: number;
  nextIndex: number;
  s: number;
  /** Signed lateral distance from centerline (negative = left, positive = right). */
  lateralOffsetM: number;
  distSq: number;
}

/** Canonical multi-line corridor fractions across [-leftBound, +rightBound]. */
export const CORRIDOR_LANE_FRACTIONS = [-0.72, -0.36, 0, 0.36, 0.72] as const;

function dedupePoints(pts: ReadonlyArray<RoutePoint>, minGapM = 1.0): RoutePoint[] {
  const out: RoutePoint[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.z - prev.z) >= minGapM) {
      out.push({ x: p.x, z: p.z, y: p.y });
    }
  }
  return out;
}

function resamplePolyline(pts: ReadonlyArray<RoutePoint>, closed: boolean, stepM: number): RoutePoint[] {
  if (pts.length < 2) return pts.map((p) => ({ ...p }));
  const clean = dedupePoints(pts, 1.0);
  if (closed && clean.length >= 3) {
    const first = clean[0];
    const last = clean[clean.length - 1];
    if (Math.hypot(first.x - last.x, first.z - last.z) < stepM * 0.6) {
      clean.pop();
    }
  }
  if (clean.length < 2) return clean;

  // Mild corner chamfer before uniform subdivision so 90° street corners turn smoothly.
  const smoothed: RoutePoint[] = [];
  const n = clean.length;
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      smoothed.push(clean[i]);
      continue;
    }
    const prev = clean[(i - 1 + n) % n];
    const curr = clean[i];
    const next = clean[(i + 1) % n];
    const dIn = Math.hypot(curr.x - prev.x, curr.z - prev.z);
    const dOut = Math.hypot(next.x - curr.x, next.z - curr.z);
    if (dIn < 2 || dOut < 2) {
      smoothed.push(curr);
      continue;
    }
    const ux = (curr.x - prev.x) / dIn;
    const uz = (curr.z - prev.z) / dIn;
    const vx = (next.x - curr.x) / dOut;
    const vz = (next.z - curr.z) / dOut;
    const dot = clamp(ux * vx + uz * vz, -1, 1);
    if (dot > 0.96) {
      smoothed.push(curr);
      continue;
    }
    const cut = Math.min(stepM * 1.15, dIn * 0.28, dOut * 0.28);
    smoothed.push({ x: curr.x - ux * cut, z: curr.z - uz * cut, y: curr.y });
    smoothed.push({ x: curr.x + vx * cut, z: curr.z + vz * cut, y: curr.y });
  }

  // Evenly spaced: the solver and the curvature both count on it.
  if (closed) smoothed.push(smoothed[0]);
  let total = 0;
  for (let i = 1; i < smoothed.length; i++) total += Math.hypot(smoothed[i].x - smoothed[i - 1].x, smoothed[i].z - smoothed[i - 1].z);
  const pieces = Math.max(1, Math.round(total / stepM));
  const step = total / pieces;
  const out: RoutePoint[] = [{ ...smoothed[0] }];
  let gone = 0;
  for (let i = 1; i < smoothed.length; i++) {
    const [a, b] = [smoothed[i - 1], smoothed[i]];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    while (out.length < pieces && out.length * step <= gone + len) {
      const t = len > 0 ? (out.length * step - gone) / len : 0;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y === undefined || b.y === undefined ? undefined : a.y + (b.y - a.y) * t });
    }
    gone += len;
  }
  if (!closed) out.push({ ...smoothed[smoothed.length - 1] });
  return out;
}

/**
 * Signed Menger curvature of three points (A -> B -> C).
 * Positive when turning right in Metro Rush's XZ frame (heading 0 = -Z).
 */
export function signedMengerCurvature(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
): number {
  const ux = bx - ax;
  const uz = bz - az;
  const vx = cx - bx;
  const vz = cz - bz;
  const wx = cx - ax;
  const wz = cz - az;
  const a = Math.hypot(ux, uz);
  const b = Math.hypot(vx, vz);
  const c = Math.hypot(wx, wz);
  const denom = a * b * c;
  if (denom < 1e-4) return 0;
  // 2 * signed triangle area: u.x * v.z - u.z * v.x
  const area2 = ux * vz - uz * vx;
  return (2 * area2) / denom;
}

const boundOrigin = { x: 0, y: 0, z: 0 };
const boundDir = { x: 0, y: 0, z: 0 };
const boundScratch: StaticCollider[] = [];

function measureRibbonSideBound(
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  roadHalfWidth: number,
  spatialGrid?: SpatialHashGrid,
): number {
  let bound = roadHalfWidth;
  if (spatialGrid) {
    boundScratch.length = 0;
    const maxCheck = roadHalfWidth + 2;
    const cols = spatialGrid.queryRadius(x + dirX * maxCheck * 0.5, z + dirZ * maxCheck * 0.5, maxCheck * 0.75 + 2, boundScratch);
    boundOrigin.x = x;
    boundOrigin.y = 0.75;
    boundOrigin.z = z;
    boundDir.x = dirX;
    boundDir.y = 0;
    boundDir.z = dirZ;
    const hit = raycastWorld(boundOrigin, boundDir, maxCheck, cols);
    if (hit && Math.abs(hit.normal.y) <= 0.45) {
      bound = Math.min(bound, Math.max(2.2, hit.distance));
    }
  }
  return bound;
}

/** The width of the road the line runs on, up to the first wall on either side. */
function roadRoom(curr: Readonly<RoutePoint>, nx: number, nz: number, defaultHalfWidthM: number, mostM: number, options: TrackRibbonOptions): CorridorRoom {
  let roadHalfWidth = defaultHalfWidthM;
  if (options.roadGraph?.edges && options.roadGraph.nodes.length > 0) {
    // The road the line runs on, not a wider one beside it.
    let bestDist = Infinity;
    for (const e of edgesNear(options.roadGraph.nodes, options.roadGraph.edges, curr.x, curr.z)) {
      const d = distanceToEdge(options.roadGraph.nodes, e, curr.x, curr.z);
      if (d < bestDist - 0.1 || (d < bestDist + 0.1 && e.halfWidth < roadHalfWidth)) {
        bestDist = Math.min(d, bestDist);
        roadHalfWidth = e.halfWidth;
      }
    }
  }
  const half = Math.min(roadHalfWidth, mostM);
  const left = measureRibbonSideBound(curr.x, curr.z, -nx, -nz, half, options.spatialGrid);
  const right = measureRibbonSideBound(curr.x, curr.z, nx, nz, half, options.spatialGrid);
  return { left: { roadM: left, lineM: left }, right: { roadM: right, lineM: right } };
}

/**
 * Builds a TrackRibbon with explicit left/right boundaries and runs an iterative
 * minimum-curvature solver to compute the optimal Outside -> Apex -> Outside racing line.
 */
export function buildTrackRibbon(centerPoints: ReadonlyArray<RoutePoint>, options: TrackRibbonOptions = {}): TrackRibbon {
  return runSteps(trackRibbonSteps(centerPoints, options));
}

const POINTS_PER_STEP = 60;

/** `buildTrackRibbon` in steps, for the loading screen and for lines made while driving. */
export function* trackRibbonSteps(centerPoints: ReadonlyArray<RoutePoint>, options: TrackRibbonOptions = {}): Steps<TrackRibbon> {
  const closed = Boolean(options.closed);
  const stepM = options.stepM ?? DEFAULT_STEP_M;
  const defaultHalfWidthM = options.defaultHalfWidthM ?? DEFAULT_HALF_WIDTH_M;
  const margin = options.vehicleMarginM ?? DEFAULT_MARGIN_M;
  const pointsPerStep = options.pointsPerStep ?? POINTS_PER_STEP;
  const pts = resamplePolyline(centerPoints, closed, stepM);
  const n = pts.length;
  const samples: TrackRibbonSample[] = [];
  if (n === 0) return { closed, totalLengthM: 0, samples };

  let totalLengthM = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && i % pointsPerStep === 0) yield { part: 'races', done: i / n };
    const curr = pts[i];
    const prev = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
    const next = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    let dx = next.x - prev.x;
    let dz = next.z - prev.z;
    const len = Math.hypot(dx, dz);
    if (len > 1e-4) {
      dx /= len;
      dz /= len;
    } else {
      dx = 0;
      dz = -1;
    }
    const nx = -dz;
    const nz = dx;

    const most = options.halfWidthAt?.(curr.x, curr.z) ?? Infinity;
    const room = options.roomAt?.(curr.x, curr.z, dx, dz, stepM / 2, curr.y) ?? roadRoom(curr, nx, nz, defaultHalfWidthM, most, options);
    const leftBoundM = Math.min(most, room.left.roadM);
    const rightBoundM = Math.min(most, room.right.roadM);
    const segNext = closed || i < n - 1 ? pts[(i + 1) % n] : curr;
    const segLenM = closed || i < n - 1 ? Math.hypot(segNext.x - curr.x, segNext.z - curr.z) : 0;

    let centerKappa = 0;
    if (n >= 3 && (closed || (i > 0 && i < n - 1))) {
      centerKappa = signedMengerCurvature(prev.x, prev.z, curr.x, curr.z, next.x, next.z);
    }

    samples.push({
      index: i,
      s: totalLengthM,
      segLenM,
      cx: curr.x,
      cz: curr.z,
      y: curr.y,
      tx: dx,
      tz: dz,
      nx,
      nz,
      leftBoundM,
      rightBoundM,
      lineLeftM: Math.min(most, room.left.lineM),
      lineRightM: Math.min(most, room.right.lineM),
      surfaceGrip: options.getSurfaceGrip ? options.getSurfaceGrip(curr.x, curr.z) : 1.0,
      racingOffsetM: 0,
      rx: curr.x,
      rz: curr.z,
      curvatureSigned: centerKappa,
      curvatureRadiusM: 1 / Math.max(Math.abs(centerKappa), 1e-5),
      centerCurvatureRadiusM: 1 / Math.max(Math.abs(centerKappa), 1e-5),
    });
    totalLengthM += segLenM;
  }

  if (n >= 4) {
    yield { part: 'races', done: 1 };
    optimizeOutsideApexOutside(samples, closed, margin, options.swingM ?? DEFAULT_SWING_M);
  }

  return { closed, totalLengthM, samples };
}

/** A closed line is worked out as an open one that runs on this many points past its start, and before it. */
const WRAP = 40;

/** Inside a tight bend neighbouring points come together: no nearer than this share of the way to where they would meet. */
const FOLD_SHARE = 0.7;

/** How sharply the middle itself turns right between a sample and the next, 1/m. */
function middleTurn(a: TrackRibbonSample, b: TrackRibbonSample): number {
  return Math.atan2(a.tx * b.tz - a.tz * b.tx, a.tx * b.tx + a.tz * b.tz) / Math.max(1, Math.hypot(b.cx - a.cx, b.cz - a.cz));
}

/** Puts every sample's racing line where it bends least within the room there is. */
function optimizeOutsideApexOutside(samples: TrackRibbonSample[], closed: boolean, margin: number, swingM: number): void {
  const n = samples.length;
  const wrap = closed ? WRAP : 0;
  const of = (pick: (s: TrackRibbonSample) => number) => Float64Array.from({ length: n + 2 * wrap }, (_, i) => pick(samples[(((i - wrap) % n) + n) % n]));
  const middle = { x: of((s) => s.cx), z: of((s) => s.cz), nx: of((s) => s.nx), nz: of((s) => s.nz) };
  const lo = of((s) => -Math.max(0.25, s.lineLeftM - margin));
  const hi = of((s) => Math.max(0.25, s.lineRightM - margin));
  for (let i = 0; i + 1 < lo.length; i++) {
    const [a, b] = [samples[(((i - wrap) % n) + n) % n], samples[(((i + 1 - wrap) % n) + n) % n]];
    const turn = middleTurn(a, b);
    if (turn > 0) [hi[i], hi[i + 1]] = [Math.min(hi[i], FOLD_SHARE / turn), Math.min(hi[i + 1], FOLD_SHARE / turn)];
    else if (turn < 0) [lo[i], lo[i + 1]] = [Math.max(lo[i], FOLD_SHARE / turn), Math.max(lo[i + 1], FOLD_SHARE / turn)];
  }
  const offsets = leastCurvatureOffsets(middle, lo, hi, swingM);
  const rx = Float64Array.from(samples, (s, i) => s.cx + s.nx * offsets[i + wrap]);
  const rz = Float64Array.from(samples, (s, i) => s.cz + s.nz * offsets[i + wrap]);
  const idx = (i: number): number => (closed ? (i + n) % n : clamp(i, 0, n - 1));
  const first = closed ? 0 : 1;
  const last = closed ? n - 1 : n - 2;
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    s.racingOffsetM = offsets[i + wrap];
    s.rx = rx[i];
    s.rz = rz[i];
    const [a, b] = [idx(i - 1), idx(i + 1)];
    s.curvatureSigned = i < first || i > last ? 0 : signedMengerCurvature(rx[a], rz[a], rx[i], rz[i], rx[b], rz[b]);
    s.curvatureRadiusM = 1 / Math.max(Math.abs(s.curvatureSigned), 1e-5);
  }
}

/**
 * Allocation-free speed profile solver: reuses or initializes `out` buffers and
 * computes v = sqrt(mu * g * R) + backward braking curves along `ribbon`.
 */
export function solveSpeedProfileInto(
  ribbon: TrackRibbon,
  params: RacingSpeedProfileParams,
  out?: TrackSpeedProfile,
): TrackSpeedProfile {
  const n = ribbon.samples.length;
  const profile: TrackSpeedProfile =
    out && out.targetSpeeds.length === n
      ? out
      : {
          targetSpeeds: new Float32Array(n),
          curvatureSpeeds: new Float32Array(n),
          brakingZone: new Uint8Array(n),
        };
  if (n === 0) return profile;

  const { targetSpeeds, curvatureSpeeds, brakingZone } = profile;
  brakingZone.fill(0);
  const confidence = clamp(params.corneringConfidence ?? 1.0, 0.5, 1.6);
  const margin = clamp(params.brakingMargin ?? 1.0, 0.7, 1.5);
  const minSpd = params.minSpeedMs ?? MIN_RACING_SPEED_MS;
  const effBrake = Math.max(3.5, params.brakeDecelMs2 / margin);

  for (let i = 0; i < n; i++) {
    const s = ribbon.samples[i];
    const effMu = Math.max(0.25, params.mu * s.surfaceGrip * confidence);
    const vCurve = Math.sqrt(effMu * GRAVITY_MS2 * s.curvatureRadiusM);
    const clamped = clamp(vCurve, minSpd, params.topSpeedMs);
    curvatureSpeeds[i] = clamped;
    targetSpeeds[i] = clamped;
  }

  // Propagate braking curves backward from corner apexes along arc length.
  const passes = ribbon.closed ? 2 : 1;
  for (let pass = 0; pass < passes; pass++) {
    for (let k = n - 1; k >= 0; k--) {
      if (!ribbon.closed && k === n - 1) continue;
      const nextIdx = (k + 1) % n;
      const ds = Math.max(0.5, ribbon.samples[k].segLenM);
      const nextV = targetSpeeds[nextIdx];
      const maxEntryV = Math.sqrt(nextV * nextV + 2 * effBrake * ds);
      if (maxEntryV < targetSpeeds[k]) {
        targetSpeeds[k] = maxEntryV;
        if (targetSpeeds[k] > nextV + 0.35) {
          brakingZone[k] = 1;
        }
      }
    }
  }

  return profile;
}

/**
 * Backward braking & corner speed profile solver using v = sqrt(mu * g * R)
 * along every sample of the solved racing line, propagating backward braking envelopes.
 */
export function solveSpeedProfile(
  ribbon: TrackRibbon,
  params: RacingSpeedProfileParams,
): TrackSpeedProfile {
  return solveSpeedProfileInto(ribbon, params);
}

/** Advances `forwardM` along `ribbon` from `fromIndex` and returns the destination sample index. */
export function advanceRibbonIndex(ribbon: TrackRibbon, fromIndex: number, forwardM: number): number {
  const n = ribbon.samples.length;
  if (n === 0) return 0;
  let idx = clamp(fromIndex, 0, n - 1);
  let remaining = Math.max(0, forwardM);
  let steps = 0;
  while (remaining > 0 && steps < n) {
    const stepLen = Math.max(0.5, ribbon.samples[idx].segLenM);
    if (!ribbon.closed && idx >= n - 1) break;
    remaining -= stepLen;
    idx = (idx + 1) % n;
    steps++;
  }
  return idx;
}

/** How far past the usable width a straight line to the aim point may cut a corner. */
const CUT_SLACK_M = 0.4;

/**
 * The sample to aim at from (x, z): up to `forwardM` on, but no further than
 * a straight line there, `lateralOffsetM` off the centre, stays on the road.
 * Never nearer than `minM`, so a car that is off the line can still join it.
 */
export function sightedRibbonIndex(ribbon: TrackRibbon, fromIndex: number, x: number, z: number, lateralOffsetM: number, minM: number, forwardM: number): number {
  const { samples } = ribbon;
  const last = advanceRibbonIndex(ribbon, fromIndex, forwardM);
  let best = advanceRibbonIndex(ribbon, fromIndex, minM);
  for (let i = best; i !== last; ) {
    i = (i + 1) % samples.length;
    const aim = sampleCorridorPoint(samples[i], lateralOffsetM);
    const [dx, dz] = [aim.x - x, aim.z - z];
    let clear = true;
    for (let k = (fromIndex + 1) % samples.length; k !== i && clear; k = (k + 1) % samples.length) {
      const s = samples[k];
      // Where the straight line passes this sample, how far to its side.
      const along = dx * s.tx + dz * s.tz;
      const t = ((s.cx - x) * s.tx + (s.cz - z) * s.tz) / along;
      if (Math.abs(along) < 1e-3) clear = false;
      else if (t > 0 && t < 1) {
        const side = (x + dx * t - s.cx) * s.nx + (z + dz * t - s.cz) * s.nz;
        clear = side > -(s.leftBoundM - DEFAULT_MARGIN_M + CUT_SLACK_M) && side < s.rightBoundM - DEFAULT_MARGIN_M + CUT_SLACK_M;
      }
    }
    if (!clear) break;
    best = i;
  }
  return best;
}

/**
 * Converts a lateral corridor offset (or normalized lane index) into a concrete
 * world coordinate clamped cleanly inside the ribbon's left/right walls.
 */
export function sampleCorridorPoint(
  sample: TrackRibbonSample,
  lateralOffsetM: number,
  margin = DEFAULT_MARGIN_M,
): { x: number; z: number; clampedOffsetM: number } {
  const minOff = -Math.max(0.2, sample.leftBoundM - margin);
  const maxOff = Math.max(0.2, sample.rightBoundM - margin);
  const clampedOffsetM = clamp(lateralOffsetM, minOff, maxOff);
  return {
    x: sample.cx + sample.nx * clampedOffsetM,
    z: sample.cz + sample.nz * clampedOffsetM,
    clampedOffsetM,
  };
}

/** Maps a normalized corridor slot fraction (-1..+1) around the ribbon center to lateral metres. */
export function corridorFractionToOffset(
  sample: TrackRibbonSample,
  fraction: number,
  margin = DEFAULT_MARGIN_M,
): number {
  if (fraction < 0) {
    return fraction * Math.max(0.2, sample.leftBoundM - margin);
  }
  return fraction * Math.max(0.2, sample.rightBoundM - margin);
}

/**
 * Projects a vehicle world position onto the nearest sample of `ribbon` (local window when `hintIndex` given),
 * from sample `first` to `last`: where a line comes by a place twice, those say which time it is.
 */
export function projectOntoRibbon(
  ribbon: TrackRibbon,
  x: number,
  z: number,
  hintIndex = -1,
  first = 0,
  last = Infinity,
): RibbonProjection {
  const samples = ribbon.samples;
  const n = samples.length;
  if (n === 0) {
    return { sampleIndex: 0, nextIndex: 0, s: 0, lateralOffsetM: 0, distSq: 0 };
  }
  let bestIdx = 0;
  let bestDistSq = Infinity;

  if (hintIndex >= 0 && hintIndex < n) {
    const window = 14;
    for (let offset = -4; offset <= window; offset++) {
      const idx = ribbon.closed ? ((hintIndex + offset) % n + n) % n : clamp(hintIndex + offset, 0, n - 1);
      if (idx < first || idx > last) continue;
      const s = samples[idx];
      const dx = x - s.cx;
      const dz = z - s.cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = idx;
      }
    }
  }

  // Fallback global search when hint is absent or far away (> 45m).
  if (bestDistSq > 45 * 45) {
    for (let i = first; i < Math.min(n, last + 1); i++) {
      const s = samples[i];
      const dx = x - s.cx;
      const dz = z - s.cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }
  }

  const s = samples[bestIdx];
  const dx = x - s.cx;
  const dz = z - s.cz;
  const lateralOffsetM = dx * s.nx + dz * s.nz;
  const along = dx * s.tx + dz * s.tz;
  const nextIndex = ribbon.closed ? (bestIdx + 1) % n : Math.min(n - 1, bestIdx + 1);
  return {
    sampleIndex: bestIdx,
    nextIndex,
    s: clamp(s.s + along, 0, ribbon.totalLengthM),
    lateralOffsetM,
    distSq: bestDistSq,
  };
}

/**
 * Builds and solves an entire mission's TrackRibbon through all checkpoints (and back to start
 * for closed circuit tracks) using the city's road graph and spatial bounds.
 */
export function solveMissionRibbon(
  graph: CityRoadGraph,
  start: { x: number; z: number },
  checkpoints: ReadonlyArray<{ x: number; z: number }>,
  options: TrackRibbonOptions = {},
): TrackRibbon {
  return buildTrackRibbon(missionWay(graph, start, checkpoints, options.closed), options);
}

/** The road through all checkpoints, and back to the start of a closed one. */
export function missionWay(graph: CityRoadGraph, start: { x: number; z: number }, checkpoints: ReadonlyArray<{ x: number; z: number }>, closed?: boolean): RoutePoint[] {
  if (checkpoints.length === 0) return [start];
  const waypoints: RoutePoint[] = [];
  let cur = start;
  for (let i = 0; i < checkpoints.length; i++) {
    const leg = planRoadRoute(graph, cur.x, cur.z, checkpoints[i].x, checkpoints[i].z);
    for (let k = 0; k < leg.length; k++) waypoints.push(leg[k]);
    cur = checkpoints[i];
  }
  if (closed) {
    const closeLeg = planRoadRoute(graph, cur.x, cur.z, start.x, start.z);
    for (let k = 0; k < closeLeg.length; k++) waypoints.push(closeLeg[k]);
  }
  return waypoints;
}

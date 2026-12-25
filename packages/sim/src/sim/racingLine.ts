import { clamp } from '../engine/math';
import { raycastWorld, SpatialHashGrid, StaticCollider } from '../engine/physics';
import type { CityRoadGraph } from '../game/cityBake';
import { distanceToEdge, edgesNear } from '../game/roadNetwork';
import { planRoadRoute, RoutePoint } from '../game/roadRoute';

/** Standard gravitational acceleration for lateral grip curve v = sqrt(mu * g * R). */
export const GRAVITY_MS2 = 9.81;
const MIN_RACING_SPEED_MS = 6.5;
const DEFAULT_STEP_M = 10;
const DEFAULT_HALF_WIDTH_M = 9.5;
const DEFAULT_MARGIN_M = 1.65;

export interface TrackRibbonSample {
  index: number;
  /** Arc distance from start of ribbon centerline (m). */
  s: number;
  /** Segment length from this sample to next sample (m). */
  segLenM: number;
  /** Centerline X/Z (m). */
  cx: number;
  cz: number;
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
  roadGraph?: CityRoadGraph;
  spatialGrid?: SpatialHashGrid;
  getSurfaceGrip?: (x: number, z: number) => number;
  /** Half the width there is at a point, where the line has less than the road. */
  halfWidthAt?: (x: number, z: number) => number;
  iterations?: number;
}

export interface RacingSpeedProfileParams {
  topSpeedMs: number;
  /** Effective tire lateral mu (e.g. vehicle.lateralGrip / 9.81, typically 0.85..1.45). */
  mu: number;
  /** Maximum braking deceleration capability, m/s². */
  brakeDecelMs2: number;
  /** Cornering confidence scalar (0.8..1.1), modulates mu utilization. */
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
      out.push({ x: p.x, z: p.z });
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
    smoothed.push({ x: curr.x - ux * cut, z: curr.z - uz * cut });
    smoothed.push({ x: curr.x + vx * cut, z: curr.z + vz * cut });
  }

  const out: RoutePoint[] = [];
  const segCount = closed ? smoothed.length : smoothed.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = smoothed[i];
    const b = smoothed[(i + 1) % smoothed.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 0.5) continue;
    const subdiv = Math.max(1, Math.round(len / stepM));
    for (let k = 0; k < subdiv; k++) {
      const t = k / subdiv;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  if (!closed) {
    out.push({ ...smoothed[smoothed.length - 1] });
  }
  return dedupePoints(out, 1.5);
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

/**
 * Builds a TrackRibbon with explicit left/right boundaries and runs an iterative
 * minimum-curvature solver to compute the optimal Outside -> Apex -> Outside racing line.
 */
export function buildTrackRibbon(
  centerPoints: ReadonlyArray<RoutePoint>,
  options: TrackRibbonOptions = {},
): TrackRibbon {
  const closed = Boolean(options.closed);
  const stepM = options.stepM ?? DEFAULT_STEP_M;
  const defaultHalfWidthM = options.defaultHalfWidthM ?? DEFAULT_HALF_WIDTH_M;
  const margin = options.vehicleMarginM ?? DEFAULT_MARGIN_M;
  const pts = resamplePolyline(centerPoints, closed, stepM);
  const n = pts.length;
  const samples: TrackRibbonSample[] = [];
  if (n === 0) return { closed, totalLengthM: 0, samples };

  let totalLengthM = 0;
  for (let i = 0; i < n; i++) {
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

    let roadHalfWidth = defaultHalfWidthM;
    if (options.roadGraph?.edges && options.roadGraph.nodes.length > 0) {
      const nearEdges = edgesNear(options.roadGraph.nodes, options.roadGraph.edges, curr.x, curr.z);
      if (nearEdges.length > 0) {
        // The road the line runs on, not a wider one beside it.
        let bestDist = Infinity;
        for (const e of nearEdges) {
          const d = distanceToEdge(options.roadGraph.nodes, e, curr.x, curr.z);
          if (d < bestDist - 0.1 || (d < bestDist + 0.1 && e.halfWidth < roadHalfWidth)) {
            bestDist = Math.min(d, bestDist);
            roadHalfWidth = e.halfWidth;
          }
        }
      }
    }

    if (options.halfWidthAt) roadHalfWidth = Math.min(roadHalfWidth, options.halfWidthAt(curr.x, curr.z));

    const leftBoundM = measureRibbonSideBound(curr.x, curr.z, -nx, -nz, roadHalfWidth, options.spatialGrid);
    const rightBoundM = measureRibbonSideBound(curr.x, curr.z, nx, nz, roadHalfWidth, options.spatialGrid);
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
      tx: dx,
      tz: dz,
      nx,
      nz,
      leftBoundM,
      rightBoundM,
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
    optimizeOutsideApexOutside(samples, closed, margin, options.iterations ?? 32);
  }

  return { closed, totalLengthM, samples };
}

/**
 * Projected biharmonic minimum-curvature Gauss-Seidel solver minimizing discrete
 * bending energy E = sum ||P_{i-1} - 2 P_i + P_{i+1}||^2 subject to [-leftBound + margin, +rightBound - margin].
 * Closed-form target P_i* = (4(P_{i-1} + P_{i+1}) - (P_{i-2} + P_{i+2})) / 6 naturally swings entry
 * and exit outward while clipping the inside apex to widen corner radius R.
 */
function optimizeOutsideApexOutside(
  samples: TrackRibbonSample[],
  closed: boolean,
  margin: number,
  iterations: number,
): void {
  const n = samples.length;
  const rx = new Float64Array(n);
  const rz = new Float64Array(n);
  const minW = new Float64Array(n);
  const maxW = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const s = samples[i];
    rx[i] = s.cx;
    rz[i] = s.cz;
    minW[i] = -Math.max(0.25, s.leftBoundM - margin);
    maxW[i] = Math.max(0.25, s.rightBoundM - margin);
  }

  const idx = (i: number): number => (closed ? ((i % n) + n) % n : clamp(i, 0, n - 1));
  const localKappaSq = (j: number): number => {
    if (!closed && (j <= 0 || j >= n - 1)) return 0;
    const p0 = idx(j - 1);
    const p1 = idx(j);
    const p2 = idx(j + 1);
    const k = signedMengerCurvature(rx[p0], rz[p0], rx[p1], rz[p1], rx[p2], rz[p2]);
    return k * k;
  };
  const costAt = (i: number, w: number): number => {
    const s = samples[i];
    rx[i] = s.cx + s.nx * w;
    rz[i] = s.cz + s.nz * w;
    return (
      localKappaSq(i - 2) * 0.65 +
      localKappaSq(i - 1) +
      localKappaSq(i) +
      localKappaSq(i + 1) +
      localKappaSq(i + 2) * 0.65 +
      4e-7 * w * w
    );
  };

  const passes = Math.max(120, iterations * 4);
  const startIdx = closed ? 0 : 1;
  const endIdx = closed ? n : n - 1;
  const getX = (j: number): number => (closed ? rx[idx(j)] : rx[clamp(j, 0, n - 1)]);
  const getZ = (j: number): number => (closed ? rz[idx(j)] : rz[clamp(j, 0, n - 1)]);

  // Warm-start apexes toward inside curbs so the curvature optimizer escapes flat-straightaways immediately.
  for (let iter = 0; iter < 24; iter++) {
    for (let i = startIdx; i < endIdx; i++) {
      const s = samples[i];
      const lx = (getX(i - 1) + getX(i + 1)) * 0.5;
      const lz = (getZ(i - 1) + getZ(i + 1)) * 0.5;
      const rawW = (lx - s.cx) * s.nx + (lz - s.cz) * s.nz;
      const nextW = clamp(s.racingOffsetM + (rawW - s.racingOffsetM) * 0.5, minW[i], maxW[i]);
      s.racingOffsetM = nextW;
      rx[i] = s.cx + s.nx * nextW;
      rz[i] = s.cz + s.nz * nextW;
    }
  }

  for (let iter = 0; iter < passes; iter++) {
    const t = iter / passes;
    const hBase = t < 0.4 ? 1.6 : t < 0.75 ? 0.8 : 0.35;
    for (let i = startIdx; i < endIdx; i++) {
      const s = samples[i];
      const w0 = s.racingOffsetM;
      const lo = minW[i];
      const hi = maxW[i];
      const h = Math.min(hBase, Math.max(0.15, (hi - lo) * 0.25));

      const wM = clamp(w0 - h, lo, hi);
      const wP = clamp(w0 + h, lo, hi);
      const c0 = costAt(i, w0);
      const cM = costAt(i, wM);
      const cP = costAt(i, wP);

      let bestW = w0;
      let bestC = c0;
      if (cM < bestC) {
        bestC = cM;
        bestW = wM;
      }
      if (cP < bestC) {
        bestC = cP;
        bestW = wP;
      }

      // Parabolic step when symmetric probes straddle smoothly.
      if (w0 - wM > 1e-4 && wP - w0 > 1e-4) {
        const denom = cM - 2 * c0 + cP;
        if (denom > 1e-12) {
          const wPara = clamp(w0 - (0.5 * (cP - cM) * h) / denom, lo, hi);
          const cPara = costAt(i, wPara);
          if (cPara < bestC) {
            bestW = wPara;
          }
        }
      }

      s.racingOffsetM = bestW;
      rx[i] = s.cx + s.nx * bestW;
      rz[i] = s.cz + s.nz * bestW;
    }
  }

  for (let i = 0; i < n; i++) {
    const s = samples[i];
    s.rx = rx[i];
    s.rz = rz[i];
    if (closed || (i > 0 && i < n - 1)) {
      const p0 = idx(i - 1);
      const p2 = idx(i + 1);
      const kClean = signedMengerCurvature(rx[p0], rz[p0], rx[i], rz[i], rx[p2], rz[p2]);
      s.curvatureSigned = kClean;
      s.curvatureRadiusM = 1 / Math.max(Math.abs(kClean), 1e-5);
    } else {
      s.curvatureSigned = 0;
      s.curvatureRadiusM = 1e5;
    }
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
  const confidence = clamp(params.corneringConfidence ?? 1.0, 0.72, 1.15);
  const margin = clamp(params.brakingMargin ?? 1.0, 0.78, 1.25);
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
  const waypoints: RoutePoint[] = [];
  if (checkpoints.length === 0) {
    return buildTrackRibbon([start], options);
  }
  let cur = start;
  for (let i = 0; i < checkpoints.length; i++) {
    const leg = planRoadRoute(graph, cur.x, cur.z, checkpoints[i].x, checkpoints[i].z);
    for (let k = 0; k < leg.length; k++) waypoints.push(leg[k]);
    cur = checkpoints[i];
  }
  if (options.closed) {
    const closeLeg = planRoadRoute(graph, cur.x, cur.z, start.x, start.z);
    for (let k = 0; k < closeLeg.length; k++) waypoints.push(closeLeg[k]);
  }
  return buildTrackRibbon(waypoints, options);
}

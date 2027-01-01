import { clamp } from '../engine/math';

/*
 * The line that bends least within the room there is: out wide before a bend,
 * past its inside, and wide again. Each point may move along its own normal
 * between two bounds. The curvature of the path at every point is, near a path
 * found before, linear in how far the points are moved, so the sum of its
 * squares is a small quadratic problem with a band of five numbers a row:
 * solved outright, a few times over, each time round the path found last.
 */

/** Points of a road's middle, and which way (nx, nz) is to the right there. */
export interface MiddleLine {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly nx: Float64Array;
  readonly nz: Float64Array;
}

/** Times it is worked out round a better path, and steps toward the best one in each. */
const ROUNDS = 6;
const STEPS = 12;
const DONE_M = 0.01;

/**
 * How far each point is to the right of the middle, from `lo` to `hi`. The line swings out for a bend, and comes back to the
 * middle after it, over about `swingM` metres.
 */
export function leastCurvatureOffsets(line: MiddleLine, lo: Float64Array, hi: Float64Array, swingM: number): Float64Array {
  const n = line.x.length;
  const w = new Float64Array(n).map((_, i) => clamp(0, lo[i], hi[i]));
  if (n < 4) return w;
  // Per row: the diagonal, the two numbers right of it, and the slope at w = 0.
  const a0 = new Float64Array(n);
  const a1 = new Float64Array(n);
  const a2 = new Float64Array(n);
  const b = new Float64Array(n);
  const step = new Float64Array(n);
  const px = new Float64Array(n);
  const pz = new Float64Array(n);
  const pull = swingM ** -4;
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 0; i < n; i++) {
      px[i] = line.x[i] + line.nx[i] * w[i];
      pz[i] = line.z[i] + line.nz[i] * w[i];
    }
    curvatureProblem(line, pull, px, pz, a0, a1, a2, b);
    let moved = 0;
    for (let k = 0; k < STEPS; k++) {
      const by = stepToBest(a0, a1, a2, b, lo, hi, w, step);
      moved = Math.max(moved, by);
      if (by < DONE_M) break;
    }
    if (moved < DONE_M) break;
  }
  return w;
}

/** Fills in the matrix and slope of the sum of squared curvatures, taken round the path (px, pz). */
function curvatureProblem({ x, z, nx, nz }: MiddleLine, pull: number, px: Float64Array, pz: Float64Array, a0: Float64Array, a1: Float64Array, a2: Float64Array, b: Float64Array): void {
  const n = x.length;
  a0.fill(pull);
  a1.fill(0);
  a2.fill(0);
  b.fill(0);
  for (let j = 1; j < n - 1; j++) {
    const [h1, h2] = [Math.max(0.5, Math.hypot(px[j] - px[j - 1], pz[j] - pz[j - 1])), Math.max(0.5, Math.hypot(px[j + 1] - px[j], pz[j + 1] - pz[j]))];
    const long = Math.hypot(px[j + 1] - px[j - 1], pz[j + 1] - pz[j - 1]) || 1;
    const [rx, rz] = [-(pz[j + 1] - pz[j - 1]) / long, (px[j + 1] - px[j - 1]) / long];
    const scale = 2 / (h1 + h2);
    const [ca, cb] = [scale / h1, scale / h2];
    const cm = -(ca + cb);
    // The curvature here: `bend` in the middle, and so much more for each metre the three points move.
    const bend = ca * (x[j - 1] * rx + z[j - 1] * rz) + cm * (x[j] * rx + z[j] * rz) + cb * (x[j + 1] * rx + z[j + 1] * rz);
    const ga = ca * (nx[j - 1] * rx + nz[j - 1] * rz);
    const gm = cm * (nx[j] * rx + nz[j] * rz);
    const gb = cb * (nx[j + 1] * rx + nz[j + 1] * rz);
    const share = (h1 + h2) / 2 / 5;
    a0[j - 1] += share * ga * ga;
    a0[j] += share * gm * gm;
    a0[j + 1] += share * gb * gb;
    a1[j - 1] += share * ga * gm;
    a1[j] += share * gm * gb;
    a2[j - 1] += share * ga * gb;
    b[j - 1] += share * ga * bend;
    b[j] += share * gm * bend;
    b[j + 1] += share * gb * bend;
  }
}

/** Moves `w` to the best place for all points that are not held at a bound; returns the furthest any went. */
function stepToBest(a0: Float64Array, a1: Float64Array, a2: Float64Array, b: Float64Array, lo: Float64Array, hi: Float64Array, w: Float64Array, step: Float64Array): number {
  const n = w.length;
  const slope = (i: number): number =>
    b[i] + a0[i] * w[i] + (i > 0 ? a1[i - 1] * w[i - 1] : 0) + (i > 1 ? a2[i - 2] * w[i - 2] : 0) + (i < n - 1 ? a1[i] * w[i + 1] : 0) + (i < n - 2 ? a2[i] * w[i + 2] : 0);
  const d = new Float64Array(n);
  const l1 = new Float64Array(n);
  const l2 = new Float64Array(n);
  const held = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const g = slope(i);
    held[i] = (w[i] <= lo[i] && g > 0) || (w[i] >= hi[i] && g < 0) ? 1 : 0;
    step[i] = held[i] ? 0 : -g;
  }
  // A = L D L^T, row by row; held points stand on their own.
  for (let i = 0; i < n; i++) {
    const far = i > 1 && !held[i] && !held[i - 2] ? a2[i - 2] : 0;
    const near = i > 0 && !held[i] && !held[i - 1] ? a1[i - 1] : 0;
    l2[i] = i > 1 ? far / d[i - 2] : 0;
    l1[i] = i > 0 ? (near - (i > 1 ? l2[i] * d[i - 2] * l1[i - 1] : 0)) / d[i - 1] : 0;
    d[i] = held[i] ? 1 : a0[i] - (i > 0 ? l1[i] * l1[i] * d[i - 1] : 0) - (i > 1 ? l2[i] * l2[i] * d[i - 2] : 0);
    if (i > 0) step[i] -= l1[i] * step[i - 1];
    if (i > 1) step[i] -= l2[i] * step[i - 2];
  }
  let most = 0;
  for (let i = n - 1; i >= 0; i--) {
    step[i] /= d[i];
    if (i < n - 1) step[i] -= l1[i + 1] * step[i + 1];
    if (i < n - 2) step[i] -= l2[i + 2] * step[i + 2];
  }
  for (let i = 0; i < n; i++) {
    const to = clamp(w[i] + step[i], lo[i], hi[i]);
    most = Math.max(most, Math.abs(to - w[i]));
    w[i] = to;
  }
  return most;
}

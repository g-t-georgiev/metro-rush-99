import { ROAD_HALF_WIDTH_M } from '@metro/sim/game/cityBake';

/** A road as the level file has it: without a width it is a full street. */
export interface RoadLine {
  points: ReadonlyArray<readonly number[]>;
  widthM?: number;
  oneWay?: boolean;
}

const widthOf = (p: RoadLine) => p.widthM ?? ROAD_HALF_WIDTH_M * 2;

/**
 * Roads that run side by side closer than their widths allow, so one road's
 * tarmac, lane lines and traffic lie on the other's. OpenStreetMap draws each
 * carriageway of a divided road as its own line, and a width guessed from the
 * lane count is often more than the gap between them.
 */
export interface RoadOverlap {
  /** Indexes into `roads.paths`, `a` < `b`. */
  a: number;
  b: number;
  /** How far they run together, metres. */
  lengthM: number;
  /** How far one reaches over the other at worst, metres. */
  depthM: number;
  /** Middle of the stretch. */
  x: number;
  z: number;
}

const SAMPLE_M = 4;
/** Roads this far apart in height pass over each other instead. */
const SAME_LEVEL_M = 2.5;
/** Directions closer than this (cosine) count as side by side. */
const PARALLEL_COS = 0.9;
/** Roads that meet run into each other near the place they meet: not an overlap. */
const JOIN_CLEAR_M = 40;
/**
 * A slip road leaves (or joins) at a shallow angle, so the two lie on each
 * other for longer than that. It is a fork while the gap grows at least this
 * much per metre from where they meet, up to `FORK_MAX_M` away; two roads that
 * meet and then run on side by side are not.
 */
const FORK_SPREAD = 0.04;
const FORK_MAX_M = 120;
/** Closer than this, an end of one road is on the other (the bake snaps it there). */
const JOIN_M = 4;
/** Shorter stretches and shallower overlaps are kerbs touching. */
const MIN_LENGTH_M = 20;
const MIN_DEPTH_M = 1;
/** Narrowest road the traffic can use. */
const MIN_ONE_WAY_M = 6;
const MIN_TWO_WAY_M = 8;

interface Sample {
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
}

function samples(path: RoadLine): Sample[] {
  const out: Sample[] = [];
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1];
    const b = path.points[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-3) continue;
    const steps = Math.max(1, Math.round(len / SAMPLE_M));
    for (let k = 0; k < steps; k++) {
      const t = (k + 0.5) / steps;
      out.push({
        x: a[0] + (b[0] - a[0]) * t,
        z: a[1] + (b[1] - a[1]) * t,
        y: (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t,
        dx: (b[0] - a[0]) / len,
        dz: (b[1] - a[1]) / len,
      });
    }
  }
  return out;
}

interface Near {
  distance: number;
  y: number;
  /** Cosine of the angle between the two roads, either way round. */
  cos: number;
}

/** The nearest point of a road to (x, z) that lies beside it, not past its end. */
function nearestOn(path: RoadLine, s: Sample): Near | null {
  let best: Near | null = null;
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1];
    const b = path.points[i];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-3) continue;
    const raw = ((s.x - a[0]) * dx + (s.z - a[1]) * dz) / (len * len);
    if ((i === 1 && raw < 0) || (i === path.points.length - 1 && raw > 1)) continue;
    const t = Math.max(0, Math.min(1, raw));
    const distance = Math.hypot(a[0] + dx * t - s.x, a[1] + dz * t - s.z);
    if (best && distance >= best.distance) continue;
    best = { distance, y: (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t, cos: Math.abs((dx * s.dx + dz * s.dz) / len) };
  }
  return best;
}

/** Where two roads meet: the ends of either that lie on the other, and where they cross at one height. */
function joins(a: RoadLine, b: RoadLine): Array<{ x: number; z: number }> {
  const out: Array<{ x: number; z: number }> = [];
  for (const [p, q] of [
    [a, b],
    [b, a],
  ]) {
    for (const end of [p.points[0], p.points[p.points.length - 1]]) {
      for (let i = 1; i < q.points.length; i++) {
        const u = q.points[i - 1];
        const v = q.points[i];
        const dx = v[0] - u[0];
        const dz = v[1] - u[1];
        const t = Math.max(0, Math.min(1, ((end[0] - u[0]) * dx + (end[1] - u[1]) * dz) / (dx * dx + dz * dz || 1)));
        const y = (u[2] ?? 0) + ((v[2] ?? 0) - (u[2] ?? 0)) * t;
        if (Math.hypot(u[0] + dx * t - end[0], u[1] + dz * t - end[1]) < JOIN_M && Math.abs(y - (end[2] ?? 0)) < SAME_LEVEL_M) {
          out.push({ x: end[0], z: end[1] });
          break;
        }
      }
    }
  }
  for (let i = 1; i < a.points.length; i++) {
    for (let k = 1; k < b.points.length; k++) {
      const [p, q, u, v] = [a.points[i - 1], a.points[i], b.points[k - 1], b.points[k]];
      const rx = q[0] - p[0];
      const rz = q[1] - p[1];
      const sx = v[0] - u[0];
      const sz = v[1] - u[1];
      const den = rx * sz - rz * sx;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((u[0] - p[0]) * sz - (u[1] - p[1]) * sx) / den;
      const w = ((u[0] - p[0]) * rz - (u[1] - p[1]) * rx) / den;
      if (t < 0 || t > 1 || w < 0 || w > 1) continue;
      const ya = (p[2] ?? 0) + ((q[2] ?? 0) - (p[2] ?? 0)) * t;
      const yb = (u[2] ?? 0) + ((v[2] ?? 0) - (u[2] ?? 0)) * w;
      if (Math.abs(ya - yb) < SAME_LEVEL_M) out.push({ x: p[0] + rx * t, z: p[1] + rz * t });
    }
  }
  return out;
}

function boundsOf(path: RoadLine): [number, number, number, number] {
  const half = widthOf(path) / 2;
  const xs = path.points.map((p) => p[0]);
  const zs = path.points.map((p) => p[1]);
  return [Math.min(...xs) - half, Math.min(...zs) - half, Math.max(...xs) + half, Math.max(...zs) + half];
}

export function findRoadOverlaps(paths: readonly RoadLine[]): RoadOverlap[] {
  const out: RoadOverlap[] = [];
  const boxes = paths.map(boundsOf);
  const sampled = paths.map(samples);
  for (let a = 0; a < paths.length; a++) {
    for (let b = a + 1; b < paths.length; b++) {
      const A = boxes[a];
      const B = boxes[b];
      if (A[2] < B[0] || B[2] < A[0] || A[3] < B[1] || B[3] < A[1]) continue;
      const reach = (widthOf(paths[a]) + widthOf(paths[b])) / 2;
      const meet = joins(paths[a], paths[b]);
      const hits: Sample[] = [];
      let depthM = 0;
      for (const s of sampled[a]) {
        const near = nearestOn(paths[b], s);
        if (!near || near.cos < PARALLEL_COS || near.distance > reach - MIN_DEPTH_M || Math.abs(near.y - s.y) > SAME_LEVEL_M) continue;
        const forks = meet.some((j) => {
          const d = Math.hypot(j.x - s.x, j.z - s.z);
          return d < JOIN_CLEAR_M || (d < FORK_MAX_M && near.distance >= d * FORK_SPREAD);
        });
        if (forks) continue;
        hits.push(s);
        depthM = Math.max(depthM, reach - near.distance);
      }
      if (hits.length * SAMPLE_M < MIN_LENGTH_M) continue;
      const mid = hits[Math.floor(hits.length / 2)];
      out.push({ a, b, lengthM: hits.length * SAMPLE_M, depthM, x: mid.x, z: mid.z });
    }
  }
  return out;
}

/**
 * Narrows roads that overlap until their edges meet, each giving way by its
 * share of the width it can spare. Returns the same list when nothing changed.
 */
export function separateRoads<T extends RoadLine>(paths: readonly T[]): T[] {
  const widths = paths.map(widthOf);
  for (const o of findRoadOverlaps(paths)) {
    const floor = (i: number) => Math.min(widthOf(paths[i]), paths[i].oneWay ? MIN_ONE_WAY_M : MIN_TWO_WAY_M);
    const spareA = widthOf(paths[o.a]) - floor(o.a);
    const spareB = widthOf(paths[o.b]) - floor(o.b);
    const spare = spareA + spareB;
    if (spare <= 0) continue;
    // Widths are halved about the centre line, so a gap of `depth` takes twice that in width.
    const share = Math.min(1, (o.depthM * 2) / spare);
    const narrowed = (i: number, own: number) => Math.floor((widthOf(paths[i]) - own * share) * 2) / 2;
    widths[o.a] = Math.min(widths[o.a], Math.max(floor(o.a), narrowed(o.a, spareA)));
    widths[o.b] = Math.min(widths[o.b], Math.max(floor(o.b), narrowed(o.b, spareB)));
  }
  return paths.map((p, i) => (widths[i] === widthOf(p) ? p : { ...p, widthM: widths[i] }));
}

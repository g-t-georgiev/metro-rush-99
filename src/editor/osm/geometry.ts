/* Plane geometry the OSM importer needs: clipping to the map, simplifying, fitting boxes. */

export type P2 = [number, number];
/** A road point with its height. */
export type P3 = [number, number, number];

/** The parts of a polyline inside the square |x|, |z| ≤ h, each cut where it crosses the edge. */
export function clipPolyline<T extends number[]>(pts: readonly T[], h: number): T[][] {
  const inside = (p: readonly number[]) => Math.abs(p[0]) <= h && Math.abs(p[1]) <= h;
  const out: T[][] = [];
  let cur: T[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i > 0) {
      const q = pts[i - 1];
      const [t0, t1] = clipSegment(q[0], q[1], p[0], p[1], h);
      if (t0 <= t1) {
        const a = lerpPoint(q, p, t0);
        const b = lerpPoint(q, p, t1);
        if (cur.length === 0 || t0 > 0) {
          if (cur.length >= 2) out.push(cur);
          cur = [a as T];
        }
        cur.push(b as T);
        if (t1 < 1) {
          if (cur.length >= 2) out.push(cur);
          cur = [];
        }
      } else if (cur.length) {
        if (cur.length >= 2) out.push(cur);
        cur = [];
      }
    } else if (inside(p)) cur = [p];
  }
  if (cur.length >= 2) out.push(cur);
  return out;
}

/** The parts of a polyline outside that square, each starting or ending where it crosses the edge. */
export function clipPolylineOutside<T extends number[]>(pts: readonly T[], h: number): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  const end = () => {
    if (cur.length >= 2) out.push(cur);
    cur = [];
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const [t0, t1] = clipSegment(a[0], a[1], b[0], b[1], h);
    if (t0 >= t1) {
      if (cur.length === 0) cur.push(a);
      cur.push(b);
      continue;
    }
    if (t0 > 0) {
      if (cur.length === 0) cur.push(a);
      cur.push(lerpPoint(a, b, t0) as T);
    }
    end();
    if (t1 < 1) cur = [lerpPoint(a, b, t1) as T, b];
  }
  end();
  return out;
}

function lerpPoint(a: readonly number[], b: readonly number[], t: number): number[] {
  return a.map((v, i) => v + (b[i] - v) * t);
}

/** Liang–Barsky: the part [t0, t1] of segment a-b inside the square (t0 > t1 when none is). */
function clipSegment(ax: number, az: number, bx: number, bz: number, h: number): [number, number] {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  for (const [p, q] of [
    [-dx, ax + h],
    [dx, h - ax],
    [-dz, az + h],
    [dz, h - az],
  ]) {
    if (p === 0) {
      if (q < 0) return [1, 0];
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
  }
  return [t0, t1];
}

/** Sutherland–Hodgman: a polygon cut to the square |x|, |z| ≤ h (empty when it lies outside). */
export function clipPolygon(poly: readonly P2[], h: number): P2[] {
  return clipPolygonToBox(poly, -h, h, -h, h);
}

/** The parts of a polygon outside that square: up to four, one per side. */
export function clipPolygonOutside(poly: readonly P2[], h: number): P2[][] {
  const far = 1e6;
  return [
    clipPolygonToBox(poly, -far, -h, -far, far),
    clipPolygonToBox(poly, h, far, -far, far),
    clipPolygonToBox(poly, -h, h, -far, -h),
    clipPolygonToBox(poly, -h, h, h, far),
  ].filter((p) => p.length >= 3 && Math.abs(polygonArea(p)) > 4);
}

function clipPolygonToBox(poly: readonly P2[], minX: number, maxX: number, minZ: number, maxZ: number): P2[] {
  let out: P2[] = [...poly];
  const edges: Array<[(p: P2) => boolean, (a: P2, b: P2) => P2]> = [
    [(p) => p[0] >= minX, (a, b) => at(a, b, (minX - a[0]) / (b[0] - a[0]))],
    [(p) => p[0] <= maxX, (a, b) => at(a, b, (maxX - a[0]) / (b[0] - a[0]))],
    [(p) => p[1] >= minZ, (a, b) => at(a, b, (minZ - a[1]) / (b[1] - a[1]))],
    [(p) => p[1] <= maxZ, (a, b) => at(a, b, (maxZ - a[1]) / (b[1] - a[1]))],
  ];
  for (const [inside, cross] of edges) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const cur = src[i];
      const prev = src[(i + src.length - 1) % src.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(cross(prev, cur));
        out.push(cur);
      } else if (inside(prev)) out.push(cross(prev, cur));
    }
    if (out.length === 0) return [];
  }
  return out;
}

const at = (a: P2, b: P2, t: number): P2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Douglas–Peucker on x, z: drops points within `tol` metres of the line their neighbours make (and, for roads, of the height between). */
export function simplify<T extends number[]>(pts: readonly T[], tol: number): T[] {
  if (pts.length <= 2) return [...pts];
  const keep = new Array(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let worst = -1;
    let worstD = tol;
    for (let k = i + 1; k < j; k++) {
      const d = offLine(pts[k], pts[i], pts[j]);
      if (d > worstD) {
        worst = k;
        worstD = d;
      }
    }
    if (worst >= 0) {
      keep[worst] = true;
      stack.push([i, worst], [worst, j]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** How far p is off the segment a-b, counting height (index 2) when the points have it. */
function offLine(p: readonly number[], a: readonly number[], b: readonly number[]): number {
  const lx = b[0] - a[0];
  const lz = b[1] - a[1];
  const len2 = lx * lx + lz * lz || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * lx + (p[1] - a[1]) * lz) / len2));
  let d = Math.hypot(a[0] + lx * t - p[0], a[1] + lz * t - p[1]);
  if (p.length > 2) d = Math.max(d, Math.abs(a[2] + (b[2] - a[2]) * t - p[2]) * 4);
  return d;
}

export function polygonArea(poly: readonly P2[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

function convexHull(pts: readonly P2[]): P2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: P2[] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The smallest box round a footprint: centre, size along its own axes, and the angle of its `w` axis from +x. */
export interface FittedBox {
  x: number;
  z: number;
  w: number;
  d: number;
  /** Angle of the box's width axis, radians, measured from +x toward +z. */
  angle: number;
}

/** Minimum-area rectangle round the points (one of its sides lies along a side of their hull). */
export function fitBox(pts: readonly P2[]): FittedBox | null {
  const hull = convexHull(pts);
  if (hull.length < 3) return null;
  let best: FittedBox | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const ux = (b[0] - a[0]) / len;
    const uz = (b[1] - a[1]) / len;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of hull) {
      const u = p[0] * ux + p[1] * uz;
      const v = -p[0] * uz + p[1] * ux;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      best = { x: cu * ux - cv * uz, z: cu * uz + cv * ux, w: maxU - minU, d: maxV - minV, angle: Math.atan2(uz, ux) };
    }
  }
  return best;
}

export function distanceToSegment(px: number, pz: number, a: readonly number[], b: readonly number[]): number {
  const lx = b[0] - a[0];
  const lz = b[1] - a[1];
  const len2 = lx * lx + lz * lz || 1;
  const t = Math.max(0, Math.min(1, ((px - a[0]) * lx + (pz - a[1]) * lz) / len2));
  return Math.hypot(a[0] + lx * t - px, a[1] + lz * t - pz);
}

/** Joins lines that share end points into longer lines (and closed rings where they come round). */
export function chainLines(lines: ReadonlyArray<readonly P2[]>, eps = 0.05, directed = false): P2[][] {
  const pool = lines.map((l) => [...l]);
  const same = (a: P2, b: P2) => Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;
  const out: P2[][] = [];
  while (pool.length) {
    let cur = pool.pop()!;
    let grew = true;
    while (grew) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const l = pool[i];
        if (same(cur[cur.length - 1], l[0])) cur = [...cur, ...l.slice(1)];
        else if (same(cur[0], l[l.length - 1])) cur = [...l, ...cur.slice(1)];
        else if (!directed && same(cur[cur.length - 1], l[l.length - 1])) cur = [...cur, ...[...l].reverse().slice(1)];
        else if (!directed && same(cur[0], l[0])) cur = [...[...l].reverse(), ...cur.slice(1)];
        else continue;
        pool.splice(i, 1);
        grew = true;
        break;
      }
    }
    out.push(cur);
  }
  return out;
}

/** Distance from segment a-b to the rectangle |x| ≤ hw, |z| ≤ hd (0 when they touch). */
export function segmentToRect(a: P2, b: P2, hw: number, hd: number): number {
  // Clip the segment to the rectangle (Liang–Barsky): any part inside means they overlap.
  let lo = 0;
  let hi = 1;
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  for (const [p, q] of [
    [-dx, a[0] + hw],
    [dx, hw - a[0]],
    [-dz, a[1] + hd],
    [dz, hd - a[1]],
  ]) {
    if (p === 0) {
      if (q < 0) {
        hi = -1;
        break;
      }
      continue;
    }
    const r = q / p;
    if (p < 0) lo = Math.max(lo, r);
    else hi = Math.min(hi, r);
  }
  if (lo <= hi) return 0;
  const toRect = ([x, z]: P2) => Math.hypot(Math.max(Math.abs(x) - hw, 0), Math.max(Math.abs(z) - hd, 0));
  const corners: P2[] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return Math.min(toRect(a), toRect(b), ...corners.map(([x, z]) => distanceToSegment(x, z, a, b)));
}

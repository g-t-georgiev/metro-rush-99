/*
 * Areas of any shape: water (seas, lakes, rivers that wind) and ground
 * (parks, plazas, paved lots) as polygons, the way a real map draws them.
 * A channel (a river given as a centre line and a width) becomes a run of
 * quads with round joins, so everything downstream handles one kind of shape.
 */

export type Point2 = readonly [number, number];
export type Polygon = ReadonlyArray<Point2>;

export interface AreaPolygon {
  points: Polygon;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function areaPolygon(points: Polygon): AreaPolygon {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { points, minX, maxX, minZ, maxZ };
}

/** Even-odd test: is (x, z) inside the polygon? */
export function insidePolygon(poly: Polygon, x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Joins of a channel are this many-sided discs. */
const JOIN_SIDES = 12;

/** A channel `widthM` wide along `line`: one quad per stretch, a disc at each inner bend. */
export function channelPolygons(line: Polygon, widthM: number): Polygon[] {
  const h = widthM * 0.5;
  const out: Polygon[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, az] = line[i];
    const [bx, bz] = line[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    // Across the stretch.
    const nx = (-(bz - az) / len) * h;
    const nz = ((bx - ax) / len) * h;
    out.push([
      [ax + nx, az + nz],
      [bx + nx, bz + nz],
      [bx - nx, bz - nz],
      [ax - nx, az - nz],
    ]);
  }
  for (let i = 1; i + 1 < line.length; i++) {
    const [cx, cz] = line[i];
    const disc: Array<[number, number]> = [];
    for (let k = 0; k < JOIN_SIDES; k++) {
      const a = (k / JOIN_SIDES) * Math.PI * 2;
      disc.push([cx + Math.cos(a) * h, cz + Math.sin(a) * h]);
    }
    out.push(disc);
  }
  return out;
}

/** Cell size of an `AreaIndex`, metres. */
const CELL_M = 48;

/**
 * The polygons that could cover a point, found through a grid of buckets
 * (a real map has hundreds of parks and ponds, and every wheel asks).
 */
export class AreaIndex {
  private readonly cells = new Map<number, AreaPolygon[]>();
  public readonly areas: readonly AreaPolygon[];

  constructor(areas: readonly AreaPolygon[]) {
    this.areas = areas;
    for (const a of areas) {
      for (let ix = Math.floor(a.minX / CELL_M); ix <= Math.floor(a.maxX / CELL_M); ix++) {
        for (let iz = Math.floor(a.minZ / CELL_M); iz <= Math.floor(a.maxZ / CELL_M); iz++) {
          const key = cellKey(ix, iz);
          let bucket = this.cells.get(key);
          if (!bucket) this.cells.set(key, (bucket = []));
          bucket.push(a);
        }
      }
    }
  }

  /** Whether any polygon covers (x, z). */
  public covers(x: number, z: number): boolean {
    const bucket = this.cells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)));
    if (!bucket) return false;
    for (const a of bucket) {
      if (x < a.minX || x > a.maxX || z < a.minZ || z > a.maxZ) continue;
      if (insidePolygon(a.points, x, z)) return true;
    }
    return false;
  }

  /**
   * The stretches of the line from (ax, az) to (bx, bz) that run over any
   * polygon, as [t0, t1] fractions along it, merged where they touch.
   */
  public spansAlong(ax: number, az: number, bx: number, bz: number): Array<[number, number]> {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) return [];
    const ts: number[] = [0, 1];
    for (const a of this.areas) {
      if (Math.max(ax, bx) < a.minX || Math.min(ax, bx) > a.maxX || Math.max(az, bz) < a.minZ || Math.min(az, bz) > a.maxZ) continue;
      const p = a.points;
      for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
        const t = segmentHit(ax, az, bx, bz, p[j][0], p[j][1], p[i][0], p[i][1]);
        if (t !== null) ts.push(t);
      }
    }
    ts.sort((x, y) => x - y);
    const spans: Array<[number, number]> = [];
    for (let i = 0; i + 1 < ts.length; i++) {
      const t0 = ts[i];
      const t1 = ts[i + 1];
      if (t1 - t0 < 1e-9) continue;
      const tm = (t0 + t1) * 0.5;
      if (!this.covers(ax + (bx - ax) * tm, az + (bz - az) * tm)) continue;
      const last = spans[spans.length - 1];
      if (last && Math.abs(last[1] - t0) < 1e-9) last[1] = t1;
      else spans.push([t0, t1]);
    }
    return spans;
  }
}

function cellKey(ix: number, iz: number): number {
  return (ix + 4096) * 8192 + (iz + 4096);
}

/** Where segment a-b crosses segment c-d, as a fraction along a-b; null when it doesn't. */
function segmentHit(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): number | null {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((cx - ax) * sz - (cz - az) * sx) / den;
  const u = ((cx - ax) * rz - (cz - az) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/**
 * Triangles covering a simple polygon (ear clipping), as index triples into
 * its points. Either winding works; a polygon that crosses itself is covered
 * as far as the clipping gets.
 */
export function triangulate(poly: Polygon): number[] {
  const n = poly.length;
  if (n < 3) return [];
  let area = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) area += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  // Work counter-clockwise in (x, z).
  const idx = [...Array(n).keys()];
  if (area < 0) idx.reverse();
  const out: number[] = [];
  let guard = n * n;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length];
      const i1 = idx[k];
      const i2 = idx[(k + 1) % idx.length];
      const [ax, az] = poly[i0];
      const [bx, bz] = poly[i1];
      const [cx, cz] = poly[i2];
      const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (cross <= 1e-12) continue; // reflex or flat: not an ear
      let blocked = false;
      for (const m of idx) {
        if (m === i0 || m === i1 || m === i2) continue;
        if (inTriangle(poly[m][0], poly[m][1], ax, az, bx, bz, cx, cz)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      out.push(i0, i1, i2);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
  return out;
}

function inTriangle(px: number, pz: number, ax: number, az: number, bx: number, bz: number, cx: number, cz: number): boolean {
  const d1 = (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
  const d2 = (px - cx) * (bz - cz) - (bx - cx) * (pz - cz);
  const d3 = (px - ax) * (cz - az) - (cx - ax) * (pz - az);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

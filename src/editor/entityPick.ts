import { ContentCatalog, ContentFormat } from '@metro/content';
import { channelPolygons, insidePolygon, Polygon } from '@metro/sim/game/areas';
import type { LevelDoc } from './levelEdits';

/** An entity's outline on the ground plan, in world metres. */
export type EntityShape =
  | { type: 'box'; x: number; z: number; w: number; d: number; yawRad: number }
  | { type: 'circle'; x: number; z: number; r: number }
  /** An outline of any shape (water, a park); x, z is the middle of its bounds. */
  | { type: 'polygon'; x: number; z: number; points: Polygon };

export interface EntityOutline {
  index: number;
  kind: string;
  shapes: EntityShape[];
  /** Lower draws (and picks) first; markers sit on top of everything. */
  layer: number;
  /** Metres above the ground the 3D preview picks it up to; 0 for things on the ground. */
  height: number;
}

/** How tall a marker's pick column is in the 3D preview. */
const MARKER_HEIGHT_M = 2.5;

/** Markers are this many pixels wide on screen however far the view is zoomed out. */
const MARKER_PICK_PX = 9;

const LAYER: Record<string, number> = {
  river: 0,
  ground: 1,
  // Over the ground it lies in: a lake in a park picks as the lake.
  water: 1.5,
  zone: 2,
  transit: 3,
  bridge: 4,
  drawbridge: 4,
  building: 5,
  landmark: 5,
  ramp: 6,
  prop: 7,
  marker: 8,
};

/** Every entity's outline. Structures use their `size` or the prefab's; a `repeat` row outlines each copy. */
export function entityOutlines(doc: LevelDoc, catalog: ContentCatalog): EntityOutline[] {
  return (doc.entities ?? []).map((_, index) => entityOutline(doc, catalog, index));
}

/** One entity's outline, for the few that move during a drag. */
export function entityOutline(doc: LevelDoc, catalog: ContentCatalog, index: number): EntityOutline {
  const h = doc.bounds.halfExtent;
  const e = doc.entities![index];
  const layer = LAYER[e.kind] ?? 5;
  const shapes: EntityShape[] = [];
  let height = 0;
  switch (e.kind) {
    case 'marker':
      height = MARKER_HEIGHT_M;
      shapes.push({ type: 'circle', x: e.at[0], z: e.at[2], r: e.radius ?? 0 });
      break;
    case 'water':
      for (const p of 'points' in e ? [e.points] : channelPolygons(e.line, e.widthM)) shapes.push(polygonShape(p));
      break;
    case 'ground':
    case 'zone': {
      if ('points' in e) {
        shapes.push(polygonShape(e.points));
        break;
      }
      const [x0, z0, x1, z1] = e.rect;
      shapes.push({ type: 'box', x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0, yawRad: 0 });
      break;
    }
    case 'transit': {
      const [x0, z0, x1, z1] = e.rect;
      // The loop is a ring of track: pick it near its edges, not across its middle.
      const t = 6;
      shapes.push(
        { type: 'box', x: (x0 + x1) / 2, z: z0, w: x1 - x0 + t, d: t, yawRad: 0 },
        { type: 'box', x: (x0 + x1) / 2, z: z1, w: x1 - x0 + t, d: t, yawRad: 0 },
        { type: 'box', x: x0, z: (z0 + z1) / 2, w: t, d: z1 - z0 + t, yawRad: 0 },
        { type: 'box', x: x1, z: (z0 + z1) / 2, w: t, d: z1 - z0 + t, yawRad: 0 },
      );
      break;
    }
    case 'river':
      shapes.push({ type: 'box', x: e.x, z: 0, w: e.widthM, d: h * 2, yawRad: 0 });
      break;
    case 'bridge':
      shapes.push({ type: 'box', x: e.at[0], z: e.at[1], w: e.lengthM, d: e.widthM, yawRad: 0 });
      break;
    case 'drawbridge':
      shapes.push({ type: 'box', x: e.at[0], z: e.at[1], w: e.leafLengthM * 2, d: e.widthM, yawRad: 0 });
      break;
    default: {
      const prefab = catalog.get(ContentFormat.Structure, e.prefab);
      const [w, hy, d] = e.size ?? prefab?.size ?? [4, 4, 4];
      height = hy;
      const count = e.repeat?.count ?? 1;
      const step = e.repeat?.step ?? [0, 0, 0];
      for (let i = 0; i < count; i++) {
        shapes.push({ type: 'box', x: e.at[0] + step[0] * i, z: e.at[2] + step[2] * i, w, d, yawRad: e.yawRad ?? 0 });
      }
    }
  }
  return { index, kind: e.kind, shapes, layer, height };
}

function polygonShape(points: Polygon): EntityShape {
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  return { type: 'polygon', x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2, points };
}

function polygonArea(points: Polygon): number {
  let a = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) a += points[j][0] * points[i][1] - points[i][0] * points[j][1];
  return Math.abs(a) / 2;
}

function inside(s: EntityShape, x: number, z: number, pxPerM: number): boolean {
  if (s.type === 'polygon') return insidePolygon(s.points, x, z);
  if (s.type === 'circle') return Math.hypot(x - s.x, z - s.z) <= Math.max(s.r, MARKER_PICK_PX / pxPerM);
  // Into the box's own frame (the inverse of the bake's yaw).
  const dx = x - s.x;
  const dz = z - s.z;
  const c = Math.cos(s.yawRad);
  const sn = Math.sin(s.yawRad);
  const lx = dx * c - dz * sn;
  const lz = dx * sn + dz * c;
  const pad = 3 / pxPerM; // a few pixels of slack for thin things
  return Math.abs(lx) <= s.w / 2 + pad && Math.abs(lz) <= s.d / 2 + pad;
}

function area(o: EntityOutline): number {
  return o.shapes.reduce((a, s) => a + (s.type === 'circle' ? Math.PI * s.r * s.r : s.type === 'polygon' ? polygonArea(s.points) : s.w * s.d), 0);
}

/**
 * The entity under the point: the highest layer wins (a marker over the
 * building it stands in), then the smallest outline (a crate over the plaza
 * under it). `kinds` limits which kinds can be picked.
 */
export function pickEntity(
  outlines: readonly EntityOutline[],
  x: number,
  z: number,
  pxPerM: number,
  kinds?: ReadonlySet<string>,
): number | null {
  let best: EntityOutline | null = null;
  for (const o of outlines) {
    if (kinds && !kinds.has(o.kind)) continue;
    if (!o.shapes.some((s) => inside(s, x, z, pxPerM))) continue;
    if (!best || o.layer > best.layer || (o.layer === best.layer && area(o) < area(best))) best = o;
  }
  return best ? best.index : null;
}

/** A ray in world metres (the 3D preview's pointer). */
export interface PickRay {
  origin: { x: number; y: number; z: number };
  dir: { x: number; y: number; z: number };
}

/**
 * The entity the ray hits first in the 3D preview: a structure by its box
 * (outline × height), anything flat where the ray meets the ground. Things
 * hit at the same spot are ordered like the plan's pick. `pxPerMAt` gives
 * the screen scale at a distance, so markers stay a few pixels wide.
 */
export function pickEntity3D(
  outlines: readonly EntityOutline[],
  ray: PickRay,
  pxPerMAt: (distance: number) => number,
): number | null {
  const ground = ray.dir.y < -1e-6 ? -ray.origin.y / ray.dir.y : Infinity;
  const hits: Array<{ o: EntityOutline; t: number }> = [];
  for (const o of outlines) {
    let t = Infinity;
    for (const s of o.shapes) {
      t = Math.min(t, o.height > 0 ? hitColumn(s, o.height, ray, pxPerMAt) : hitFlat(s, ray, ground, pxPerMAt));
    }
    if (t < Infinity) hits.push({ o, t });
  }
  if (hits.length === 0) return null;
  // Hits within half a metre of the nearest count as the same spot (a crate on a plaza).
  const nearest = Math.min(...hits.map((h) => h.t));
  let best: EntityOutline | null = null;
  for (const { o, t } of hits) {
    if (t > nearest + 0.5) continue;
    if (!best || o.layer > best.layer || (o.layer === best.layer && area(o) < area(best))) best = o;
  }
  return best ? best.index : null;
}

function hitFlat(s: EntityShape, ray: PickRay, t: number, pxPerMAt: (d: number) => number): number {
  if (t === Infinity) return Infinity;
  const x = ray.origin.x + ray.dir.x * t;
  const z = ray.origin.z + ray.dir.z * t;
  return inside(s, x, z, pxPerMAt(t)) ? t : Infinity;
}

/** Slab test against the shape raised to `height`, in the shape's own frame. */
function hitColumn(s: EntityShape, height: number, ray: PickRay, pxPerMAt: (d: number) => number): number {
  const ox = ray.origin.x - s.x;
  const oz = ray.origin.z - s.z;
  let hw: number;
  let hd: number;
  let lox = ox;
  let loz = oz;
  let ldx = ray.dir.x;
  let ldz = ray.dir.z;
  if (s.type === 'polygon') return Infinity; // flat things are picked on the ground
  if (s.type === 'box') {
    const c = Math.cos(s.yawRad);
    const sn = Math.sin(s.yawRad);
    lox = ox * c - oz * sn;
    loz = ox * sn + oz * c;
    ldx = ray.dir.x * c - ray.dir.z * sn;
    ldz = ray.dir.x * sn + ray.dir.z * c;
    hw = s.w / 2;
    hd = s.d / 2;
  } else {
    // A marker: a square column a few pixels wide where it stands.
    const dist = Math.hypot(ox, ray.origin.y, oz);
    hw = hd = Math.max(s.r, MARKER_PICK_PX / pxPerMAt(dist));
  }
  let t0 = 0;
  let t1 = Infinity;
  const slabs: Array<[number, number, number, number]> = [
    [lox, ldx, -hw, hw],
    [ray.origin.y, ray.dir.y, 0, height],
    [loz, ldz, -hd, hd],
  ];
  for (const [o, d, lo, hi] of slabs) {
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return Infinity;
      continue;
    }
    let a = (lo - o) / d;
    let b = (hi - o) / d;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return Infinity;
  }
  return t0;
}

import { ContentCatalog, ContentFormat } from '@metro/content';
import type { LevelDoc } from './levelEdits';

/** An entity's outline on the ground plan, in world metres. */
export type EntityShape =
  | { type: 'box'; x: number; z: number; w: number; d: number; yawRad: number }
  | { type: 'circle'; x: number; z: number; r: number };

export interface EntityOutline {
  index: number;
  kind: string;
  shapes: EntityShape[];
  /** Lower draws (and picks) first; markers sit on top of everything. */
  layer: number;
}

/** Markers are this many pixels wide on screen however far the view is zoomed out. */
const MARKER_PICK_PX = 9;

const LAYER: Record<string, number> = {
  river: 0,
  ground: 1,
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
  const h = doc.bounds.halfExtent;
  return (doc.entities ?? []).map((e, index) => {
    const layer = LAYER[e.kind] ?? 5;
    const shapes: EntityShape[] = [];
    switch (e.kind) {
      case 'marker':
        shapes.push({ type: 'circle', x: e.at[0], z: e.at[2], r: e.radius ?? 0 });
        break;
      case 'ground':
      case 'zone': {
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
        const [w, , d] = e.size ?? prefab?.size ?? [4, 4, 4];
        const count = e.repeat?.count ?? 1;
        const step = e.repeat?.step ?? [0, 0, 0];
        for (let i = 0; i < count; i++) {
          shapes.push({ type: 'box', x: e.at[0] + step[0] * i, z: e.at[2] + step[2] * i, w, d, yawRad: e.yawRad ?? 0 });
        }
      }
    }
    return { index, kind: e.kind, shapes, layer };
  });
}

function inside(s: EntityShape, x: number, z: number, pxPerM: number): boolean {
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
  return o.shapes.reduce((a, s) => a + (s.type === 'circle' ? Math.PI * s.r * s.r : s.w * s.d), 0);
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

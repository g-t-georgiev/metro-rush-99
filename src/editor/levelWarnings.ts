import { ContentCatalog } from '@metro/content';
import { CityBake, ROAD_HALF_WIDTH_M, surfaceAt } from '@metro/sim/game/cityBake';
import { DECK_THICKNESS_M } from '@metro/sim/game/roadDecks';
import { DECK_MIN_Y_M, edgesFromNodes } from '@metro/sim/game/roadNetwork';
import { entityAnchor, LevelDoc } from './levelEdits';
import { entityOutlines, EntityShape, pickEntity } from './entityPick';

/**
 * Things that are valid but probably wrong, which the schema can't see: a
 * building standing on a road (often after a road moved), something off the
 * map, a mission that starts inside a building or has nowhere to go.
 */
export interface LevelWarning {
  message: string;
  /** What to select when the warning is clicked. */
  entity?: number;
  mission?: number;
}

/** Kinds that must keep off the roads. Ramps, props, landmarks (the stunt deck) and markers may stand on them. */
const OFF_ROAD_KINDS = new Set(['building']);
/** Missions that drive to checkpoints. */
const NEEDS_CHECKPOINTS = new Set(['checkpoint', 'circuit', 'blitz', 'delivery', 'tail']);
/** Overlaps smaller than this (metres) are ignored: footprints may touch the curb. */
const OVERLAP_SLACK_M = 0.5;


/** A stretch of baked road: its centre line, half width, deck height (0 on the street), and what to call it. */
interface RoadBand {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfWidth: number;
  /** Underside height for a raised road: what stands lower than this fits under it. */
  clearance: number;
  label: string;
}

/** Every baked road stretch, at any angle (the grid's lines stop at the river, so the bake is the truth). */
function roadBands(bake: CityBake): RoadBand[] {
  const nodes = bake.roadGraph.nodes;
  const edges = bake.roadGraph.edges ?? edgesFromNodes(nodes, ROAD_HALF_WIDTH_M);
  return edges.map((e) => {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const low = Math.min(A.y ?? 0, B.y ?? 0);
    const label =
      !e.path && A.x === B.x
        ? `the avenue at x = ${A.x}`
        : !e.path && A.z === B.z
          ? `the street at z = ${A.z}`
          : `the road from (${Math.round(A.x)}, ${Math.round(A.z)}) to (${Math.round(B.x)}, ${Math.round(B.z)})`;
    return { ax: A.x, az: A.z, bx: B.x, bz: B.z, halfWidth: e.halfWidth, clearance: low > DECK_MIN_Y_M ? low - DECK_THICKNESS_M : 0, label };
  });
}

/** The corners of a shape's footprint, turned as it is. */
function corners(s: Extract<EntityShape, { type: 'box' }>): Array<[number, number]> {
  const c = Math.cos(s.yawRad);
  const n = Math.sin(s.yawRad);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([i, k]): [number, number] => {
    const lx = (i * s.w) / 2;
    const lz = (k * s.d) / 2;
    // As a mesh turns: local x toward -z for a positive yaw.
    return [s.x + lx * c + lz * n, s.z - lx * n + lz * c];
  });
}

function pointSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const lx = bx - ax;
  const lz = bz - az;
  const len2 = lx * lx + lz * lz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * lx + (pz - az) * lz) / len2));
  return Math.hypot(ax + lx * t - px, az + lz * t - pz);
}

function segmentsCross(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}

/** How far a footprint is from a road's centre line (0 when the line runs through it). */
function shapeToRoad(s: EntityShape, r: RoadBand): number {
  if (s.type === 'circle') return Math.max(0, pointSegment(s.x, s.z, r.ax, r.az, r.bx, r.bz) - s.r);
  if (s.type === 'polygon') return Infinity; // ground and water: roads may cross them
  const poly = corners(s);
  const a: [number, number] = [r.ax, r.az];
  const b: [number, number] = [r.bx, r.bz];
  // The line's ends inside the footprint, or crossing one of its sides.
  const inside = (px: number, pz: number) => {
    const dx = px - s.x;
    const dz = pz - s.z;
    const c = Math.cos(s.yawRad);
    const n = Math.sin(s.yawRad);
    return Math.abs(dx * c - dz * n) <= s.w / 2 && Math.abs(dx * n + dz * c) <= s.d / 2;
  };
  if (inside(r.ax, r.az) || inside(r.bx, r.bz)) return 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % 4];
    if (segmentsCross(a, b, p, q)) return 0;
    best = Math.min(best, pointSegment(p[0], p[1], r.ax, r.az, r.bx, r.bz), pointSegment(r.ax, r.az, p[0], p[1], q[0], q[1]), pointSegment(r.bx, r.bz, p[0], p[1], q[0], q[1]));
  }
  return best;
}

export function levelWarnings(doc: LevelDoc, catalog: ContentCatalog, bake: CityBake): LevelWarning[] {
  const out: LevelWarning[] = [];
  const h = doc.bounds.halfExtent;
  const roads = roadBands(bake);

  const entities = doc.entities ?? [];
  const outlines = entityOutlines(doc, catalog);
  const name = (i: number) => {
    const e = entities[i];
    return e.id ? `${e.kind} "${e.id}"` : 'prefab' in e ? `${e.kind} ${e.prefab} (entities[${i}])` : `${e.kind} (entities[${i}])`;
  };

  outlines.forEach((o) => {
    const e = entities[o.index];
    const a = entityAnchor(e);
    if (e.kind !== 'river' && e.kind !== 'water' && (Math.abs(a.x) > h || Math.abs(a.z) > h)) {
      out.push({ message: `${name(o.index)} is off the map (±${h} m)`, entity: o.index });
      return;
    }
    if (!OFF_ROAD_KINDS.has(e.kind)) return;
    // Built out over the water (often after a coastline or river was drawn).
    if (o.shapes.some((s) => s.type === 'box' && surfaceAt(bake, s.x, s.z, 0) === 'water')) {
      out.push({ message: `${name(o.index)} stands in the water`, entity: o.index });
      return;
    }
    for (const s of o.shapes) {
      // Under a raised road is fine for something low enough to fit beneath it.
      const road = roads.find((r) => (r.clearance === 0 || o.height > r.clearance) && shapeToRoad(s, r) < r.halfWidth - OVERLAP_SLACK_M);
      if (road) {
        out.push({ message: `${name(o.index)} stands on ${road.label}`, entity: o.index });
        return;
      }
    }
  });

  const solid = outlines.filter((o) => o.kind === 'building');
  const markers = new Map(entities.flatMap((e) => (e.kind === 'marker' ? [[e.id, e] as const] : [])));
  (doc.missions ?? []).forEach((m, i) => {
    const start = markers.get(m.start);
    // The car is dropped at the start marker; inside a building it is stuck.
    const inside = start ? pickEntity(solid, start.at[0], start.at[2], 1e6) : null;
    if (inside !== null) {
      out.push({ message: `mission "${m.id}" starts inside ${name(inside)}`, mission: i });
    }
    if (start && surfaceAt(bake, start.at[0], start.at[2], 0) === 'water') {
      out.push({ message: `mission "${m.id}" starts in the water`, mission: i });
    }
    if (NEEDS_CHECKPOINTS.has(m.kind) && (m.checkpoints ?? []).length === 0) {
      out.push({ message: `${m.kind} mission "${m.id}" has no checkpoints`, mission: i });
    }
  });
  return out;
}

/** What a validation error points at: `…: entities[4].prefab: …` → entity 4. */
export function errorTarget(error: string): { entity?: number; mission?: number } {
  const e = /: entities\[(\d+)\]/.exec(error);
  if (e) return { entity: Number(e[1]) };
  const m = /: missions\[(\d+)\]/.exec(error);
  if (m) return { mission: Number(m[1]) };
  return {};
}

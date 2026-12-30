import type { CityBake } from '@metro/sim/game/cityBake';
import { channelPolygons } from '@metro/sim/game/areas';
import { EditResult, freeId, LevelDoc } from './levelEdits';

/*
 * Edits for roads at any angle (level `roads.paths`) and for outlines of any
 * shape (water, parks and plazas drawn as points). Like `levelEdits.ts`, each
 * returns a new document and leaves the old one alone.
 */

export type PathDoc = NonNullable<LevelDoc['roads']['paths']>[number];
export type PathPoint = PathDoc['points'][number];
export type PathKind = NonNullable<PathDoc['kind']>;
type EntityDoc = NonNullable<LevelDoc['entities']>[number];

/** Points snap to whole metres, heights to tenths. */
const snap = (v: number) => Math.round(v);
const snapY = (v: number) => Math.round(v * 10) / 10;

/** A new point lands on an existing junction or road point within this many metres. */
export const PATH_SNAP_M = 6;

export interface PathStyle {
  widthM: number;
  kind: PathKind;
  curveRadiusM: number;
}

export function pathList(doc: LevelDoc): PathDoc[] {
  return doc.roads.paths ?? [];
}

function withPaths(doc: LevelDoc, paths: PathDoc[]): LevelDoc {
  return { ...doc, roads: { ...doc.roads, paths } };
}

function withPath(doc: LevelDoc, index: number, path: PathDoc): LevelDoc {
  return withPaths(doc, pathList(doc).map((p, i) => (i === index ? path : p)));
}

/** A point at `y` metres: `[x, z]` on the ground, `[x, z, y]` raised. */
export function pathPoint(x: number, z: number, y = 0): PathPoint {
  const sy = snapY(y);
  return sy > 0 ? [snap(x), snap(z), sy] : [snap(x), snap(z)];
}

const heightOf = (p: PathPoint) => p[2] ?? 0;

/** Why these points can't make a road, or null when they can. */
function pathProblem(doc: LevelDoc, points: readonly PathPoint[]): string | null {
  if (points.length < 2) return 'a road needs at least two points';
  const h = doc.bounds.halfExtent;
  const out = points.find(([x, z]) => Math.abs(x) > h || Math.abs(z) > h);
  if (out) return `the point (${out[0]}, ${out[1]}) is off the map (±${h} m)`;
  for (let i = 1; i < points.length; i++) {
    if (points[i][0] === points[i - 1][0] && points[i][1] === points[i - 1][1]) return 'two points of a road are on top of each other';
  }
  return null;
}

/** An id no road uses yet: `road`, else `road-2`… */
function freePathId(doc: LevelDoc): string {
  const used = new Set(pathList(doc).map((p) => p.id).filter(Boolean));
  if (!used.has('road')) return 'road';
  for (let n = 2; ; n++) if (!used.has(`road-${n}`)) return `road-${n}`;
}

/** Lays a new road along `points`; the defaults (20 m, street, no curves) stay out of the file. */
export function addPath(doc: LevelDoc, points: readonly PathPoint[], style: PathStyle): EditResult {
  const problem = pathProblem(doc, points);
  if (problem) return { ok: false, error: problem };
  const path: PathDoc = { id: freePathId(doc), points: points.map((p) => [...p] as PathPoint) };
  if (style.widthM !== 20) path.widthM = style.widthM;
  if (style.curveRadiusM > 0) path.curveRadiusM = style.curveRadiusM;
  if (style.kind !== 'street') path.kind = style.kind;
  return { ok: true, doc: withPaths(doc, [...pathList(doc), path]) };
}

export function removePath(doc: LevelDoc, index: number): EditResult {
  if (!pathList(doc)[index]) return { ok: false, error: `no road ${index}` };
  return { ok: true, doc: withPaths(doc, pathList(doc).filter((_, i) => i !== index)) };
}

export type PathFieldKey =
  | 'name'
  | 'widthM'
  | 'kind'
  | 'curveRadiusM'
  | 'id'
  | 'bankDeg'
  | 'camberDeg'
  | 'surfaceId'
  | 'kerbs'
  | 'guardrails'
  | 'terrainSkirt';

/** Sets (or, with `undefined`, removes) one field of a road. */
export function setPathField(doc: LevelDoc, index: number, key: PathFieldKey, value: unknown): EditResult {
  const p = pathList(doc)[index];
  if (!p) return { ok: false, error: `no road ${index}` };
  const next = { ...p } as Record<string, unknown>;
  if (value === undefined) delete next[key];
  else next[key] = value;
  return { ok: true, doc: withPath(doc, index, next as PathDoc) };
}

/** Moves point `k` of road `index` to (x, z), keeping its height. */
export function movePathPoint(doc: LevelDoc, index: number, k: number, x: number, z: number): EditResult {
  const p = pathList(doc)[index];
  if (!p?.points[k]) return { ok: false, error: `no point ${k} on road ${index}` };
  const points = p.points.map((q, i) => (i === k ? pathPoint(x, z, heightOf(q)) : q));
  if (points[k][0] === p.points[k][0] && points[k][1] === p.points[k][1]) return { ok: true, doc };
  const problem = pathProblem(doc, points);
  if (problem) return { ok: false, error: problem };
  return { ok: true, doc: withPath(doc, index, { ...p, points }) };
}

/** Raises point `k` to `y` metres (0 puts it back on the ground). */
export function setPathPointHeight(doc: LevelDoc, index: number, k: number, y: number): EditResult {
  const p = pathList(doc)[index];
  const q = p?.points[k];
  if (!q) return { ok: false, error: `no point ${k} on road ${index}` };
  if (!(y >= 0)) return { ok: false, error: 'a height is 0 or more' };
  const points = p.points.map((r, i) => (i === k ? pathPoint(r[0], r[1], y) : r));
  return { ok: true, doc: withPath(doc, index, { ...p, points }) };
}

/** A new point between `k` and `k + 1` at (x, z), at the height between theirs. */
export function insertPathPoint(doc: LevelDoc, index: number, k: number, x: number, z: number): EditResult {
  const p = pathList(doc)[index];
  if (!p?.points[k] || !p.points[k + 1]) return { ok: false, error: `no stretch ${k} on road ${index}` };
  const y = (heightOf(p.points[k]) + heightOf(p.points[k + 1])) / 2;
  const points = [...p.points.slice(0, k + 1), pathPoint(x, z, y), ...p.points.slice(k + 1)];
  const problem = pathProblem(doc, points);
  if (problem) return { ok: false, error: problem };
  return { ok: true, doc: withPath(doc, index, { ...p, points }) };
}

/** Takes point `k` out of road `index`; a road keeps at least two. */
export function removePathPoint(doc: LevelDoc, index: number, k: number): EditResult {
  const p = pathList(doc)[index];
  if (!p?.points[k]) return { ok: false, error: `no point ${k} on road ${index}` };
  if (p.points.length <= 2) return { ok: false, error: 'a road keeps at least two points (delete the road instead)' };
  return { ok: true, doc: withPath(doc, index, { ...p, points: p.points.filter((_, i) => i !== k) }) };
}

/** The road whose centre line passes within its half width (plus `slackM`) of the point, nearest first. */
export function pathAt(doc: LevelDoc, x: number, z: number, slackM = 2): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  pathList(doc).forEach((p, i) => {
    const half = (p.widthM ?? 20) / 2;
    for (let k = 0; k + 1 < p.points.length; k++) {
      const d = pointSegment(x, z, p.points[k][0], p.points[k][1], p.points[k + 1][0], p.points[k + 1][1]);
      if (d <= half + slackM && d < bestD) {
        best = i;
        bestD = d;
      }
    }
  });
  return best;
}

/**
 * Where a point being drawn lands: on a road junction or another road's
 * point within `radiusM` (so the new road joins it), else on whole metres.
 * `y` says at what height: only junctions and points within 1.5 m of it count.
 */
export function snapPathPoint(doc: LevelDoc, bake: CityBake | null, x: number, z: number, radiusM: number, y = 0): { x: number; z: number; snapped: boolean } {
  let best: { x: number; z: number } | null = null;
  let bestD = radiusM;
  const consider = (px: number, pz: number, py: number) => {
    if (Math.abs(py - y) > 1.5) return;
    const d = Math.hypot(px - x, pz - z);
    if (d <= bestD) {
      best = { x: px, z: pz };
      bestD = d;
    }
  };
  for (const n of bake?.roadGraph.nodes ?? []) consider(n.x, n.z, n.y ?? 0);
  for (const p of pathList(doc)) for (const q of p.points) consider(q[0], q[1], heightOf(q));
  const b = best as { x: number; z: number } | null;
  return b ? { x: snap(b.x), z: snap(b.z), snapped: true } : { x: snap(x), z: snap(z), snapped: false };
}

// --- Outlines: water, parks and plazas of any shape ---

export type AreaKind = 'water' | 'grass' | 'plaza' | 'channel';

/** The `points` of an outline entity, or the `line` of a river channel; null for anything else. */
export function outlinePoints(e: EntityDoc): Array<[number, number]> | null {
  if ('points' in e && Array.isArray(e.points)) return e.points as Array<[number, number]>;
  if ('line' in e && Array.isArray(e.line)) return e.line as Array<[number, number]>;
  return null;
}

/** An outline closes on itself; a channel's line does not. */
export function isClosedOutline(e: EntityDoc): boolean {
  return 'points' in e;
}

function withOutline(doc: LevelDoc, index: number, points: Array<[number, number]>): LevelDoc {
  const entities = [...(doc.entities ?? [])];
  const e = entities[index];
  entities[index] = ('points' in e ? { ...e, points } : { ...e, line: points }) as EntityDoc;
  return { ...doc, entities };
}

/** Draws a new area: water, a park or a plaza outline, or a river channel `widthM` wide along the points. */
export function addArea(doc: LevelDoc, kind: AreaKind, points: ReadonlyArray<readonly [number, number]>, widthM = 30): EditResult {
  const pts = points.map(([x, z]): [number, number] => [snap(x), snap(z)]);
  const least = kind === 'channel' ? 2 : 3;
  if (pts.length < least) return { ok: false, error: kind === 'channel' ? 'a river needs at least two points' : 'an outline needs at least three points' };
  let e: EntityDoc;
  if (kind === 'channel') e = { kind: 'water', id: freeId(doc, 'river'), line: pts, widthM };
  else if (kind === 'water') e = { kind: 'water', id: freeId(doc, 'water'), points: pts };
  else e = { kind: 'ground', id: freeId(doc, kind === 'grass' ? 'park' : 'plaza'), surface: kind, points: pts };
  return { ok: true, doc: { ...doc, entities: [...(doc.entities ?? []), e] } };
}

export function moveOutlinePoint(doc: LevelDoc, index: number, k: number, x: number, z: number): EditResult {
  const e = doc.entities?.[index];
  const pts = e ? outlinePoints(e) : null;
  if (!pts?.[k]) return { ok: false, error: `no point ${k} on entity ${index}` };
  const p: [number, number] = [snap(x), snap(z)];
  if (p[0] === pts[k][0] && p[1] === pts[k][1]) return { ok: true, doc };
  return { ok: true, doc: withOutline(doc, index, pts.map((q, i) => (i === k ? p : q))) };
}

/** A new point after point `k` (for a closed outline, `k` may be the last: between it and the first). */
export function insertOutlinePoint(doc: LevelDoc, index: number, k: number, x: number, z: number): EditResult {
  const e = doc.entities?.[index];
  const pts = e ? outlinePoints(e) : null;
  if (!pts?.[k]) return { ok: false, error: `no point ${k} on entity ${index}` };
  return { ok: true, doc: withOutline(doc, index, [...pts.slice(0, k + 1), [snap(x), snap(z)], ...pts.slice(k + 1)]) };
}

export function removeOutlinePoint(doc: LevelDoc, index: number, k: number): EditResult {
  const e = doc.entities?.[index];
  const pts = e ? outlinePoints(e) : null;
  if (!e || !pts?.[k]) return { ok: false, error: `no point ${k} on entity ${index}` };
  const least = isClosedOutline(e) ? 3 : 2;
  if (pts.length <= least) return { ok: false, error: `this keeps at least ${least} points (delete it instead)` };
  return { ok: true, doc: withOutline(doc, index, pts.filter((_, i) => i !== k)) };
}

/** The handles of a point list: each point, and the middle of each side (where a new point goes in). */
export function pointHandles(points: ReadonlyArray<readonly [number, number, ...number[]]>, closed: boolean): { corners: Array<[number, number]>; mids: Array<[number, number]> } {
  const corners = points.map((p): [number, number] => [p[0], p[1]]);
  const mids: Array<[number, number]> = [];
  const n = points.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    mids.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  return { corners, mids };
}

/** The outline a channel covers, for drawing it while it is being drawn. */
export function channelPreview(line: ReadonlyArray<readonly [number, number]>, widthM: number) {
  return channelPolygons(line, widthM);
}

function pointSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const lx = bx - ax;
  const lz = bz - az;
  const len2 = lx * lx + lz * lz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * lx + (pz - az) * lz) / len2));
  return Math.hypot(ax + lx * t - px, az + lz * t - pz);
}

export type SurfaceZoneDoc = NonNullable<LevelDoc['surfaceZones']>[number];

export function surfaceZoneList(doc: LevelDoc): SurfaceZoneDoc[] {
  return doc.surfaceZones ?? [];
}

export function addSurfaceZone(doc: LevelDoc, zone: SurfaceZoneDoc): EditResult {
  const next = [...surfaceZoneList(doc), zone];
  return { ok: true, doc: { ...doc, surfaceZones: next } };
}

export function removeSurfaceZone(doc: LevelDoc, index: number): EditResult {
  const list = surfaceZoneList(doc);
  if (!list[index]) return { ok: false, error: `no surface zone ${index}` };
  const next = list.filter((_, i) => i !== index);
  const copy = { ...doc };
  if (next.length === 0) delete copy.surfaceZones;
  else copy.surfaceZones = next;
  return { ok: true, doc: copy };
}

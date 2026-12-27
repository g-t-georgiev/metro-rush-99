import { ContentCatalog, ContentFormat, createRng, Level, missionMarkers, renameMissionMarkers } from '@metro/content';
import type { z } from 'zod';
import { levelGrid, ROAD_HALF_WIDTH_M } from '@metro/sim/game/cityBake';
import { DEFAULT_CHECKPOINT_RADIUS_M } from '@metro/sim/game/missions';

/**
 * Edits on a level as it is written in its file (defaults left out), so an
 * exported file only differs where the user changed something. Every edit
 * returns a new document and leaves the old one alone, which is what undo
 * keeps.
 */
export type LevelDoc = z.input<typeof Level>;
type EntityDoc = NonNullable<LevelDoc['entities']>[number];

export type RoadAxis = 'avenue' | 'street';
export type EditResult = { ok: true; doc: LevelDoc } | { ok: false; error: string };

/** Road centres snap to this many metres. */
export const ROAD_SNAP_M = 5;
/** Two roads' centres are at least this far apart, so a block fits between them. */
export const MIN_ROAD_GAP_M = 40;
/** A block's ground starts this far from a road's centre (road plus curb), as in Midtown. */
export const BLOCK_INSET_M = ROAD_HALF_WIDTH_M + 3;
/** Buildings stand this far inside the block's sidewalk. */
const LOT_MARGIN_M = 4;
/** Room kept clear inside the map edge for outer blocks. */
const EDGE_MARGIN_M = 16;
/** Gap between neighbouring buildings in one block. */
const BUILDING_GAP_M = 4;
/** Lots aim for about this width. */
const TARGET_LOT_M = 32;
const SMALLEST_BLOCK_M = 20;
/** Ids of entities the block painter made start with this; repainting replaces them. */
export const FILL_ID_PREFIX = 'fill-';

export function roadList(doc: LevelDoc, axis: RoadAxis): number[] {
  const grid = levelGrid(doc);
  return axis === 'avenue' ? grid.avenuesX : grid.streetsZ;
}

function withRoads(doc: LevelDoc, axis: RoadAxis, list: number[]): LevelDoc {
  const sorted = [...list].sort((a, b) => a - b);
  const current = levelGrid(doc);
  const grid = axis === 'avenue' ? { ...current, avenuesX: sorted } : { ...current, streetsZ: sorted };
  return { ...doc, roads: { ...doc.roads, grid } };
}

export function snapRoad(pos: number): number {
  return Math.round(pos / ROAD_SNAP_M) * ROAD_SNAP_M;
}

/** Why a road can't go at `pos` (ignoring the road at `skip`), or null when it can. */
function roadProblem(doc: LevelDoc, axis: RoadAxis, pos: number, skip = -1): string | null {
  const h = doc.bounds.halfExtent;
  if (Math.abs(pos) > h - ROAD_HALF_WIDTH_M) return `a road at ${pos} m would leave the map (±${h} m)`;
  const near = roadList(doc, axis).find((p, i) => i !== skip && Math.abs(p - pos) < MIN_ROAD_GAP_M);
  if (near !== undefined) return `too close to the ${axis} at ${near} m (keep ${MIN_ROAD_GAP_M} m apart)`;
  return null;
}

export function addRoad(doc: LevelDoc, axis: RoadAxis, at: number): EditResult {
  const pos = snapRoad(at);
  const problem = roadProblem(doc, axis, pos);
  if (problem) return { ok: false, error: problem };
  return { ok: true, doc: withRoads(doc, axis, [...roadList(doc, axis), pos]) };
}

export function moveRoad(doc: LevelDoc, axis: RoadAxis, index: number, to: number): EditResult {
  const list = roadList(doc, axis);
  if (index < 0 || index >= list.length) return { ok: false, error: `no ${axis} ${index}` };
  const pos = snapRoad(to);
  if (pos === list[index]) return { ok: true, doc };
  const problem = roadProblem(doc, axis, pos, index);
  if (problem) return { ok: false, error: problem };
  return { ok: true, doc: withRoads(doc, axis, list.map((p, i) => (i === index ? pos : p))) };
}

export function removeRoad(doc: LevelDoc, axis: RoadAxis, index: number): EditResult {
  const list = roadList(doc, axis);
  if (list.length <= 2) return { ok: false, error: `a level needs at least two ${axis}s` };
  return { ok: true, doc: withRoads(doc, axis, list.filter((_, i) => i !== index)) };
}

/** The road of `axis` whose centre line is within `toleranceM` of the point, nearest first. */
export function roadAt(doc: LevelDoc, axis: RoadAxis, x: number, z: number, toleranceM = ROAD_HALF_WIDTH_M): number | null {
  const v = axis === 'avenue' ? x : z;
  let best: number | null = null;
  roadList(doc, axis).forEach((p, i) => {
    if (Math.abs(p - v) <= toleranceM && (best === null || Math.abs(p - v) < Math.abs(roadList(doc, axis)[best] - v))) best = i;
  });
  return best;
}

/** The ground between two neighbouring avenues and two neighbouring streets (or the map edge). */
export interface BlockCell {
  /** Stable while its four roads stay put: `x0_z0` of its ground, e.g. `m197_m197`. */
  key: string;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

function spans(roads: number[], h: number): Array<[number, number]> {
  const sorted = [...roads].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  const edges = [-h + EDGE_MARGIN_M - BLOCK_INSET_M, ...sorted, h - EDGE_MARGIN_M + BLOCK_INSET_M];
  for (let i = 0; i + 1 < edges.length; i++) {
    const a = edges[i] + BLOCK_INSET_M;
    const b = edges[i + 1] - BLOCK_INSET_M;
    if (b - a >= SMALLEST_BLOCK_M) out.push([a, b]);
  }
  return out;
}

const keyPart = (v: number) => (v < 0 ? `m${Math.round(-v)}` : `${Math.round(v)}`);

/** Every block of the road grid, west to east, north to south. */
export function blockCells(doc: LevelDoc): BlockCell[] {
  const h = doc.bounds.halfExtent;
  const xs = spans(levelGrid(doc).avenuesX, h);
  const zs = spans(levelGrid(doc).streetsZ, h);
  const out: BlockCell[] = [];
  for (const [z0, z1] of zs) {
    for (const [x0, x1] of xs) out.push({ key: `${keyPart(x0)}_${keyPart(z0)}`, x0, z0, x1, z1 });
  }
  return out;
}

export function blockAt(cells: readonly BlockCell[], x: number, z: number): BlockCell | null {
  return cells.find((c) => x >= c.x0 && x <= c.x1 && z >= c.z0 && z <= c.z1) ?? null;
}

export type BlockFill = 'buildings' | 'park' | 'plaza' | 'empty';

/** Where an entity sits on the ground plan, for deciding which block it belongs to. */
function anchorOf(e: EntityDoc): [number, number] | null {
  if ('at' in e && Array.isArray(e.at)) return e.at.length === 3 ? [e.at[0], e.at[2]] : [e.at[0], e.at[1]];
  if ('rect' in e && Array.isArray(e.rect)) return [(e.rect[0] + e.rect[2]) / 2, (e.rect[1] + e.rect[3]) / 2];
  return null;
}

/**
 * What painting a block clears: what the painter made before, and unnamed
 * buildings, props and ground standing in it. Anything with an id of its own
 * (a landmark, the park, a marker) stays, as do rivers, bridges and zones.
 */
function clearedByPaint(e: EntityDoc, cell: BlockCell): boolean {
  const at = anchorOf(e);
  if (!at || at[0] < cell.x0 || at[0] > cell.x1 || at[1] < cell.z0 || at[1] > cell.z1) return false;
  if (e.id?.startsWith(FILL_ID_PREFIX)) return true;
  if (e.id) return false;
  return e.kind === 'building' || e.kind === 'prop' || e.kind === 'ground';
}

/** The river channel (with quay room) as an x range, if the level has one. */
function riverSpan(doc: LevelDoc): [number, number] | null {
  const r = doc.entities?.find((e) => e.kind === 'river');
  return r && r.kind === 'river' ? [r.x - r.widthM / 2 - LOT_MARGIN_M, r.x + r.widthM / 2 + LOT_MARGIN_M] : null;
}

/** A block's ground clipped off the river: the wider side, or null when nothing usable is left. */
function buildableX(cell: BlockCell, river: [number, number] | null): [number, number] | null {
  if (!river || river[1] <= cell.x0 || river[0] >= cell.x1) return [cell.x0, cell.x1];
  const west: [number, number] = [cell.x0, Math.min(cell.x1, river[0])];
  const east: [number, number] = [Math.max(cell.x0, river[1]), cell.x1];
  const best = west[1] - west[0] >= east[1] - east[0] ? west : east;
  return best[1] - best[0] >= SMALLEST_BLOCK_M ? best : null;
}

/** The seed for one block: the level's seed mixed with where the block is. */
export function blockSeed(levelSeed: number, cell: BlockCell): number {
  let h = (levelSeed | 0) ^ 0x9e3779b9;
  for (const v of [cell.x0, cell.z0, cell.x1, cell.z1]) {
    h = Math.imul(h ^ Math.round(v * 10), 0x85ebca6b);
    h ^= h >>> 13;
  }
  return h >>> 0;
}

/**
 * Fills a block. `buildings` lays a sidewalk and a seeded grid of lots, each
 * holding a building of a random bundled building prefab and height (some
 * lots stay open); `park` and `plaza` lay that ground; `empty` only clears.
 * The same level seed and block always give the same buildings.
 */
export function paintBlock(doc: LevelDoc, cell: BlockCell, fill: BlockFill, catalog: ContentCatalog): EditResult {
  const kept = (doc.entities ?? []).filter((e) => !clearedByPaint(e, cell));
  const xs = buildableX(cell, riverSpan(doc));
  if (!xs && fill !== 'empty') return { ok: false, error: 'this block is all river' };
  const added: EntityDoc[] = [];
  const id = (part: string) => `${FILL_ID_PREFIX}${cell.key}-${part}`;
  if (xs && fill !== 'empty') {
    const surface = fill === 'park' ? 'grass' : fill === 'plaza' ? 'plaza' : 'sidewalk';
    added.push({ kind: 'ground', id: id('ground'), surface, rect: [xs[0], cell.z0, xs[1], cell.z1] });
  }
  if (xs && fill === 'buildings') {
    const prefabs = catalog
      .all(ContentFormat.Structure)
      .filter((s) => s.kind === 'building')
      .map((s) => s.id)
      .sort();
    if (prefabs.length === 0) return { ok: false, error: 'no building prefabs in the catalog' };
    added.push(...lotBuildings(xs, cell, blockSeed(doc.seed ?? 1, cell), prefabs, id));
  }
  return { ok: true, doc: { ...doc, entities: [...kept, ...added] } };
}

function lotBuildings(
  xs: [number, number],
  cell: BlockCell,
  seed: number,
  prefabs: string[],
  id: (part: string) => string,
): EntityDoc[] {
  const rng = createRng(seed);
  const x0 = xs[0] + LOT_MARGIN_M;
  const z0 = cell.z0 + LOT_MARGIN_M;
  const w = xs[1] - LOT_MARGIN_M - x0;
  const d = cell.z1 - LOT_MARGIN_M - z0;
  if (w < 8 || d < 8) return [];
  const cols = Math.max(1, Math.round(w / TARGET_LOT_M));
  const rows = Math.max(1, Math.round(d / TARGET_LOT_M));
  const lw = w / cols;
  const ld = d / rows;
  const out: EntityDoc[] = [];
  const lots = cols * rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const open = rng() < 0.12;
      const prefab = prefabs[Math.floor(rng() * prefabs.length)];
      const bw = Math.max(6, Math.round((lw - BUILDING_GAP_M) * (0.7 + rng() * 0.3)));
      const bd = Math.max(6, Math.round((ld - BUILDING_GAP_M) * (0.7 + rng() * 0.3)));
      const height = Math.round(12 + rng() * 40);
      const jx = (rng() - 0.5) * (lw - BUILDING_GAP_M - bw);
      const jz = (rng() - 0.5) * (ld - BUILDING_GAP_M - bd);
      // Keep at least one building per block.
      if (open && !(out.length === 0 && r * cols + c === lots - 1)) continue;
      out.push({
        kind: 'building',
        id: id(String(out.length + 1)),
        prefab,
        at: [Math.round(x0 + lw * (c + 0.5) + jx), 0, Math.round(z0 + ld * (r + 0.5) + jz)],
        size: [bw, height, bd],
      });
    }
  }
  return out;
}

// --- Entities: place, move, rotate, duplicate, delete, set a field ---

/** Entity positions snap to this many metres when moved or placed. */
export const MOVE_SNAP_M = 1;

const snap = (v: number, step = MOVE_SNAP_M) => Math.round(v / step) * step;

function withEntity(doc: LevelDoc, index: number, entity: EntityDoc): LevelDoc {
  const entities = [...(doc.entities ?? [])];
  entities[index] = entity;
  return { ...doc, entities };
}

function entityAt(doc: LevelDoc, index: number): EntityDoc | null {
  return doc.entities?.[index] ?? null;
}

/** The ground-plan anchor an entity is moved by: `at`, a rect's corner, or a river's x. */
export function entityAnchor(e: EntityDoc): { x: number; z: number } {
  if ('at' in e && Array.isArray(e.at)) return e.at.length === 3 ? { x: e.at[0], z: e.at[2] } : { x: e.at[0], z: e.at[1] };
  if ('rect' in e && Array.isArray(e.rect)) return { x: e.rect[0], z: e.rect[1] };
  if (e.kind === 'river') return { x: e.x, z: 0 };
  // An outline or a centre line: by its first point.
  if ('points' in e && Array.isArray(e.points)) return { x: e.points[0][0], z: e.points[0][1] };
  if ('line' in e && Array.isArray(e.line)) return { x: e.line[0][0], z: e.line[0][1] };
  return { x: 0, z: 0 };
}

/**
 * Puts the entity's anchor at (`x`, `z`), snapped; a rect keeps its size and
 * a transit loop takes its pillars along, an outline all its points. A river only moves east-west.
 */
export function moveEntityTo(doc: LevelDoc, index: number, x: number, z: number): EditResult {
  const e = entityAt(doc, index);
  if (!e) return { ok: false, error: `no entity ${index}` };
  const from = entityAnchor(e);
  const dx = snap(x) - from.x;
  const dz = snap(z) - from.z;
  if (dx === 0 && dz === 0) return { ok: true, doc };
  let moved: EntityDoc;
  if ('at' in e && Array.isArray(e.at)) {
    moved = e.at.length === 3
      ? ({ ...e, at: [e.at[0] + dx, e.at[1], e.at[2] + dz] } as EntityDoc)
      : ({ ...e, at: [e.at[0] + dx, e.at[1] + dz] } as EntityDoc);
  } else if ('rect' in e && Array.isArray(e.rect)) {
    const [x0, z0, x1, z1] = e.rect;
    moved = { ...e, rect: [x0 + dx, z0 + dz, x1 + dx, z1 + dz] } as EntityDoc;
    if (e.kind === 'transit' && e.pillars) moved = { ...moved, pillars: e.pillars.map(([px, pz]) => [px + dx, pz + dz]) } as EntityDoc;
  } else if (e.kind === 'river') {
    moved = { ...e, x: e.x + dx };
  } else if ('points' in e && Array.isArray(e.points)) {
    moved = { ...e, points: e.points.map(([px, pz]) => [px + dx, pz + dz]) } as EntityDoc;
  } else if ('line' in e && Array.isArray(e.line)) {
    moved = { ...e, line: e.line.map(([px, pz]) => [px + dx, pz + dz]) } as EntityDoc;
  } else {
    return { ok: false, error: `a ${e.kind} can't be moved` };
  }
  return { ok: true, doc: withEntity(doc, index, moved) };
}

/** Whether an entity has a facing the rotate handle can turn. */
export function hasYaw(e: EntityDoc): boolean {
  return 'at' in e && Array.isArray(e.at) && e.at.length === 3;
}

function roundYaw(yawRad: number): number {
  let yaw = Math.atan2(Math.sin(yawRad), Math.cos(yawRad));
  yaw = Math.round(yaw * 10000) / 10000;
  return Object.is(yaw, -0) ? 0 : yaw;
}

/** Heading yaw (radians) pointing from (ax, az) toward (bx, bz), as a car or marker faces: (-sin yaw, -cos yaw). */
export function waypointYawFromTo(ax: number, az: number, bx: number, bz: number): number {
  return roundYaw(Math.atan2(-(bx - ax), -(bz - az)));
}

/** Sets an entity's facing, wrapped to (-π, π] and rounded to a hundredth of a degree's worth. */
export function rotateEntityTo(doc: LevelDoc, index: number, yawRad: number): EditResult {
  const e = entityAt(doc, index);
  if (!e || !hasYaw(e)) return { ok: false, error: 'only structures and markers turn' };
  const yaw = roundYaw(yawRad);
  if (((e as { yawRad?: number }).yawRad ?? 0) === yaw) return { ok: true, doc };
  return { ok: true, doc: withEntity(doc, index, { ...e, yawRad: yaw } as EntityDoc) };
}

/** An id no entity uses yet: `base`, else `base-2`, `base-3`… */
export function freeId(doc: LevelDoc, base: string): string {
  const used = new Set((doc.entities ?? []).map((e) => e.id).filter(Boolean));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** Missions that name this marker id (a marker they use can't be deleted). */
export function missionsUsing(doc: LevelDoc, markerId: string): string[] {
  return (doc.missions ?? []).filter((m) => missionMarkers(m).includes(markerId)).map((m) => m.id);
}

export function removeEntity(doc: LevelDoc, index: number): EditResult {
  const e = entityAt(doc, index);
  if (!e) return { ok: false, error: `no entity ${index}` };
  if (e.kind === 'marker') {
    const using = missionsUsing(doc, e.id);
    if (using.length > 0) return { ok: false, error: `marker "${e.id}" is used by ${using.map((m) => `"${m}"`).join(', ')}` };
  }
  return { ok: true, doc: { ...doc, entities: (doc.entities ?? []).filter((_, i) => i !== index) } };
}

/** A copy next to the original (10 m east and south), with a fresh id when the original had one. */
export function duplicateEntity(doc: LevelDoc, index: number): EditResult {
  const e = entityAt(doc, index);
  if (!e) return { ok: false, error: `no entity ${index}` };
  const copy = structuredClone(e) as EntityDoc;
  if (copy.id) (copy as { id: string }).id = freeId(doc, copy.id.replace(/-\d+$/, ''));
  const entities = [...(doc.entities ?? []), copy];
  const placed = { ...doc, entities };
  const a = entityAnchor(copy);
  return moveEntityTo(placed, entities.length - 1, a.x + 10, a.z + 10);
}

export interface PlaceEntityOptions {
  y?: number;
  yawRad?: number;
  radius?: number;
}

/** Places a structure prefab, or a marker when `prefab` is null, at (`x`, `z`), snapped. */
export function placeEntity(
  doc: LevelDoc,
  catalog: ContentCatalog,
  prefab: string | null,
  x: number,
  z: number,
  opts?: PlaceEntityOptions,
): EditResult {
  const y = opts?.y ? Math.round(opts.y * 10) / 10 : 0;
  const at: [number, number, number] = [snap(x), y, snap(z)];
  let entity: EntityDoc;
  if (prefab === null) {
    const marker: Extract<EntityDoc, { kind: 'marker' }> = { kind: 'marker', id: freeId(doc, 'marker'), at };
    if (opts?.yawRad !== undefined) marker.yawRad = roundYaw(opts.yawRad);
    if (opts?.radius !== undefined && opts.radius > 0) marker.radius = opts.radius;
    entity = marker;
  } else {
    const p = catalog.get(ContentFormat.Structure, prefab);
    if (!p) return { ok: false, error: `no structure "${prefab}"` };
    entity = opts?.yawRad !== undefined ? { kind: p.kind, prefab, at, yawRad: roundYaw(opts.yawRad) } : { kind: p.kind, prefab, at };
  }
  return { ok: true, doc: { ...doc, entities: [...(doc.entities ?? []), entity] } };
}

/** Sets (or, with `undefined`, removes) one top-level field of an entity. The schema check happens on validation. */
export function setEntityField(doc: LevelDoc, index: number, key: string, value: unknown): EditResult {
  const e = entityAt(doc, index);
  if (!e) return { ok: false, error: `no entity ${index}` };
  if (key === 'kind') return { ok: false, error: "an entity's kind can't change" };
  const next = { ...e } as Record<string, unknown>;
  if (value === undefined) delete next[key];
  else next[key] = value;
  // Renaming a marker carries the missions that use it along.
  if (e.kind === 'marker' && key === 'id' && typeof value === 'string' && value !== e.id) {
    const missions = (doc.missions ?? []).map((m) => renameMissionMarkers(m, (id) => (id === e.id ? value : id)));
    return { ok: true, doc: { ...withEntity(doc, index, next as EntityDoc), missions } };
  }
  return { ok: true, doc: withEntity(doc, index, next as EntityDoc) };
}

// --- Missions and population ---

type MissionDoc = NonNullable<LevelDoc['missions']>[number];

function withMission(doc: LevelDoc, index: number, mission: MissionDoc): LevelDoc {
  const missions = [...(doc.missions ?? [])];
  missions[index] = mission;
  return { ...doc, missions };
}

function missionAt(doc: LevelDoc, index: number): MissionDoc | null {
  return doc.missions?.[index] ?? null;
}

/** A free mission id: `base`, else `base-2`… */
export function freeMissionId(doc: LevelDoc, base: string): string {
  const used = new Set((doc.missions ?? []).map((m) => m.id));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** A new checkpoint race starting at the level's first marker (or a new one at the centre). */
export function addMission(doc: LevelDoc): EditResult {
  let next = doc;
  let start = (doc.entities ?? []).find((e) => e.kind === 'marker')?.id;
  if (!start) {
    const placed = placeEntity(doc, new ContentCatalog(), null, 0, 0);
    if (!placed.ok) return placed;
    next = placed.doc;
    start = (next.entities ?? []).at(-1)!.id!;
  }
  const mission: MissionDoc = { id: freeMissionId(next, 'mission'), title: 'New mission', kind: 'checkpoint', start, checkpoints: [] };
  return { ok: true, doc: { ...next, missions: [...(next.missions ?? []), mission] } };
}

export function removeMission(doc: LevelDoc, index: number): EditResult {
  if (!missionAt(doc, index)) return { ok: false, error: `no mission ${index}` };
  return { ok: true, doc: { ...doc, missions: (doc.missions ?? []).filter((_, i) => i !== index) } };
}

/** Moves a mission up (-1) or down (+1) the list; the game lists missions in file order. */
export function shiftMission(doc: LevelDoc, index: number, by: -1 | 1): EditResult {
  const list = [...(doc.missions ?? [])];
  const to = index + by;
  if (!list[index] || to < 0 || to >= list.length) return { ok: true, doc };
  [list[index], list[to]] = [list[to], list[index]];
  return { ok: true, doc: { ...doc, missions: list } };
}

export function setMissionField(doc: LevelDoc, index: number, key: string, value: unknown): EditResult {
  const m = missionAt(doc, index);
  if (!m) return { ok: false, error: `no mission ${index}` };
  const next = { ...m } as Record<string, unknown>;
  if (value === undefined) delete next[key];
  else next[key] = value;
  return { ok: true, doc: withMission(doc, index, next as MissionDoc) };
}

/** Checkpoints go into the steps of a mission that has some, in its form. */
const IN_STEPS: EditResult = { ok: false, error: 'this mission has steps: set the checkpoints of a step in the form' };

/** Appends a marker to a mission's checkpoints (a marker can't follow itself). */
export function addCheckpoint(doc: LevelDoc, index: number, markerId: string): EditResult {
  const m = missionAt(doc, index);
  if (!m) return { ok: false, error: `no mission ${index}` };
  if (m.steps) return IN_STEPS;
  const list = m.checkpoints ?? [];
  if (list.at(-1) === markerId) return { ok: false, error: `"${markerId}" is already the last checkpoint` };
  return { ok: true, doc: withMission(doc, index, { ...m, checkpoints: [...list, markerId] }) };
}

export function removeCheckpoint(doc: LevelDoc, index: number, at: number): EditResult {
  const m = missionAt(doc, index);
  if (!m) return { ok: false, error: `no mission ${index}` };
  return { ok: true, doc: withMission(doc, index, { ...m, checkpoints: (m.checkpoints ?? []).filter((_, i) => i !== at) }) };
}

export function shiftCheckpoint(doc: LevelDoc, index: number, at: number, by: -1 | 1): EditResult {
  const m = missionAt(doc, index);
  const list = [...(m?.checkpoints ?? [])];
  const to = at + by;
  if (!m || !list[at] || to < 0 || to >= list.length) return { ok: true, doc };
  [list[at], list[to]] = [list[to], list[at]];
  return { ok: true, doc: withMission(doc, index, { ...m, checkpoints: list }) };
}

/** Coordinates of a mission's last waypoint (its last checkpoint, or its start marker). */
export function missionLastWaypoint(doc: LevelDoc, index: number): { id: string; x: number; y: number; z: number } | null {
  const m = missionAt(doc, index);
  if (!m) return null;
  const targetId = m.checkpoints && m.checkpoints.length > 0 ? m.checkpoints[m.checkpoints.length - 1] : m.start;
  const marker = (doc.entities ?? []).find((e) => e.kind === 'marker' && e.id === targetId);
  if (!marker || marker.kind !== 'marker') return null;
  return { id: marker.id, x: marker.at[0], y: marker.at[1], z: marker.at[2] };
}

export interface RouteCheckpointInput {
  x: number;
  z: number;
  y?: number;
  radius?: number;
  autoOrient?: boolean;
  existingMarkerId?: string;
}

/**
 * Adds a checkpoint stop along a mission route on the map. Attaches `existingMarkerId`
 * when supplied, or drops a new marker at (`x`, `y ?? 0`, `z`) oriented forward from
 * the previous waypoint along the route.
 */
export function appendRouteCheckpoint(
  doc: LevelDoc,
  catalog: ContentCatalog,
  index: number,
  input: RouteCheckpointInput,
): EditResult {
  const m = missionAt(doc, index);
  if (!m) return { ok: false, error: `no mission ${index}` };
  if (m.steps) return IN_STEPS;
  if (input.existingMarkerId) return addCheckpoint(doc, index, input.existingMarkerId);
  const sx = snap(input.x);
  const sz = snap(input.z);
  const prev = missionLastWaypoint(doc, index);
  let yawRad: number | undefined;
  if (input.autoOrient !== false && prev && Math.hypot(sx - prev.x, sz - prev.z) >= 1) {
    yawRad = waypointYawFromTo(prev.x, prev.z, sx, sz);
  }
  const radius =
    input.radius !== undefined && Math.abs(input.radius - DEFAULT_CHECKPOINT_RADIUS_M) > 1e-6 ? input.radius : undefined;
  const placed = placeEntity(doc, catalog, null, sx, sz, { y: input.y, yawRad, radius });
  if (!placed.ok) return placed;
  const id = placed.doc.entities!.at(-1)!.id!;
  return addCheckpoint(placed.doc, index, id);
}

/** Removes the last occurrence of `markerId` from a mission's checkpoints. */
export function removeCheckpointByMarker(doc: LevelDoc, index: number, markerId: string): EditResult {
  const m = missionAt(doc, index);
  if (!m) return { ok: false, error: `no mission ${index}` };
  const list = m.checkpoints ?? [];
  const at = list.lastIndexOf(markerId);
  if (at < 0) return { ok: false, error: `"${markerId}" is not in this mission's route` };
  return removeCheckpoint(doc, index, at);
}

export function clearCheckpoints(doc: LevelDoc, index: number): EditResult {
  const m = missionAt(doc, index);
  if (!m) return { ok: false, error: `no mission ${index}` };
  if ((m.checkpoints ?? []).length === 0) return { ok: true, doc };
  return { ok: true, doc: withMission(doc, index, { ...m, checkpoints: [] }) };
}

/** Sets (or removes) one field of the level's population. */
export function setPopulationField(doc: LevelDoc, key: string, value: unknown): EditResult {
  const next = { ...(doc.population ?? {}) } as Record<string, unknown>;
  if (value === undefined) delete next[key];
  else next[key] = value;
  return { ok: true, doc: { ...doc, population: next as LevelDoc['population'] } };
}

/** Sets (or removes) one top-level field of the level (name, theme, seed, bounds). */
export function setLevelField(doc: LevelDoc, key: string, value: unknown): EditResult {
  if (['format', 'version', 'roads', 'entities', 'missions', 'population'].includes(key)) {
    return { ok: false, error: `"${key}" is edited with its own tools` };
  }
  const next = { ...doc } as Record<string, unknown>;
  if (value === undefined) delete next[key];
  else next[key] = value;
  return { ok: true, doc: next as LevelDoc };
}

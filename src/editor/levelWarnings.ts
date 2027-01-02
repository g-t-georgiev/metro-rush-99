import { looksOf } from '@metro/sim/game/cityBake';
import { ribbonPoint } from '@metro/sim/game/deckRibbon';
import { ContentCatalog, Level, missionSteps, stepDoubts } from '@metro/content';
import { CityBake, ROAD_HALF_WIDTH_M, SIDEWALK_M, surfaceAt } from '@metro/sim/game/cityBake';
import { DECK_THICKNESS_M } from '@metro/sim/game/deckWalls';
import { RAIL_VIS_W } from '@metro/sim/game/roadDecks';
import { shortcutFaults } from '@metro/sim/game/shortcutFaults';
import { DECK_MIN_Y_M, edgesFromNodes, nodeY } from '@metro/sim/game/roadNetwork';
import { CurbIndex, curbsOf, LEAST_WALK_M, WALK_SLACK_M } from './buildingSetback';
import { entityAnchor, LevelDoc } from './levelEdits';
import { unpickedSteps } from './routeEdits';
import { findRoadOverlaps, RoadLine } from './roadOverlaps';
import { entityOutlines, EntityShape, pickEntity } from './entityPick';
import { lineBounds, PlaceIndex, PlanBounds } from './placeIndex';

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
  shortcut?: number;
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

/** Room for the shape however it is turned. */
function shapeBounds(s: EntityShape): PlanBounds {
  const reach = s.type === 'circle' ? s.r : s.type === 'box' ? Math.hypot(s.w, s.d) / 2 : 0;
  return lineBounds(s.x, s.z, s.x, s.z, reach);
}

/** A drawn road by its place in the file and where it runs. */
function pathLabel(p: RoadLine, index: number): string {
  const at = (q: readonly number[]) => `(${Math.round(q[0])}, ${Math.round(q[1])})`;
  return `road ${index} from ${at(p.points[0])} to ${at(p.points[p.points.length - 1])}`;
}

export function levelWarnings(doc: LevelDoc, catalog: ContentCatalog, bake: CityBake): LevelWarning[] {
  const out: LevelWarning[] = bake.signalFaults.map((message) => ({ message }));
  shortcutFaults(bake, doc.roads.shortcuts ?? []).forEach((fault, i) => {
    if (fault) out.push({ message: `shortcut ${i + 1}: ${fault}`, shortcut: i });
  });
  const h = doc.bounds.halfExtent;
  const roads = new PlaceIndex(roadBands(bake), (r) => lineBounds(r.ax, r.az, r.bx, r.bz, r.halfWidth));
  const curbs = new CurbIndex(curbsOf(bake.roadGraph.nodes, bake.sidewalkEdges, SIDEWALK_M));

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
      const road = roads.near(shapeBounds(s)).find((r) => (r.clearance === 0 || o.height > r.clearance) && shapeToRoad(s, r) < r.halfWidth - OVERLAP_SLACK_M);
      if (road) {
        out.push({ message: `${name(o.index)} stands on ${road.label}`, entity: o.index });
        return;
      }
      const left = s.type === 'box' ? curbs.walkLeft(s) : SIDEWALK_M;
      if (left < LEAST_WALK_M - WALK_SLACK_M) {
        out.push({ message: `${name(o.index)} leaves ${Math.max(0, left).toFixed(1)} m of the sidewalk free (at least ${LEAST_WALK_M} m)`, entity: o.index });
        return;
      }
    }
  });

  const solid = outlines.filter((o) => o.kind === 'building');
  const markers = new Map(entities.flatMap((e) => (e.kind === 'marker' ? [[e.id, e] as const] : [])));
  (doc.missions ?? []).forEach((m, i) => {
    const starts = [{ what: `mission "${m.id}"`, id: m.start }, ...(m.steps ?? []).flatMap((s) => (s.start ? [{ what: `step "${s.id}" of mission "${m.id}"`, id: s.start }] : []))];
    for (const { what, id } of starts) {
      const start = markers.get(id);
      // The car is dropped at the start marker; inside a building it is stuck.
      const inside = start ? pickEntity(solid, start.at[0], start.at[2], 1e6) : null;
      if (inside !== null) out.push({ message: `${what} starts inside ${name(inside)}`, mission: i });
      if (start && surfaceAt(bake, start.at[0], start.at[2], 0) === 'water') out.push({ message: `${what} starts in the water`, mission: i });
    }
    const read = Level.shape.missions.safeParse([m]).data?.[0];
    for (const doubt of (read && missionSteps(read)?.flatMap(stepDoubts)) || []) out.push({ message: `mission "${m.id}": ${doubt}`, mission: i });
    for (const title of unpickedSteps(doc, i)) out.push({ message: `mission "${m.id}": the step "${title}" leads only to its own start: pick its checkpoints`, mission: i });
    if (NEEDS_CHECKPOINTS.has(m.kind) && (m.checkpoints ?? []).length === 0) {
      out.push({ message: `${m.kind} mission "${m.id}" has no checkpoints`, mission: i });
    }
  });

  const paths = doc.roads.paths ?? [];
  for (const o of findRoadOverlaps(paths)) {
    out.push({
      message: `${pathLabel(paths[o.a], o.a)} and ${pathLabel(paths[o.b], o.b)} overlap by ${o.depthM.toFixed(1)} m for ${o.lengthM} m near (${Math.round(o.x)}, ${Math.round(o.z)}): narrow them or move one aside`,
    });
  }

  const audit = auditLevelGeometry(bake, h);
  for (const c of audit.clearanceConflicts) {
    out.push({ message: `road crossing near (${c.x}, ${c.z}) has only ${c.gapM.toFixed(1)} m clearance (need >= ${MIN_CROSSING_CLEARANCE_M} m)` });
  }
  for (const s of audit.steepEdges) {
    out.push({ message: `ramp from (${s.ax}, ${s.az}) to (${s.bx}, ${s.bz}) has ${s.gradePct.toFixed(1)}% grade (target <= ${MAX_ROAD_GRADE_PCT}%)` });
  }
  for (const d of audit.overlappingDecks) {
    out.push({ message: `overlapping raised decks near (${d.x}, ${d.z}) (${d.distanceM.toFixed(1)} m apart)` });
  }
  if (audit.missingRailColliders > 0) {
    out.push({ message: `${audit.missingRailColliders} raised deck rail segment(s) are missing matching colliders` });
  }
  return out;
}

export const MAX_ROAD_GRADE_PCT = 12;
export const MIN_CROSSING_CLEARANCE_M = 4.5;
/** A rail's collider stands within this of where the rail is drawn. */
const RAIL_MATCH_M = 1.2;

export interface LevelGeometryAudit {
  maxGradePct: number;
  steepEdges: Array<{ ax: number; az: number; bx: number; bz: number; gradePct: number }>;
  clearanceConflicts: Array<{ x: number; z: number; gapM: number }>;
  overlappingDecks: Array<{ x: number; z: number; distanceM: number }>;
  missingRailColliders: number;
  interiorDeadEnds: Array<{ x: number; z: number; y: number }>;
}

/**
 * Comprehensive geometric audit of a baked city:
 * - Steep ramps (> 12 %)
 * - Insufficient vertical clearance (< 4.5 m) at crossing roads
 * - Non-parallel overlapping coplanar deck segments
 * - Missing physical rail colliders for the drawn side rails (`looks.deckSideRails`)
 * - Interior dead-end streets (excluding perimeter exits/stubs)
 */
export function auditLevelGeometry(bake: CityBake, halfExtent: number): LevelGeometryAudit {
  const looks = looksOf(bake);
  const gNodes = bake.roadGraph.nodes;
  const gEdges = bake.roadGraph.edges ?? [];
  const steepEdges: LevelGeometryAudit['steepEdges'] = [];
  let maxGradePct = 0;

  for (const e of gEdges) {
    const a = gNodes[e.a];
    const b = gNodes[e.b];
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    if (d < 0.5) continue;
    const pct = (Math.abs(nodeY(b) - nodeY(a)) / d) * 100;
    if (pct > maxGradePct) maxGradePct = pct;
    if (pct > MAX_ROAD_GRADE_PCT + 0.05) {
      steepEdges.push({
        ax: Math.round(a.x),
        az: Math.round(a.z),
        bx: Math.round(b.x),
        bz: Math.round(b.z),
        gradePct: Math.round(pct * 10) / 10,
      });
    }
  }

  const boundsOf = (e: (typeof gEdges)[number]) => lineBounds(gNodes[e.a].x, gNodes[e.a].z, gNodes[e.b].x, gNodes[e.b].z);
  const edgeIndex = new PlaceIndex(gEdges, boundsOf);
  const clearanceConflicts: LevelGeometryAudit['clearanceConflicts'] = [];
  // Every raised road against every road it may cross, on the ground or not, wherever each stands in the list.
  const compared = new Set<(typeof gEdges)[number]>();
  for (const e1 of gEdges) {
    const a1 = gNodes[e1.a];
    const b1 = gNodes[e1.b];
    if (nodeY(a1) === 0 && nodeY(b1) === 0) continue;
    compared.add(e1);
    for (const e2 of edgeIndex.near(boundsOf(e1))) {
      if (compared.has(e2)) continue;
      if (e1.a === e2.a || e1.a === e2.b || e1.b === e2.a || e1.b === e2.b) continue;
      const a2 = gNodes[e2.a];
      const b2 = gNodes[e2.b];
      if (Math.min(a1.x, b1.x) > Math.max(a2.x, b2.x) || Math.max(a1.x, b1.x) < Math.min(a2.x, b2.x)) continue;
      if (Math.min(a1.z, b1.z) > Math.max(a2.z, b2.z) || Math.max(a1.z, b1.z) < Math.min(a2.z, b2.z)) continue;
      const rx = b1.x - a1.x;
      const rz = b1.z - a1.z;
      const sx = b2.x - a2.x;
      const sz = b2.z - a2.z;
      const den = rx * sz - rz * sx;
      if (Math.abs(den) < 1e-6) continue;
      const t = ((a2.x - a1.x) * sz - (a2.z - a1.z) * sx) / den;
      const u = ((a2.x - a1.x) * rz - (a2.z - a1.z) * rx) / den;
      if (t <= 0.02 || t >= 0.98 || u <= 0.02 || u >= 0.98) continue;
      const y1 = nodeY(a1) + (nodeY(b1) - nodeY(a1)) * t;
      const y2 = nodeY(a2) + (nodeY(b2) - nodeY(a2)) * u;
      const gap = Math.abs(y1 - y2);
      if (gap < MIN_CROSSING_CLEARANCE_M) {
        clearanceConflicts.push({
          x: Math.round(a1.x + rx * t),
          z: Math.round(a1.z + rz * t),
          gapM: Math.round(gap * 10) / 10,
        });
      }
    }
  }

  // Overlapping non-adjacent, non-parallel coplanar decks (excludes side-by-side dual carriageways).
  const overlappingDecks: LevelGeometryAudit['overlappingDecks'] = [];
  const decks = bake.deckEdges;
  // Only decks whose middles are less than a half width apart are of interest.
  const middleOf = (e: (typeof decks)[number], pad = 0) => {
    const x = (gNodes[e.a].x + gNodes[e.b].x) * 0.5;
    const z = (gNodes[e.a].z + gNodes[e.b].z) * 0.5;
    return lineBounds(x, z, x, z, pad);
  };
  const deckIndex = new PlaceIndex(decks, (e) => middleOf(e));
  for (let i = 0; i < decks.length; i++) {
    const e1 = decks[i];
    const a1 = gNodes[e1.a];
    const b1 = gNodes[e1.b];
    const dx1 = b1.x - a1.x;
    const dz1 = b1.z - a1.z;
    const len1 = Math.hypot(dx1, dz1) || 1;
    const m1x = (a1.x + b1.x) * 0.5;
    const m1z = (a1.z + b1.z) * 0.5;
    const m1y = (nodeY(a1) + nodeY(b1)) * 0.5;
    for (const e2 of deckIndex.near(middleOf(e1, e1.halfWidth), i)) {
      if (e1.a === e2.a || e1.a === e2.b || e1.b === e2.a || e1.b === e2.b) continue;
      const a2 = gNodes[e2.a];
      const b2 = gNodes[e2.b];
      const m2y = (nodeY(a2) + nodeY(b2)) * 0.5;
      if (Math.abs(m1y - m2y) > 0.6) continue;
      const dx2 = b2.x - a2.x;
      const dz2 = b2.z - a2.z;
      const len2 = Math.hypot(dx2, dz2) || 1;
      const align = Math.abs((dx1 * dx2 + dz1 * dz2) / (len1 * len2));
      const d = Math.hypot(m1x - (a2.x + b2.x) * 0.5, m1z - (a2.z + b2.z) * 0.5);
      // Parallel dual carriageways separated by >= 0.45 * min(halfWidth) are intentional.
      if (align > 0.9 && d >= Math.min(e1.halfWidth, e2.halfWidth) * 0.45) continue;
      if (d < Math.min(e1.halfWidth, e2.halfWidth) * 0.45) {
        overlappingDecks.push({ x: Math.round(m1x), z: Math.round(m1z), distanceM: Math.round(d * 10) / 10 });
      }
    }
  }

  // Rail parity check against solid box colliders in `bake.walls.list()`.
  const centreOf = (c: { min: { x: number; z: number }; max: { x: number; z: number } }) => ({ x: (c.min.x + c.max.x) * 0.5, z: (c.min.z + c.max.z) * 0.5 });
  const boxes = new PlaceIndex(
    bake.walls.list().filter((c) => c.kind === 'box'),
    (c) => lineBounds(centreOf(c).x, centreOf(c).z, centreOf(c).x, centreOf(c).z),
  );
  let missingRailColliders = 0;
  for (const e of decks) {
    const [a, b] = [gNodes[e.a], gNodes[e.b]];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const ribbon = looks.deckRibbons.get(e);
    if (!ribbon) continue;
    const spans = looks.deckSideRails.get(e) ?? [];
    for (const s of spans) {
      if (!s.left && !s.right) continue;
      const tMid = (s.t0 + s.t1) * 0.5;
      const my = s.baseY + 0.4;
      const hasAt = (x: number, z: number) =>
        boxes.near(lineBounds(x, z, x, z, RAIL_MATCH_M)).some((c) => {
          const at = centreOf(c);
          return Math.hypot(at.x - x, at.z - z) < RAIL_MATCH_M && c.max.y >= my && c.min.y <= s.baseY + 0.5;
        });
      for (const side of [-1, 1] as const) {
        const at = ribbonPoint(ribbon, side, tMid, RAIL_VIS_W * 0.5);
        if ((side < 0 ? s.left : s.right) && !hasAt(at.x, at.z)) missingRailColliders++;
      }
    }
  }

  const stubSet = new Set([
    ...bake.groundBoundaryStubs.map((s) => s.node),
    ...bake.elevatedEdgeExits.map((s) => s.node),
  ]);
  const interiorDeadEnds = gNodes
    .filter((n) => n.neighbors.length === 1 && !stubSet.has(n.id) && Math.max(Math.abs(n.x), Math.abs(n.z)) < halfExtent - 30)
    .map((n) => ({ x: Math.round(n.x), z: Math.round(n.z), y: Math.round(nodeY(n) * 10) / 10 }));

  return {
    maxGradePct: Math.round(maxGradePct * 10) / 10,
    steepEdges,
    clearanceConflicts,
    overlappingDecks,
    missingRailColliders,
    interiorDeadEnds,
  };
}

/** A mission's error as its own form shows it: `…: missions[4].steps[0]: a clash` reads `Step 1: a clash`. */
export function missionFault(error: string): string {
  const [, step, rest] = /: missions\[\d+\](?:\.steps\[(\d+)\])?[.:]?\s*(.*)$/s.exec(error) ?? [undefined, undefined, error];
  return step === undefined ? rest : `Step ${Number(step) + 1}: ${rest}`;
}

/** What a validation error points at: `…: entities[4].prefab: …` → entity 4. */
export function errorTarget(error: string): { entity?: number; mission?: number } {
  const e = /: entities\[(\d+)\]/.exec(error);
  if (e) return { entity: Number(e[1]) };
  const m = /: missions\[(\d+)\]/.exec(error);
  if (m) return { mission: Number(m[1]) };
  return {};
}

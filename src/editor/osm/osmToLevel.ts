import { smoothVerticalTransitions } from '@metro/sim/game/roadNetwork';
import type { LevelDoc } from '../levelEdits';
import { chainLines, clipPolygon, clipPolygonOutside, clipPolyline, clipPolylineOutside, fitBox, P2, P3, polygonArea, segmentToRect, simplify } from './geometry';
import { setBuildingsBack } from '../buildingSetback';
import { separateRoads } from '../roadOverlaps';
import { LatLon, OsmData, OsmWay, Tags } from './osmData';

/*
 * OpenStreetMap to a level: the roads (raised where OSM says bridge, with
 * ramps down to the streets they join), water (lakes, rivers, the sea up to
 * its coastline), parks and plazas, and every building as a box of our own
 * prefabs turned to fit its footprint. Names, brands and shop signs are not
 * carried over. The map data is © OpenStreetMap contributors (ODbL): the
 * level keeps that credit in `attribution` and the game shows it.
 */

export const OSM_ATTRIBUTION = 'Map data © OpenStreetMap contributors, ODbL (openstreetmap.org/copyright)';

export interface OsmImportOptions {
  id: string;
  name: string;
  theme?: string;
  /** Centre of the map (degrees); the middle of the data's bounds when left out. */
  centerLat?: number;
  centerLon?: number;
  /** Half the map's width, metres. */
  halfExtent: number;
  /** At most this many buildings, the largest first (each is a draw and a collider). */
  maxBuildings?: number;
  /** Leave out buildings wholly inside this half extent: they are on the map being expanded and would use up `maxBuildings`. */
  mappedHalfExtent?: number;
}

export interface OsmDiagnostics {
  /** Final road segments steeper than MAX_RAMP_SLOPE (12 %). */
  steepSegments: number;
  /** Steepest final road grade (%). */
  maxSlopePct: number;
  /** Remaining 2D crossings with vertical gap between 0.3 m and 4.5 m where the upper road is >= 4.5 m. */
  clearanceConflicts: number;
  /** Unlocked ramp/approach nodes adjusted to smooth grades into neighbouring anchors. */
  clampedNodes: number;
  /** Buildings skipped due to size, map bounds, road overlap, or maxBuildings cap. */
  droppedBuildings: number;
}

export interface OsmImportReport {
  roads: number;
  raisedRoads: number;
  water: number;
  parks: number;
  plazas: number;
  buildings: number;
  /** Buildings left out: too small, over a road as we draw it, with no room beside the sidewalk, or past `maxBuildings`. */
  buildingsSkipped: number;
  diagnostics: OsmDiagnostics;
}

export interface OsmMergeDiff {
  addedRoads: number;
  skippedRoads: number;
  addedWater: number;
  addedParks: number;
  addedPlazas: number;
  skippedAreas: number;
  addedBuildings: number;
  skippedBuildings: number;
  oldHalfExtent: number;
  newHalfExtent: number;
}

/** Highways we drive on, with their width (m) and kind. Footways, cycleways, tracks and the like are left out. */
const ROAD_CLASSES: Record<string, { widthM: number; kind: 'street' | 'local' | 'freeway' }> = {
  motorway: { widthM: 16, kind: 'freeway' },
  motorway_link: { widthM: 8, kind: 'freeway' },
  trunk: { widthM: 18, kind: 'street' },
  trunk_link: { widthM: 8, kind: 'freeway' },
  primary: { widthM: 18, kind: 'street' },
  primary_link: { widthM: 8, kind: 'street' },
  secondary: { widthM: 16, kind: 'street' },
  secondary_link: { widthM: 8, kind: 'street' },
  tertiary: { widthM: 14, kind: 'street' },
  tertiary_link: { widthM: 8, kind: 'street' },
  residential: { widthM: 10, kind: 'local' },
  unclassified: { widthM: 10, kind: 'local' },
  living_street: { widthM: 8, kind: 'local' },
};

/** Height of a bridge per OSM `layer` (one layer up is a deck this high). */
const LAYER_HEIGHT_M = 7;
/** Ramps onto a bridge climb at most this (8 %). */
const RAMP_SLOPE = 0.08;
/** Maximum allowed grade during slope clamping & diagnostics (12 %). */
export const MAX_RAMP_SLOPE = 0.12;
/** Minimum vertical clearance expected between crossing decks (m). */
const MIN_DECK_CLEARANCE_M = 4.5;
/** Roads stay this far inside the map edge. */
const EDGE_MARGIN_M = 12;
const LANE_M = 3.5;
const STOREY_M = 3.5;

const GRASS = new Set(['park', 'garden', 'pitch', 'golf_course', 'recreation_ground', 'grass', 'meadow', 'village_green', 'cemetery', 'dog_park', 'playground']);
const WATER_LANDUSE = new Set(['reservoir', 'basin']);

/** Which way traffic runs along a road: 1 as its points go, -1 against them, 0 both ways. */
function oneWayDirection(tags: Tags): 1 | -1 | 0 {
  const v = tags.oneway;
  if (v === 'yes' || v === '1' || v === 'true') return 1;
  if (v === '-1' || v === 'reverse') return -1;
  if (v !== undefined) return 0;
  // Motorways, their ramps and roundabouts are one-way unless tagged otherwise.
  const implied = tags.highway === 'motorway' || tags.highway === 'motorway_link' || tags.junction === 'roundabout' || tags.junction === 'circular';
  return implied ? 1 : 0;
}

/** Streets named after a venue or a business, and lanes of a road that are no street of their own: they go without a name. */
const LEFT_OUT = /\bL\. ?A\. Live\b|\bMerchandise Mart\b|\b(Express ?Lanes|Bus Lane)$/i;

/** The name of a street: the street's own, or a freeway's number. Nothing else on the map gives a name. */
export function streetNameOf(tags: Tags): string | undefined {
  const name = (tags.name ?? (tags.highway === 'motorway' ? tags.ref : undefined))?.split(';')[0].trim();
  return name && name.length <= 60 && !LEFT_OUT.test(name) ? name : undefined;
}

/** What a road on the map becomes in a level; null for one that is left out. */
export function roadOf(tags: Tags): { widthM: number; kind: 'street' | 'local' | 'freeway'; oneWay: 1 | -1 | 0 } | null {
  const cls = ROAD_CLASSES[tags.highway ?? ''];
  if (!cls || tags.area === 'yes' || isTunnel(tags)) return null;
  const lanes = Number.parseFloat(tags.lanes ?? '');
  const widthM = Number.isFinite(lanes) && lanes > 0 ? Math.max(cls.widthM * 0.6, Math.min(32, lanes * LANE_M + 2)) : cls.widthM;
  return { widthM: Math.round(widthM), kind: cls.kind, oneWay: oneWayDirection(tags) };
}

/** The same road with its points in the opposite order. */
function reversedWay(w: OsmWay): OsmWay {
  return {
    ...w,
    coords: [...w.coords].reverse(),
    ...(w.nodeIds ? { nodeIds: [...w.nodeIds].reverse() } : {}),
    ...(w.nodeEles ? { nodeEles: [...w.nodeEles].reverse() } : {}),
  };
}

export function osmToLevel(data: OsmData, opts: OsmImportOptions): { level: LevelDoc; report: OsmImportReport } {
  const h = opts.halfExtent;
  const b = data.bounds;
  const all = [...data.ways.flatMap((w) => w.coords), ...data.relations.flatMap((r) => r.ways.flatMap((w) => w.coords))];
  const lat0 = opts.centerLat ?? (b ? (b.minLat + b.maxLat) / 2 : mean(all.map((c) => c[0])));
  const lon0 = opts.centerLon ?? (b ? (b.minLon + b.maxLon) / 2 : mean(all.map((c) => c[1])));
  // Equirectangular about the centre: x east, z south (north is up on the map, -z).
  const mPerLon = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const mPerLat = 110_574;
  const project = ([lat, lon]: LatLon): P2 => [(lon - lon0) * mPerLon, -(lat - lat0) * mPerLat];
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const report: OsmImportReport = {
    roads: 0,
    raisedRoads: 0,
    water: 0,
    parks: 0,
    plazas: 0,
    buildings: 0,
    buildingsSkipped: 0,
    diagnostics: { steepSegments: 0, maxSlopePct: 0, clearanceConflicts: 0, clampedNodes: 0, droppedBuildings: 0 },
  };

  // --- Roads ---
  interface RoadWay {
    pts: P2[];
    widthM: number;
    kind: 'street' | 'local' | 'freeway';
    oneWay: boolean;
    name: string | undefined;
    layer: number;
    deck: number;
    nodeIds?: number[];
    nodeEles?: Array<number | undefined>;
    wayEle?: number;
  }
  const roadWays: RoadWay[] = [];
  const groundEles: number[] = [];
  for (const way of data.ways) {
    const road = roadOf(way.tags);
    if (!road || way.coords.length < 2) continue;
    const { widthM, kind, oneWay } = road;
    const w = oneWay < 0 ? reversedWay(way) : way;
    const rawLayer = Number.parseInt(w.tags.layer ?? '', 10);
    const hasPosLayer = Number.isFinite(rawLayer) && rawLayer > 0;
    const bridge = isBridge(w.tags) || w.tags.man_made === 'bridge' || w.tags.bridge === 'viaduct';
    const embankment = w.tags.embankment !== undefined && w.tags.embankment !== 'no';
    const layer = hasPosLayer ? Math.min(3, rawLayer) : bridge ? 1 : 0;
    const deck = layer > 0 ? LAYER_HEIGHT_M * layer : embankment ? LAYER_HEIGHT_M * 0.5 : 0;
    const wayEle = parseEleNum(w.tags.ele);
    if (layer === 0 && !bridge && !embankment) {
      if (w.nodeEles) {
        for (const el of w.nodeEles) if (el !== undefined) groundEles.push(el);
      } else if (wayEle !== undefined) {
        groundEles.push(wayEle);
      }
    }
    const projected = w.coords.map(project);
    const interpolatedEles = w.nodeEles ? interpolateNodeEles(projected, w.nodeEles) : undefined;
    roadWays.push({
      pts: projected,
      widthM,
      kind,
      oneWay: oneWay !== 0,
      name: streetNameOf(w.tags),
      layer,
      deck,
      nodeIds: w.nodeIds,
      nodeEles: interpolatedEles,
      wayEle,
    });
  }
  const hasGroundEle = groundEles.length > 0;
  groundEles.sort((a, b2) => a - b2);
  const baseEle = hasGroundEle ? groundEles[Math.floor(groundEles.length / 2)] : 0;

  // Real OSM exports share nodeIds across connected ways (so overpasses never collide with cross-streets below).
  // Synthetic/Overpass `out geom` data may lack shared nodeIds; keep interior layer=0 vertices isolated from elevated layers.
  const nodeRefCounts = new Map<number, number>();
  for (const r of roadWays) {
    if (!r.nodeIds) continue;
    for (const id of new Set(r.nodeIds)) nodeRefCounts.set(id, (nodeRefCounts.get(id) ?? 0) + 1);
  }
  let sharedNodeIds = 0;
  for (const c of nodeRefCounts.values()) if (c > 1) sharedNodeIds++;
  const useSharedNodeIds = sharedNodeIds > 0;

  const coordKey = (p: P2) => `${Math.round(p[0] * 10)},${Math.round(p[1] * 10)}`;
  const elevatedEnds = new Set<string>();
  if (!useSharedNodeIds) {
    for (const r of roadWays) {
      if (r.layer > 0 && r.pts.length >= 2) {
        elevatedEnds.add(coordKey(r.pts[0]));
        elevatedEnds.add(coordKey(r.pts[r.pts.length - 1]));
      }
    }
  }
  const keyFor = (r: RoadWay, i: number): string => {
    if (useSharedNodeIds && r.nodeIds?.[i] !== undefined) return `id:${r.nodeIds[i]}`;
    const ck = coordKey(r.pts[i]);
    const isEnd = i === 0 || i === r.pts.length - 1;
    if (r.layer > 0) return isEnd ? ck : `L${r.layer}:${ck}`;
    return isEnd && elevatedEnds.has(ck) ? ck : `L0:${ck}`;
  };

  // Heights: deck height from OSM layer / bridge / embankment / ele, then smooth ramps down at RAMP_SLOPE.
  const height = new Map<string, number>();
  const locked = new Map<string, number>();
  const links = new Map<string, Array<{ to: string; d: number }>>();
  const keyPos = new Map<string, P2>();
  const elevatedSpans: Array<{ a: P2; b: P2; y: number }> = [];

  for (const r of roadWays) {
    if (r.deck >= 5) {
      for (let i = 1; i < r.pts.length; i++) elevatedSpans.push({ a: r.pts[i - 1], b: r.pts[i], y: r.deck });
    }
    for (let i = 0; i < r.pts.length; i++) {
      const k = keyFor(r, i);
      keyPos.set(k, r.pts[i]);
      const rawEle = r.nodeEles?.[i] ?? r.wayEle;
      let hNode = r.deck;
      if (rawEle !== undefined) {
        if (hasGroundEle) {
          const rel = rawEle - baseEle;
          if (rel >= 1.5) hNode = Math.min(28, rel);
        } else if (rawEle >= 1.5 && rawEle <= 28) {
          hNode = rawEle;
        }
      }
      if (hNode > 0) {
        height.set(k, Math.max(height.get(k) ?? 0, hNode));
        if (r.layer > 0 || hNode >= 1.5) locked.set(k, Math.max(locked.get(k) ?? 0, hNode));
      }
      if (i > 0) {
        const j = keyFor(r, i - 1);
        const d = Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]);
        if (k !== j) {
          (links.get(k) ?? links.set(k, []).get(k)!).push({ to: j, d });
          (links.get(j) ?? links.set(j, []).get(j)!).push({ to: k, d });
        }
      }
    }
  }

  const wouldClipUnderDeck = (fromK: string, toK: string, yFrom: number, yTo: number): boolean => {
    if (yTo <= 0.3 || elevatedSpans.length === 0) return false;
    const pA = keyPos.get(fromK);
    const pB = keyPos.get(toK);
    if (!pA || !pB) return false;
    for (const sp of elevatedSpans) {
      if (Math.min(pA[0], pB[0]) > Math.max(sp.a[0], sp.b[0]) + 4 || Math.max(pA[0], pB[0]) < Math.min(sp.a[0], sp.b[0]) - 4) continue;
      if (Math.min(pA[1], pB[1]) > Math.max(sp.a[1], sp.b[1]) + 4 || Math.max(pA[1], pB[1]) < Math.min(sp.a[1], sp.b[1]) - 4) continue;
      const t = segmentCross2D(pA, pB, sp.a, sp.b);
      if (t !== null) {
        const yAtCross = yFrom + (yTo - yFrom) * t;
        if (Math.abs(sp.y - yAtCross) < 4.8) return true;
      }
    }
    return false;
  };

  // Highest first: propagate ramps while keeping clear of crossing overpasses.
  const queue = [...height.entries()].sort((a, b2) => b2[1] - a[1]);
  while (queue.length) {
    const [k, y] = queue.shift()!;
    if ((height.get(k) ?? 0) > y) continue;
    for (const { to, d } of links.get(k) ?? []) {
      const next = y - d * RAMP_SLOPE;
      if (next > (height.get(to) ?? 0) + 0.05 && next >= 0.3) {
        if (!locked.has(to) && wouldClipUnderDeck(k, to, y, next)) continue;
        height.set(to, next);
        insertSorted(queue, [to, next]);
      }
    }
  }

  // Anti-sag pass: prevent degree-2 spans between two raised bridge anchors from dipping into cross-streets below.
  for (const r of roadWays) {
    const ks = r.pts.map((_, i) => keyFor(r, i));
    let start = 0;
    while (start < ks.length - 1) {
      const hs = height.get(ks[start]) ?? 0;
      if (hs < 3) {
        start++;
        continue;
      }
      let end = start + 1;
      let dist = Math.hypot(r.pts[end][0] - r.pts[start][0], r.pts[end][1] - r.pts[start][1]);
      while (end < ks.length - 1 && (links.get(ks[end])?.length ?? 0) <= 2 && (height.get(ks[end]) ?? 0) < Math.min(hs, 6.5) && dist < 280) {
        end++;
        dist += Math.hypot(r.pts[end][0] - r.pts[end - 1][0], r.pts[end][1] - r.pts[end - 1][1]);
      }
      const he = height.get(ks[end]) ?? 0;
      if (end > start + 1 && he >= 3 && dist <= 280) {
        let acc = 0;
        for (let i = start + 1; i < end; i++) {
          acc += Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]);
          const targetY = hs + ((he - hs) * acc) / (dist || 1);
          if (targetY > (height.get(ks[i]) ?? 0)) height.set(ks[i], targetY);
        }
      }
      start = end;
    }
  }

  // Slope-clamping pass: soften unlocked intermediate ramp vertices that drop faster than MAX_RAMP_SLOPE (12 %).
  let clampedNodes = 0;
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const [k, adj] of links) {
      if (locked.has(k)) continue;
      const cur = height.get(k) ?? 0;
      if (cur <= 0.3) continue;
      let maxAllowed = cur;
      for (const { to, d } of adj) {
        if (d < 0.5) continue;
        const ny = height.get(to) ?? 0;
        const cap = ny + d * MAX_RAMP_SLOPE;
        if (cap < maxAllowed) maxAllowed = cap;
      }
      if (maxAllowed < cur - 0.05) {
        height.set(k, maxAllowed < 0.3 ? 0 : maxAllowed);
        clampedNodes++;
        changed = true;
      }
    }
    if (!changed) break;
  }

  let paths: NonNullable<LevelDoc['roads']['paths']> = [];
  for (const r of roadWays) {
    const pts3: P3[] = r.pts.map((p, i) => {
      const y = height.get(keyFor(r, i)) ?? 0;
      return [p[0], p[1], y < 0.3 ? 0 : y];
    });
    for (const piece of clipPolyline(pts3, h - EDGE_MARGIN_M)) {
      const eased = smoothVerticalTransitions(simplify(piece, 1), 12);
      const pts = eased.map((p): [number, number] | [number, number, number] => (p[2] > 0 ? [r1(p[0]), r1(p[1]), r1(p[2])] : [r1(p[0]), r1(p[1])]));
      const clean = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
      if (clean.length < 2 || length(clean) < 4) continue;
      const path: (typeof paths)[number] = { points: clean };
      if (r.widthM !== 20) path.widthM = r.widthM;
      if (r.kind !== 'street') path.kind = r.kind;
      if (r.oneWay) path.oneWay = true;
      if (r.name) path.name = r.name;
      paths.push(path);
      report.roads++;
      if (clean.some((p) => (p[2] ?? 0) > 0)) report.raisedRoads++;
    }
  }

  // Cross-overpass clearance cleanup: if a ramp tail crosses under a higher deck with < 4.8 m clearance, keep the underpass at street level.
  for (let i = 0; i < paths.length; i++) {
    const pi = paths[i].points;
    for (let k = 1; k < pi.length; k++) {
      const a = pi[k - 1];
      const b = pi[k];
      for (let j = i + 1; j < paths.length; j++) {
        const pj = paths[j].points;
        for (let m = 1; m < pj.length; m++) {
          const c = pj[m - 1];
          const d = pj[m];
          if (Math.min(a[0], b[0]) > Math.max(c[0], d[0]) + 1 || Math.max(a[0], b[0]) < Math.min(c[0], d[0]) - 1) continue;
          if (Math.min(a[1], b[1]) > Math.max(c[1], d[1]) + 1 || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) - 1) continue;
          const hit = segmentCrossFraction(a, b, c, d);
          if (!hit) continue;
          const ya = (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * hit.t;
          const yc = (c[2] ?? 0) + ((d[2] ?? 0) - (c[2] ?? 0)) * hit.u;
          const gap = Math.abs(ya - yc);
          if (gap > 0.3 && gap < 4.8 && Math.max(ya, yc) >= 4.8) {
            if (ya < yc) {
              pi[k - 1] = [a[0], a[1]];
              pi[k] = [b[0], b[1]];
            } else {
              pj[m - 1] = [c[0], c[1]];
              pj[m] = [d[0], d[1]];
            }
            clampedNodes++;
          }
        }
      }
    }
  }

  // Any raised endpoint left dangling (e.g. clipped at the boundary or missing an OSM ramp)
  // slopes smoothly back to street level instead of ending in a sudden cliff.
  const endCounts = new Map<string, number>();
  const endKey = (p: readonly number[]) => `${Math.round(p[0] / 3)},${Math.round(p[1] / 3)},${Math.round((p[2] ?? 0) / 2)}`;
  for (const p of paths) {
    const pts = p.points;
    endCounts.set(endKey(pts[0]), (endCounts.get(endKey(pts[0])) ?? 0) + 1);
    endCounts.set(endKey(pts[pts.length - 1]), (endCounts.get(endKey(pts[pts.length - 1])) ?? 0) + 1);
  }
  const bound = h - EDGE_MARGIN_M;
  for (const p of paths) {
    const pts = p.points as Array<[number, number] | [number, number, number]>;
    const fixEnd = (idx: number, prevIdx: number, prepend: boolean) => {
      const end = pts[idx];
      const ey = end[2] ?? 0;
      if (ey <= 0.3 || (endCounts.get(endKey(end)) ?? 0) > 1) return;
      const prev = pts[prevIdx];
      const dx = end[0] - prev[0];
      const dz = end[1] - prev[1];
      const d = Math.hypot(dx, dz) || 1;
      const ux = dx / d;
      const uz = dz / d;
      const rampNeed = ey / RAMP_SLOPE;
      const tx = end[0] + ux * rampNeed;
      const tz = end[1] + uz * rampNeed;
      if (Math.abs(tx) <= bound && Math.abs(tz) <= bound) {
        if (prepend) pts.unshift([r1(tx), r1(tz)]);
        else pts.push([r1(tx), r1(tz)]);
      } else {
        const maxDistX = ux > 1e-6 ? (bound - end[0]) / ux : ux < -1e-6 ? (-bound - end[0]) / ux : Infinity;
        const maxDistZ = uz > 1e-6 ? (bound - end[1]) / uz : uz < -1e-6 ? (-bound - end[1]) / uz : Infinity;
        const maxDist = Math.min(maxDistX, maxDistZ);
        if (Number.isFinite(maxDist) && maxDist >= ey / 0.11) {
          const bx = r1(end[0] + ux * maxDist);
          const bz = r1(end[1] + uz * maxDist);
          if (prepend) pts.unshift([bx, bz]);
          else pts.push([bx, bz]);
        } else if (ey <= 3.0 && d >= 30 && (prev[2] ?? 0) <= ey) {
          // Gentle existing tail segment (<10%): safe to settle to ground.
          pts[idx] = [end[0], end[1]];
        } else if (Number.isFinite(maxDist) && maxDist > 2 && maxDist <= EDGE_MARGIN_M * 1.5 && ey > 3.0) {
          // Extend high viaduct flat to the clamped boundary so elevated edge exits bridge seamlessly to the perimeter wall.
          const bx = r1(end[0] + ux * maxDist);
          const bz = r1(end[1] + uz * maxDist);
          if (prepend) pts.unshift([bx, bz, r1(ey)]);
          else pts.push([bx, bz, r1(ey)]);
        }
      }
    };
    if (pts.length >= 2) {
      fixEnd(0, 1, true);
      fixEnd(pts.length - 1, pts.length - 2, false);
    }
  }

  // A width guessed from the lane count can reach over the carriageway next to it: narrow both to fit.
  paths = separateRoads(paths);

  // Final path diagnostics: steep segments, max grade, and remaining clearance conflicts.
  let steepSegments = 0;
  let maxSlope = 0;
  for (const p of paths) {
    const pts = p.points;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d < 1) continue;
      const slope = Math.abs((b[2] ?? 0) - (a[2] ?? 0)) / d;
      if (slope > maxSlope) maxSlope = slope;
      if (slope > MAX_RAMP_SLOPE + 1e-4) steepSegments++;
    }
  }
  let clearanceConflicts = 0;
  for (let i = 0; i < paths.length; i++) {
    const pi = paths[i].points;
    for (let k = 1; k < pi.length; k++) {
      const a = pi[k - 1];
      const b = pi[k];
      for (let j = i + 1; j < paths.length; j++) {
        const pj = paths[j].points;
        for (let m = 1; m < pj.length; m++) {
          const c = pj[m - 1];
          const d = pj[m];
          if (Math.min(a[0], b[0]) > Math.max(c[0], d[0]) + 1 || Math.max(a[0], b[0]) < Math.min(c[0], d[0]) - 1) continue;
          if (Math.min(a[1], b[1]) > Math.max(c[1], d[1]) + 1 || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) - 1) continue;
          const hit = segmentCrossFraction(a, b, c, d);
          if (!hit) continue;
          const ya = (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * hit.t;
          const yc = (c[2] ?? 0) + ((d[2] ?? 0) - (c[2] ?? 0)) * hit.u;
          const gap = Math.abs(ya - yc);
          if (gap > 0.3 && gap < MIN_DECK_CLEARANCE_M && Math.max(ya, yc) >= MIN_DECK_CLEARANCE_M) {
            clearanceConflicts++;
          }
        }
      }
    }
  }
  report.diagnostics.steepSegments = steepSegments;
  report.diagnostics.maxSlopePct = Math.round(maxSlope * 1000) / 10;
  report.diagnostics.clearanceConflicts = clearanceConflicts;
  report.diagnostics.clampedNodes = clampedNodes;

  const entities: NonNullable<LevelDoc['entities']> = [];
  const outline = (ring: readonly P2[], tol: number): Array<[number, number]> | null => {
    const clipped = clipPolygon(openRing(ring), h);
    if (clipped.length < 3) return null;
    const pts = simplify([...clipped, clipped[0]], tol).slice(0, -1).map((p): [number, number] => [r1(p[0]), r1(p[1])]);
    return pts.length >= 3 && Math.abs(polygonArea(pts)) > 4 ? pts : null;
  };

  // --- Water: lakes and riverbanks, river lines, the sea ---
  const areaRings = (coords: LatLon[][]): P2[][] =>
    coords.filter((c) => c.length >= 4).map((c) => c.map(project));
  for (const w of data.ways) {
    if (isWaterArea(w.tags) && isClosed(w.coords)) {
      for (const ring of areaRings([w.coords])) {
        const pts = outline(ring, 2);
        if (pts) entities.push({ kind: 'water', points: pts }), report.water++;
      }
    } else if (/^(river|canal)$/.test(w.tags.waterway ?? '') && !isTunnel(w.tags)) {
      const widthM = Number.parseFloat(w.tags.width ?? '') || (w.tags.waterway === 'river' ? 24 : 12);
      for (const piece of clipPolyline(w.coords.map(project), h)) {
        const line = simplify(piece, 2).map((p): [number, number] => [r1(p[0]), r1(p[1])]);
        if (line.length >= 2) entities.push({ kind: 'water', line, widthM }), report.water++;
      }
    }
  }
  for (const r of data.relations) {
    if (!isWaterArea(r.tags)) continue;
    for (const ring of chainLines(r.ways.filter((m) => m.role !== 'inner').map((m) => m.coords.map(project)))) {
      if (ring.length < 4) continue;
      const pts = outline(ring, 2);
      if (pts) entities.push({ kind: 'water', points: pts }), report.water++;
    }
  }
  for (const sea of seaFromCoastline(data.ways.filter((w) => w.tags.natural === 'coastline').map((w) => w.coords.map(project)), h)) {
    entities.push({ kind: 'water', points: sea.map((p): [number, number] => [r1(p[0]), r1(p[1])]) });
    report.water++;
  }

  // --- Parks and plazas ---
  const ground = (tags: Tags, ring: P2[]) => {
    const surface = groundSurface(tags);
    if (!surface) return;
    const pts = outline(ring, 1.5);
    if (!pts) return;
    entities.push({ kind: 'ground', surface, points: pts });
    if (surface === 'grass') report.parks++;
    else report.plazas++;
  };
  for (const w of data.ways) if (isClosed(w.coords) && !w.tags.building) ground(w.tags, w.coords.map(project));
  for (const r of data.relations) {
    if (!groundSurface(r.tags)) continue;
    for (const ring of chainLines(r.ways.filter((m) => m.role !== 'inner').map((m) => m.coords.map(project)))) if (ring.length >= 4) ground(r.tags, ring);
  }

  // --- Buildings: a box of our own fitted to each footprint ---
  const roadBands = paths.flatMap((p) =>
    p.points.slice(1).map((q, i) => ({ a: p.points[i], b: q, half: (p.widthM ?? 20) / 2, raised: Math.min(p.points[i][2] ?? 0, q[2] ?? 0) > 4 })),
  );
  const footprints: Array<{ ring: P2[]; tags: Tags }> = [];
  for (const w of data.ways) if (w.tags.building && w.tags.building !== 'no' && isClosed(w.coords)) footprints.push({ ring: w.coords.map(project), tags: w.tags });
  for (const r of data.relations) {
    if (!r.tags.building) continue;
    for (const ring of chainLines(r.ways.filter((m) => m.role === 'outer').map((m) => m.coords.map(project)))) if (ring.length >= 4) footprints.push({ ring, tags: r.tags });
  }
  const mapped = opts.mappedHalfExtent ?? 0;
  const boxes = footprints
    .map(({ ring, tags }) => ({ box: fitBox(openRing(ring)), tags, area: Math.abs(polygonArea(openRing(ring))) }))
    .filter((f) => f.box !== null && reaches(f.box, mapped))
    .sort((a2, b2) => b2.area - a2.area);
  const max = opts.maxBuildings ?? 1500;
  for (const { box, tags, area } of boxes) {
    const bx = box!;
    const half = Math.hypot(bx.w, bx.d) / 2;
    const tooSmall = area < 30 || bx.w < 4 || bx.d < 4;
    const off = Math.abs(bx.x) + half > h || Math.abs(bx.z) + half > h;
    if (tooSmall || off || report.buildings >= max || overRoad(bx, roadBands)) {
      report.buildingsSkipped++;
      continue;
    }
    const tall = buildingHeight(tags, area);
    // Our yaw turns local x toward -z; the box's width axis is at `angle` from +x toward +z.
    let yaw = -bx.angle;
    let w = bx.w;
    let d = bx.d;
    while (yaw > Math.PI / 2) yaw -= Math.PI;
    while (yaw <= -Math.PI / 2) yaw += Math.PI;
    if (yaw > Math.PI / 4 || yaw <= -Math.PI / 4) {
      // The same box a quarter turn back, sides swapped: yaw stays within ±45°.
      yaw += yaw > 0 ? -Math.PI / 2 : Math.PI / 2;
      [w, d] = [d, w];
    }
    const prefab = tall >= 45 ? 'glass_tower' : tall >= 18 ? 'limestone_tower' : 'brick_block';
    const e: NonNullable<LevelDoc['entities']>[number] = {
      kind: 'building',
      prefab,
      at: [r1(bx.x), 0, r1(bx.z)],
      size: [r1(w), Math.round(tall), r1(d)],
    };
    const yr = Math.round(yaw * 10000) / 10000;
    if (yr !== 0) (e as { yawRad?: number }).yawRad = yr;
    entities.push(e);
    report.buildings++;
  }

  // --- Where play starts: the street junction nearest the middle, facing along its road ---
  const start = startPose(paths);
  entities.push({ kind: 'marker', id: 'start', at: [start.x, 0, start.z], yawRad: start.yawRad, label: 'Start' });

  const streetKm = paths.reduce((s, p) => s + ((p.kind ?? 'street') === 'freeway' ? 0 : length(p.points)), 0) / 1000;
  const level: LevelDoc = {
    $schema: '../../schema/level.schema.json',
    format: 'metro-rush/level',
    version: 1,
    id: opts.id,
    name: opts.name,
    theme: opts.theme ?? 'metro-1999',
    attribution: OSM_ATTRIBUTION,
    bounds: { halfExtent: h },
    roads: { paths },
    entities,
    missions: [{ id: 'cruise', title: 'Cruise', subtitle: `Drive ${opts.name} freely.`, kind: 'cruise', start: 'start' }],
    population: {
      traffic: {
        count: Math.max(6, Math.min(40, Math.round(streetKm * 3))),
        pool: ['traffic_buggy_teal', 'traffic_kestrel_silver', 'traffic_buggy_rust', 'traffic_marquis_plum', 'traffic_bison_tan', 'traffic_bus_green', 'traffic_hauler_maroon'].map((prefab) => ({ prefab, weight: 1 })),
      },
      police: { count: 8, prefab: 'interceptor_gt' },
    },
  };
  const { dropped } = setBuildingsBack(level);
  report.buildings -= dropped;
  report.buildingsSkipped += dropped;
  report.diagnostics.droppedBuildings = report.buildingsSkipped;
  return { level, report };
}

/** Whether a box reaches past the square |x|, |z| <= h. */
function reaches(b: { x: number; z: number; w: number; d: number } | null, h: number): boolean {
  if (!b) return false;
  const half = Math.hypot(b.w, b.d) / 2;
  return Math.max(Math.abs(b.x), Math.abs(b.z)) + half > h;
}

export interface OsmMergeOptions {
  /**
   * Leave the area the level already covers as it is and only add what lies
   * outside it, so roads moved or taken out by hand do not come back. Has no
   * effect when the map does not grow.
   */
  keepInside?: boolean;
}

/**
 * Non-destructively merges newly fetched OSM geometry into an existing level:
 * - Strictly preserves all existing missions, markers, hand-placed props/ramps/barriers,
 *   population, theme, id, name, and existing entities.
 * - Appends only new roads, water/park/plaza areas, and buildings. A road the
 *   old edge cut off goes on from there; a lake or park it cut becomes whole.
 * - Expands bounds.halfExtent if needed and keeps ODbL attribution intact.
 */
export function mergeOsmLevel(base: LevelDoc, incoming: LevelDoc, opts: OsmMergeOptions = {}): { level: LevelDoc; diff: OsmMergeDiff } {
  const oldHalfExtent = base.bounds.halfExtent;
  const newHalfExtent = Math.max(oldHalfExtent, incoming.bounds.halfExtent);
  const grows = newHalfExtent > oldHalfExtent;
  const keepInside = grows && (opts.keepInside ?? false);
  const diff: OsmMergeDiff = {
    addedRoads: 0,
    skippedRoads: 0,
    addedWater: 0,
    addedParks: 0,
    addedPlazas: 0,
    skippedAreas: 0,
    addedBuildings: 0,
    skippedBuildings: 0,
    oldHalfExtent,
    newHalfExtent,
  };

  const basePaths = base.roads.paths ?? [];
  const added: RoadPath[] = [];
  const pieceOf: number[][][] = [];
  const pins = new Map<string, number>();
  for (const p of incoming.roads.paths ?? []) {
    if (basePaths.some((e) => sameRoadPath(e.points, p.points)) || added.some((e) => sameRoadPath(e.points, p.points))) {
      diff.skippedRoads++;
      continue;
    }
    const pieces = keepInside ? clipPolylineOutside<number[]>(p.points, oldHalfExtent - EDGE_MARGIN_M) : uncoveredParts(p.points, basePaths);
    let any = false;
    for (const piece of pieces) {
      if (length(piece) < MIN_PIECE_M) continue;
      const joined = joinRoadEnds(piece, basePaths, pins);
      pieceOf.push(joined);
      added.push({ ...p, points: roadPoints(joined) });
      any = true;
    }
    if (any) diff.addedRoads++;
    else diff.skippedRoads++;
  }
  easeFromPins(pieceOf, pins);
  added.forEach((p, i) => (p.points = roadPoints(pieceOf[i])));
  // Widths are only ever taken from the new roads.
  const separated = separateRoads([...basePaths, ...added]);
  const nextPaths = [...basePaths, ...separated.slice(basePaths.length)];

  const nextEntities = [...(base.entities ?? [])];
  const existingBuildings = nextEntities.filter((e) => e.kind === 'building');
  const newBuildings = new Set<LevelEntity>();
  const handPlaced = nextEntities.filter((e) => e.kind !== 'water' && e.kind !== 'ground' && e.kind !== 'building');
  const oldBands = basePaths.flatMap((p) =>
    p.points.slice(1).map((q, i) => ({ a: p.points[i], b: q, half: (p.widthM ?? 20) / 2, raised: Math.min(p.points[i][2] ?? 0, q[2] ?? 0) > 4 })),
  );

  for (const e of incoming.entities ?? []) {
    if (e.kind === 'marker') continue;
    if (e.kind === 'water' || e.kind === 'ground') {
      if (nextEntities.some((a) => sameAreaEntity(a, e))) {
        diff.skippedAreas++;
        continue;
      }
      const cut = grows ? nextEntities.findIndex((a) => isCutOff(a, e, oldHalfExtent)) : -1;
      if (cut >= 0) nextEntities[cut] = e;
      else {
        const parts = keepInside ? areaOutside(e, oldHalfExtent) : [e];
        if (parts.length === 0) {
          diff.skippedAreas++;
          continue;
        }
        nextEntities.push(...parts);
      }
      if (e.kind === 'water') diff.addedWater++;
      else if ('surface' in e && e.surface === 'grass') diff.addedParks++;
      else diff.addedPlazas++;
      continue;
    }
    if (e.kind === 'building') {
      const box = buildingBox(e);
      if ((keepInside && !reaches(box, oldHalfExtent)) || overlapsExistingBuildingOrEntity(e, existingBuildings, handPlaced) || (box !== null && overRoad(box, oldBands))) {
        diff.skippedBuildings++;
        continue;
      }
      nextEntities.push(e);
      existingBuildings.push(e);
      newBuildings.add(e);
      diff.addedBuildings++;
    }
  }

  const attribution = !base.attribution
    ? OSM_ATTRIBUTION
    : base.attribution.includes('OpenStreetMap')
      ? base.attribution
      : `${base.attribution} | ${OSM_ATTRIBUTION}`;

  const level: LevelDoc = {
    ...base,
    attribution,
    bounds: { ...base.bounds, halfExtent: newHalfExtent },
    roads: { ...base.roads, paths: nextPaths },
    entities: nextEntities,
  };
  const { dropped } = setBuildingsBack(level, (e) => newBuildings.has(e));
  diff.addedBuildings -= dropped;
  diff.skippedBuildings += dropped;
  return { level, diff };
}

type RoadPath = NonNullable<LevelDoc['roads']['paths']>[number];

/** Shorter bits of new road than this are left out. */
const MIN_PIECE_M = 8;
/** A new road this near the end of an old one, at nearly its height, goes on from it. */
const REJOIN_M = 6;
const REJOIN_HEIGHT_M = 4;
/** This near, it is the same road cut at the same place, whatever its height is now. */
const SAME_CUT_M = 1.5;
/** Incoming road this close along an old one is that road. */
const COVERED_M = 3;

/** Points as the level file has them: rounded, no height at street level, none twice. */
function roadPoints(pts: ReadonlyArray<readonly number[]>): RoadPath['points'] {
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const out = pts.map((p): [number, number] | [number, number, number] => ((p[2] ?? 0) >= 0.3 ? [r1(p[0]), r1(p[1]), r1(p[2])] : [r1(p[0]), r1(p[1])]));
  return out.filter((p, i) => i === 0 || p[0] !== out[i - 1][0] || p[1] !== out[i - 1][1]);
}

/** The stretches of an incoming road that no old road already runs along. */
function uncoveredParts(pts: ReadonlyArray<readonly number[]>, old: readonly RoadPath[]): number[][][] {
  const out: number[][][] = [];
  let cur: number[][] = [];
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  const box = [Math.min(...xs) - COVERED_M, Math.min(...zs) - COVERED_M, Math.max(...xs) + COVERED_M, Math.max(...zs) + COVERED_M];
  const near = old.filter((o) => o.points.some((_, i) => i > 0 && overlapsBox(o.points[i - 1], o.points[i], box)));
  if (near.length === 0) return [pts.map((p) => [...p])];
  const end = () => {
    if (cur.length >= 2) out.push(cur);
    cur = [];
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(len / 6));
    const at = (t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t];
    for (let k = 0; k < steps; k++) {
      const m = at((k + 0.5) / steps);
      const covered = near.some((o) =>
        o.points.some((v, j) => {
          if (j === 0) return false;
          const u = o.points[j - 1];
          const dx = v[0] - u[0];
          const dz = v[1] - u[1];
          const l = Math.hypot(dx, dz);
          if (l < 1e-3 || Math.abs((dx * (b[0] - a[0]) + dz * (b[1] - a[1])) / (l * (len || 1))) < 0.95) return false;
          const t = Math.max(0, Math.min(1, ((m[0] - u[0]) * dx + (m[1] - u[1]) * dz) / (l * l)));
          return Math.hypot(u[0] + dx * t - m[0], u[1] + dz * t - m[1]) <= COVERED_M && Math.abs((u[2] ?? 0) + ((v[2] ?? 0) - (u[2] ?? 0)) * t - m[2]) <= 2.5;
        }),
      );
      if (covered) end();
      else {
        if (cur.length === 0) cur.push(at(k / steps));
        if (k === steps - 1) cur.push([b[0], b[1], b[2] ?? 0]);
        else if (cur.length === 1) cur.push(at((k + 1) / steps));
        else if (cur[cur.length - 1][0] !== b[0]) cur[cur.length - 1] = at((k + 1) / steps);
      }
    }
  }
  end();
  return out;
}

const overlapsBox = (a: readonly number[], b: readonly number[], box: readonly number[]) =>
  Math.max(a[0], b[0]) >= box[0] && Math.min(a[0], b[0]) <= box[2] && Math.max(a[1], b[1]) >= box[1] && Math.min(a[1], b[1]) <= box[3];

/** Puts each end of a new road that stops by the end of an old one onto it, and notes the height it has to meet there. */
function joinRoadEnds(pts: ReadonlyArray<readonly number[]>, old: readonly RoadPath[], pins: Map<string, number>): number[][] {
  const out = pts.map((p) => [p[0], p[1], p[2] ?? 0]);
  for (const i of [0, out.length - 1]) {
    const e = out[i];
    let best: readonly number[] | null = null;
    let bestD = REJOIN_M;
    for (const o of old) {
      for (const q of [o.points[0], o.points[o.points.length - 1]]) {
        const d = Math.hypot(q[0] - e[0], q[1] - e[1]);
        if (d < bestD && (d < SAME_CUT_M || Math.abs((q[2] ?? 0) - e[2]) <= REJOIN_HEIGHT_M)) {
          best = q;
          bestD = d;
        }
      }
    }
    if (!best) continue;
    out[i] = [best[0], best[1], e[2]];
    pins.set(pointKey(out[i]), best[2] ?? 0);
  }
  return out;
}

const pointKey = (p: readonly number[]) => `${Math.round(p[0] * 10)},${Math.round(p[1] * 10)},${Math.round((p[2] ?? 0) * 2)}`;

/**
 * Brings the new roads to the heights they have to meet at the old edge
 * (`pins`) and lets them climb or fall to their own from there, no steeper
 * than `RAMP_SLOPE`, through as many joined roads as that takes. The old edge
 * often brought a bridge down to the ground.
 */
function easeFromPins(roads: number[][][], pins: Map<string, number>): void {
  const eased = new Map<string, number>();
  // Roads that end part way along another one: they follow its height.
  const raised = roads.filter((r) => r.some((p) => p[2] > 0));
  const rests: Array<{ end: string; a: number[]; b: number[]; t: number }> = [];
  for (const r of raised) {
    for (const e of [r[0], r[r.length - 1]]) {
      for (const o of raised) {
        if (o === r) continue;
        for (let i = 1; i < o.length; i++) {
          const [a, b] = [o[i - 1], o[i]];
          if (!overlapsBox(a, b, [e[0] - 1.5, e[1] - 1.5, e[0] + 1.5, e[1] + 1.5])) continue;
          const dx = b[0] - a[0];
          const dz = b[1] - a[1];
          const t = ((e[0] - a[0]) * dx + (e[1] - a[1]) * dz) / (dx * dx + dz * dz || 1);
          if (t <= 0.001 || t >= 0.999 || Math.hypot(a[0] + dx * t - e[0], a[1] + dz * t - e[1]) > 1.5 || Math.abs(a[2] + (b[2] - a[2]) * t - e[2]) > 1.5) continue;
          rests.push({ end: pointKey(e), a, b, t });
        }
      }
    }
  }
  const links = new Map<string, Array<{ to: string; d: number }>>();
  const own = new Map<string, number>();
  for (const r of roads) {
    r.forEach((p, i) => {
      const k = pointKey(p);
      own.set(k, p[2]);
      if (i === 0) return;
      const j = pointKey(r[i - 1]);
      const d = Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]);
      (links.get(k) ?? links.set(k, []).get(k)!).push({ to: j, d });
      (links.get(j) ?? links.set(j, []).get(j)!).push({ to: k, d });
    });
  }
  const heightOf = (k: string) => eased.get(k) ?? own.get(k) ?? 0;
  let sources = [...pins];
  for (let round = 0; round < 4 && sources.length; round++) {
    const queue = sources.filter(([k, y]) => own.has(k) && (round === 0 || Math.abs(heightOf(k) - y) > 0.3));
    for (const [k, y] of queue) eased.set(k, y);
    while (queue.length) {
      const [k] = queue.shift()!;
      const y = heightOf(k);
      for (const { to, d } of links.get(k) ?? []) {
        if (pins.has(to)) continue;
        const now = heightOf(to);
        const next = Math.max(y - d * RAMP_SLOPE, Math.min(y + d * RAMP_SLOPE, now));
        // Roads steep on their own stay so: only what easing made steeper moves on.
        if (Math.abs(next - now) < 0.05 || (!eased.has(k) && !eased.has(to))) continue;
        eased.set(to, next);
        if (Math.abs(next - (own.get(to) ?? 0)) > 0.05) queue.push([to, next]);
      }
    }
    sources = rests.flatMap(({ end, a, b, t }): Array<[string, number]> => {
      const y = heightOf(pointKey(a)) + (heightOf(pointKey(b)) - heightOf(pointKey(a))) * t;
      return pins.has(end) || Math.abs(heightOf(end) - y) <= 0.3 ? [] : [[end, y]];
    });
  }
  const done = roads.map((r) => r.map((p) => heightOf(pointKey(p))));
  roads.forEach((r, i) => r.forEach((p, k) => (p[2] = done[i][k])));
}

function buildingBox(e: LevelEntity): { x: number; z: number; w: number; d: number; angle: number } | null {
  if (!('at' in e) || !('size' in e) || !Array.isArray(e.size)) return null;
  return { x: e.at[0], z: e.at[2], w: e.size[0], d: e.size[2], angle: -(('yawRad' in e && e.yawRad) || 0) };
}

/** Whether `old` is the part of `whole` that the old map edge left. */
function isCutOff(old: LevelEntity, whole: LevelEntity, h: number): boolean {
  if (old.kind !== whole.kind) return false;
  if ('points' in whole && whole.points) {
    const inside = clipPolygon(whole.points as P2[], h);
    return inside.length >= 3 && whole.points.some((p) => Math.max(Math.abs(p[0]), Math.abs(p[1])) > h + 1) && sameAreaEntity(old, { ...whole, points: inside } as LevelEntity);
  }
  if ('line' in whole && whole.line) {
    const parts = clipPolyline(whole.line as P2[], h);
    return parts.length === 1 && whole.line.some((p) => Math.max(Math.abs(p[0]), Math.abs(p[1])) > h + 1) && sameAreaEntity(old, { ...whole, line: parts[0] } as LevelEntity);
  }
  return false;
}

/** The parts of a water or ground area outside the old map. */
function areaOutside(e: LevelEntity, h: number): LevelEntity[] {
  const r1 = (p: readonly number[]): [number, number] => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];
  if ('points' in e && e.points) {
    if (e.points.every((p) => Math.max(Math.abs(p[0]), Math.abs(p[1])) <= h)) return [];
    if (clipPolygon(e.points as P2[], h).length < 3) return [e];
    return clipPolygonOutside(e.points as P2[], h).map((points) => ({ ...e, points: points.map(r1) }) as LevelEntity);
  }
  if ('line' in e && e.line) return clipPolylineOutside(e.line as P2[], h).map((line) => ({ ...e, line: line.map(r1) }) as LevelEntity);
  return 'at' in e && e.at && Math.max(Math.abs(e.at[0]), Math.abs(e.at[2] ?? 0)) > h ? [e] : [];
}

function sameRoadPath(a: ReadonlyArray<readonly number[]>, b: ReadonlyArray<readonly number[]>): boolean {
  if (a.length < 2 || b.length < 2) return false;
  const close = (p: readonly number[], q: readonly number[]) =>
    Math.hypot(p[0] - q[0], p[1] - q[1]) <= 3 && Math.abs((p[2] ?? 0) - (q[2] ?? 0)) <= 2.5;
  const aMid = a[Math.floor(a.length / 2)];
  const bMid = b[Math.floor(b.length / 2)];
  const fwd = close(a[0], b[0]) && close(a[a.length - 1], b[b.length - 1]) && close(aMid, bMid);
  if (fwd) return true;
  return close(a[0], b[b.length - 1]) && close(a[a.length - 1], b[0]) && close(aMid, bMid);
}

type LevelEntity = NonNullable<LevelDoc['entities']>[number];

function sameAreaEntity(a: LevelEntity, b: LevelEntity): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'ground' && b.kind === 'ground' && a.surface !== b.surface) return false;
  if ('line' in a && 'line' in b && a.line && b.line) {
    return sameRoadPath(a.line, b.line);
  }
  if ('points' in a && 'points' in b && a.points && b.points) {
    const ca = ringCentroid(a.points);
    const cb = ringCentroid(b.points);
    const aa = Math.abs(polygonArea(a.points));
    const ab = Math.abs(polygonArea(b.points));
    if (Math.hypot(ca[0] - cb[0], ca[1] - cb[1]) > 8) return false;
    const ratio = aa > 0 && ab > 0 ? aa / ab : 0;
    return ratio >= 0.65 && ratio <= 1.55;
  }
  return false;
}

function ringCentroid(pts: ReadonlyArray<readonly number[]>): P2 {
  if (!pts.length) return [0, 0];
  let sx = 0;
  let sz = 0;
  for (const p of pts) {
    sx += p[0];
    sz += p[1];
  }
  return [sx / pts.length, sz / pts.length];
}

function overlapsExistingBuildingOrEntity(
  candidate: LevelEntity,
  buildings: readonly LevelEntity[],
  handPlaced: readonly LevelEntity[],
): boolean {
  if (!('at' in candidate) || !Array.isArray(candidate.at)) return false;
  const cx = candidate.at[0] ?? 0;
  const cz = candidate.at[2] ?? 0;
  const cSize = 'size' in candidate && Array.isArray(candidate.size) ? candidate.size : [8, 8, 8];
  const cRad = Math.hypot(cSize[0] ?? 8, cSize[2] ?? 8) * 0.5;
  for (const b of buildings) {
    if (!('at' in b) || !Array.isArray(b.at)) continue;
    if (Math.hypot(cx - (b.at[0] ?? 0), cz - (b.at[2] ?? 0)) <= 4) return true;
  }
  for (const e of handPlaced) {
    if (!('at' in e) || !Array.isArray(e.at)) continue;
    const eSize = 'size' in e && Array.isArray(e.size) ? e.size : [2, 2, 2];
    const eRad = Math.hypot(eSize[0] ?? 2, eSize[2] ?? 2) * 0.5;
    if (Math.hypot(cx - (e.at[0] ?? 0), cz - (e.at[2] ?? 0)) < cRad + eRad + 3) return true;
  }
  return false;
}

function interpolateNodeEles(pts: readonly P2[], raw: ReadonlyArray<number | undefined>): Array<number | undefined> {
  const out = [...raw];
  const known: number[] = [];
  for (let i = 0; i < out.length; i++) if (out[i] !== undefined) known.push(i);
  if (known.length < 2) return out;
  for (let k = 1; k < known.length; k++) {
    const i0 = known[k - 1];
    const i1 = known[k];
    if (i1 - i0 <= 1) continue;
    let total = 0;
    const cum: number[] = [0];
    for (let i = i0 + 1; i <= i1; i++) {
      total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      cum.push(total);
    }
    const e0 = out[i0]!;
    const e1 = out[i1]!;
    for (let i = i0 + 1; i < i1; i++) {
      const t = total > 0 ? cum[i - i0] / total : (i - i0) / (i1 - i0);
      out[i] = e0 + (e1 - e0) * t;
    }
  }
  return out;
}

function parseEleNum(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^\s*([+-]?\d+(?:\.\d+)?)/.exec(raw);
  if (!m) return undefined;
  const v = Number.parseFloat(m[1]);
  return Number.isFinite(v) ? v : undefined;
}

function segmentCrossFraction(
  p0: readonly number[],
  p1: readonly number[],
  q0: readonly number[],
  q1: readonly number[],
): { t: number; u: number } | null {
  const rx = p1[0] - p0[0];
  const rz = p1[1] - p0[1];
  const sx = q1[0] - q0[0];
  const sz = q1[1] - q0[1];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((q0[0] - p0[0]) * sz - (q0[1] - p0[1]) * sx) / den;
  const u = ((q0[0] - p0[0]) * rz - (q0[1] - p0[1]) * rx) / den;
  if (t <= 0.02 || t >= 0.98 || u <= 0.02 || u >= 0.98) return null;
  return { t, u };
}

function segmentCross2D(p0: P2, p1: P2, q0: P2, q1: P2): number | null {
  return segmentCrossFraction(p0, p1, q0, q1)?.t ?? null;
}

function mean(v: number[]): number {
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
}

function insertSorted(q: Array<[string, number]>, item: [string, number]): void {
  let i = 0;
  while (i < q.length && q[i][1] >= item[1]) i++;
  q.splice(i, 0, item);
}

function length(pts: ReadonlyArray<readonly number[]>): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

const isTunnel = (t: Tags) => (t.tunnel !== undefined && t.tunnel !== 'no') || (t.layer !== undefined && Number.parseInt(t.layer, 10) < 0) || t.location === 'underground';
const isBridge = (t: Tags) => t.bridge !== undefined && t.bridge !== 'no';
const isClosed = (c: readonly LatLon[]) => c.length >= 4 && c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1];

function openRing(ring: readonly P2[]): P2[] {
  const n = ring.length;
  return n > 1 && ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1] ? ring.slice(0, -1) : [...ring];
}

function isWaterArea(t: Tags): boolean {
  return t.natural === 'water' || t.waterway === 'riverbank' || WATER_LANDUSE.has(t.landuse ?? '');
}

function groundSurface(t: Tags): 'grass' | 'plaza' | null {
  if (GRASS.has(t.leisure ?? '') || GRASS.has(t.landuse ?? '')) return 'grass';
  if (t.amenity === 'parking' || t.place === 'square' || (t.highway === 'pedestrian' && t.area === 'yes')) return 'plaza';
  return null;
}

/** Metres tall: `height`, else storeys, else a guess from the footprint. */
function buildingHeight(t: Tags, area: number): number {
  const hm = Number.parseFloat(t.height ?? '');
  if (Number.isFinite(hm) && hm > 2) return Math.min(250, hm);
  const levels = Number.parseFloat(t['building:levels'] ?? '');
  if (Number.isFinite(levels) && levels > 0) return Math.min(250, levels * STOREY_M + 2);
  return area < 300 ? 8 : area < 1500 ? 14 : 22;
}

/** Whether the box stands on a ground road as we draw it (wider than OSM's centre lines suggest). */
function overRoad(bx: { x: number; z: number; w: number; d: number; angle: number }, roads: ReadonlyArray<{ a: readonly number[]; b: readonly number[]; half: number; raised: boolean }>): boolean {
  // In the box's own frame (its width along x): the whole footprint must stay off the road, as the editor checks it.
  const c = Math.cos(bx.angle);
  const s = Math.sin(bx.angle);
  const toLocal = (p: readonly number[]): P2 => {
    const dx = p[0] - bx.x;
    const dz = p[1] - bx.z;
    return [dx * c + dz * s, -dx * s + dz * c];
  };
  const hw = bx.w / 2;
  const hd = bx.d / 2;
  return roads.some((r) => !r.raised && segmentToRect(toLocal(r.a), toLocal(r.b), hw, hd) < r.half);
}

/** The point on a street-level road nearest the middle, facing along it. */
function startPose(paths: NonNullable<LevelDoc['roads']['paths']>): { x: number; z: number; yawRad: number } {
  let best = { x: 0, z: 0, yawRad: 0 };
  let bestD = Infinity;
  for (const p of paths) {
    if ((p.kind ?? 'street') === 'freeway') continue;
    for (let i = 1; i < p.points.length; i++) {
      const a = p.points[i - 1];
      const b = p.points[i];
      if ((a[2] ?? 0) > 0 || (b[2] ?? 0) > 0) continue;
      const lx = b[0] - a[0];
      const lz = b[1] - a[1];
      const len2 = lx * lx + lz * lz || 1;
      const t = Math.max(0, Math.min(1, (-a[0] * lx - a[1] * lz) / len2));
      const x = a[0] + lx * t;
      const z = a[1] + lz * t;
      const d = Math.hypot(x, z);
      if (d >= bestD) continue;
      bestD = d;
      // A marker faces (sin y, -cos y).
      best = { x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10, yawRad: Math.round(Math.atan2(lx, -lz) * 10000) / 10000 };
    }
  }
  return best;
}

/**
 * The sea, from coastline ways (land on their left, water on their right),
 * closed round the map's edge: each stretch that crosses the map is joined
 * to the next one along the edge, going round with the water on the right.
 */
export function seaFromCoastline(lines: ReadonlyArray<readonly P2[]>, h: number): P2[][] {
  const pieces = chainLines(lines, 0.5, true).flatMap((l) => clipPolyline(l.map((p): P2 => [p[0], p[1]]), h));
  // Only stretches that enter and leave through the edge can close round it.
  const onEdge = (p: P2) => Math.abs(Math.abs(p[0]) - h) < 0.01 || Math.abs(Math.abs(p[1]) - h) < 0.01;
  const open = pieces.filter((l) => onEdge(l[0]) && onEdge(l[l.length - 1]));
  if (open.length === 0) return [];
  // Distance round the edge: north side west to east, east side north to south, and so on (water on the right).
  const around = ([x, z]: P2): number => {
    if (Math.abs(z + h) < 0.01) return x + h;
    if (Math.abs(x - h) < 0.01) return 2 * h + (z + h);
    if (Math.abs(z - h) < 0.01) return 4 * h + (h - x);
    return 6 * h + (h - z);
  };
  const corners: Array<[number, P2]> = [
    [2 * h, [h, -h]],
    [4 * h, [h, h]],
    [6 * h, [-h, h]],
    [8 * h, [-h, -h]],
  ];
  const used = new Set<number>();
  const out: P2[][] = [];
  for (let first = 0; first < open.length; first++) {
    if (used.has(first)) continue;
    const ring: P2[] = [];
    let i = first;
    for (let guard = 0; guard <= open.length; guard++) {
      used.add(i);
      ring.push(...open[i]);
      const exit = around(open[i][open[i].length - 1]);
      // The next stretch entering after this exit, going round.
      let next = first;
      let gap = Infinity;
      open.forEach((l, j) => {
        if (used.has(j) && j !== first) return;
        const g = (around(l[0]) - exit + 8 * h) % (8 * h);
        if (g < gap) {
          gap = g;
          next = j;
        }
      });
      // The map's corners passed on the way there, in order.
      const passed = corners
        .map(([s, c]) => ({ c, g: (s - exit + 8 * h) % (8 * h) }))
        .filter(({ g }) => g > 0 && g < gap)
        .sort((a, b) => a.g - b.g);
      for (const { c } of passed) ring.push(c);
      if (next === first) break;
      i = next;
    }
    if (ring.length >= 3) out.push(ring);
  }
  return out;
}

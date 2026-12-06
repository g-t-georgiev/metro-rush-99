import type { LevelDoc } from '../levelEdits';
import { chainLines, clipPolygon, clipPolyline, distanceToSegment, fitBox, P2, P3, polygonArea, simplify } from './geometry';
import { LatLon, OsmData, Tags } from './osmData';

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
}

export interface OsmImportReport {
  roads: number;
  raisedRoads: number;
  water: number;
  parks: number;
  plazas: number;
  buildings: number;
  /** Buildings left out: too small, over a road as we draw it, or past `maxBuildings`. */
  buildingsSkipped: number;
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
/** Roads stay this far inside the map edge. */
const EDGE_MARGIN_M = 12;
const LANE_M = 3.5;
const STOREY_M = 3.5;

const GRASS = new Set(['park', 'garden', 'pitch', 'golf_course', 'recreation_ground', 'grass', 'meadow', 'village_green', 'cemetery', 'dog_park', 'playground']);
const WATER_LANDUSE = new Set(['reservoir', 'basin']);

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
  const report: OsmImportReport = { roads: 0, raisedRoads: 0, water: 0, parks: 0, plazas: 0, buildings: 0, buildingsSkipped: 0 };

  // --- Roads ---
  interface RoadWay {
    pts: P2[];
    widthM: number;
    kind: 'street' | 'local' | 'freeway';
    deck: number;
  }
  const roadWays: RoadWay[] = [];
  for (const w of data.ways) {
    const cls = ROAD_CLASSES[w.tags.highway ?? ''];
    if (!cls || w.coords.length < 2 || w.tags.area === 'yes' || isTunnel(w.tags)) continue;
    const lanes = Number.parseFloat(w.tags.lanes ?? '');
    const widthM = Number.isFinite(lanes) && lanes > 0 ? Math.max(cls.widthM * 0.6, Math.min(32, lanes * LANE_M + 2)) : cls.widthM;
    const deck = isBridge(w.tags) ? LAYER_HEIGHT_M * Math.max(1, Math.min(3, Number.parseInt(w.tags.layer ?? '1', 10) || 1)) : 0;
    roadWays.push({ pts: w.coords.map(project), widthM: Math.round(widthM), kind: cls.kind, deck });
  }
  // Heights: each bridge point at its deck, and from there down every road joined to it at RAMP_SLOPE.
  const key = (p: P2) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  const height = new Map<string, number>();
  const links = new Map<string, Array<{ to: string; d: number }>>();
  for (const r of roadWays) {
    for (let i = 0; i < r.pts.length; i++) {
      const k = key(r.pts[i]);
      if (r.deck > 0) height.set(k, Math.max(height.get(k) ?? 0, r.deck));
      if (i > 0) {
        const j = key(r.pts[i - 1]);
        const d = Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]);
        (links.get(k) ?? links.set(k, []).get(k)!).push({ to: j, d });
        (links.get(j) ?? links.set(j, []).get(j)!).push({ to: k, d });
      }
    }
  }
  // Highest first: a point takes the most any bridge asks of it.
  const queue = [...height.entries()].sort((a, b2) => b2[1] - a[1]);
  while (queue.length) {
    const [k, y] = queue.shift()!;
    if ((height.get(k) ?? 0) > y) continue;
    for (const { to, d } of links.get(k) ?? []) {
      const next = y - d * RAMP_SLOPE;
      if (next > (height.get(to) ?? 0) + 0.05) {
        height.set(to, next);
        insertSorted(queue, [to, next]);
      }
    }
  }
  const paths: NonNullable<LevelDoc['roads']['paths']> = [];
  for (const r of roadWays) {
    const pts3: P3[] = r.pts.map((p) => {
      const y = height.get(key(p)) ?? 0;
      return [p[0], p[1], y < 0.3 ? 0 : y];
    });
    for (const piece of clipPolyline(pts3, h - EDGE_MARGIN_M)) {
      const pts = simplify(piece, 1).map((p): [number, number] | [number, number, number] => (p[2] > 0 ? [r1(p[0]), r1(p[1]), r1(p[2])] : [r1(p[0]), r1(p[1])]));
      const clean = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
      if (clean.length < 2 || length(clean) < 4) continue;
      const path: (typeof paths)[number] = { points: clean };
      if (r.widthM !== 20) path.widthM = r.widthM;
      if (r.kind !== 'street') path.kind = r.kind;
      paths.push(path);
      report.roads++;
      if (clean.some((p) => (p[2] ?? 0) > 0)) report.raisedRoads++;
    }
  }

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
  const boxes = footprints
    .map(({ ring, tags }) => ({ box: fitBox(openRing(ring)), tags, area: Math.abs(polygonArea(openRing(ring))) }))
    .filter((f) => f.box !== null)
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
      police: { count: 3, prefab: 'interceptor_gt' },
    },
  };
  return { level, report };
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

/** Distance from segment a-b to the rectangle |x| ≤ hw, |z| ≤ hd (0 when they touch). */
function segmentToRect(a: P2, b: P2, hw: number, hd: number): number {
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

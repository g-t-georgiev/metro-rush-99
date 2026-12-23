/*
 * bun run scripts/levels/expandCity.ts <midtown|chicago> <folder with OpenStreetMap files>
 *
 * Takes a finished city from 2.2 km to 3.6 km a side: merges OpenStreetMap
 * data round it (the 2.2 km already there, with its missions, stays as it
 * is), repairs ramps and bridges, leaves out bits of road nothing leads to,
 * and lays walkers, crowds and new missions onto the new part. Run it on the
 * 2.2 km level (git history has it); an expanded one is refused. The files
 * are Overpass JSON or OSM XML, one or many tiles, as the editor fetches them.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ContentFormat, formatContentJson, Level, parseContent } from '@metro/content';
import { boxLocalPoint } from '@metro/sim/engine/physics';
import { bakeLevel, CityBake } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { planRoadRoute } from '@metro/sim/game/roadRoute';
import type { LevelDoc } from '../../src/editor/levelEdits';
import { levelWarnings } from '../../src/editor/levelWarnings';
import { polygonArea } from '../../src/editor/osm/geometry';
import { mergeOsmData } from '../../src/editor/osm/osmClient';
import { parseOsm } from '../../src/editor/osm/osmData';
import { mergeOsmLevel, osmToLevel } from '../../src/editor/osm/osmToLevel';
import { fixRoadHeights } from './roadHeights';

const OLD_HALF_M = 1100;
const NEW_HALF_M = 1800;
/** A checkpoint further than this from the spot asked for is not the place its label names. */
const MAX_SNAP_M = 90;
/** Specks of grass and paving smaller than this only cost drawing time. */
const MIN_GROUND_M2 = 120;

type Spot = [x: number, z: number, label: string];
interface MissionPlan {
  id: string;
  title: string;
  subtitle: string;
  kind: 'blitz' | 'checkpoint' | 'delivery';
  start: Spot;
  stops: Spot[];
  /** Pace the time limit allows, m/s along the road route. */
  paceMs: number;
}
interface CityPlan {
  lat: number;
  lon: number;
  maxBuildings: number;
  /** Short new roads left out, by a point on each: ramps that cannot be given a height that works. */
  drop: Array<[number, number]>;
  cruise: { id: string; subtitle: string };
  missions: MissionPlan[];
}

const PLANS: Record<string, CityPlan> = {
  chicago: {
    lat: 41.883,
    lon: -87.63,
    maxBuildings: 1300,
    drop: [[-1263.5, 20], [-1352.6, 430], [-1286, -363], [-1451, -426], [-1782, -1055.2], [-1520, -1343.3]],
    cruise: { id: 'chicago-cruise', subtitle: 'Explore 3.6 km of Chicago: the river bridges, the Lakefront, Grant Park, the West Side and the Near North.' },
    missions: [
      {
        id: 'chicago-lakefront-sprint',
        title: 'Lakefront Sprint',
        subtitle: 'From the museum lawns up the lakefront and over the river to the Near North vs 3 Rival Drivers.',
        kind: 'checkpoint',
        start: [890, 1700, 'Museum Lawns'],
        stops: [[1075, 1257, 'South Lakefront'], [1062, 510, 'Fountain Gate'], [469, -151, 'Randolph Street'], [473, -1055, 'North Michigan'], [145, -1660, 'Near North Finish']],
        paceMs: 16.5,
      },
      {
        id: 'chicago-near-north-blitz',
        title: 'Near North Blitz',
        subtitle: 'Beat the clock from the West Side across the North Branch to State Street.',
        kind: 'blitz',
        start: [-1460, -640, 'Halsted Street'],
        stops: [[-590, -1490, 'Chicago Avenue'], [160, -1200, 'State Street']],
        paceMs: 19,
      },
      {
        id: 'chicago-west-side-freight',
        title: 'West Side Freight',
        subtitle: 'Two drops on the West Side: Harrison Street, then Lake Street. Every knock cracks some of the load.',
        kind: 'delivery',
        start: [-1420, 1560, 'South Halsted Yard'],
        stops: [[-1000, 950, 'Harrison Street Drop'], [-1460, -295, 'Lake Street Drop']],
        paceMs: 11,
      },
    ],
  },
  midtown: {
    lat: 34.0466,
    lon: -118.2551,
    maxBuildings: 1300,
    drop: [[-1716.5, 794]],
    cruise: { id: 'cruise-free-roam', subtitle: 'Explore 3.6 km of Los Angeles: Downtown, Grand Park, Bunker Hill, the freeways and the districts round them.' },
    missions: [
      {
        id: 'checkpoint-east-side-dash',
        title: 'East Side Dash',
        subtitle: 'From the rail yards up Alameda and across to the Civic Center vs 3 Rival Drivers.',
        kind: 'checkpoint',
        start: [1520, 1560, 'Rail Yards'],
        stops: [[1180, 760, 'Central Avenue'], [1540, -330, 'Alameda Street'], [1060, -1008, 'Civic East'], [181, -1100, 'Figueroa Finish']],
        paceMs: 16.5,
      },
      {
        id: 'blitz-westlake-run',
        title: 'Westlake Run',
        subtitle: 'Beat the clock from the western hills down to the convention district.',
        kind: 'blitz',
        start: [-1690, -1133, 'Westlake'],
        stops: [[-1380, -560, 'Eighth Street'], [-900, 330, 'Convention District']],
        paceMs: 19,
      },
      {
        id: 'delivery-south-side-freight',
        title: 'South Side Freight',
        subtitle: 'Two drops across the south of town: Main Street, then Washington Boulevard. Every knock cracks some of the load.',
        kind: 'delivery',
        start: [1200, 1150, 'Central Avenue Depot'],
        stops: [[-150, 1300, 'Main Street Drop'], [-1300, 1450, 'Washington Boulevard Drop']],
        paceMs: 11,
      },
    ],
  },
};

const [cityId, folder] = process.argv.slice(2);
const plan = PLANS[cityId];
if (!plan || !folder) throw new Error('usage: expandCity.ts <midtown|chicago> <folder with OpenStreetMap files>');
const file = `content/levels/${cityId}/level.json`;
const base = JSON.parse(readFileSync(file, 'utf8')) as LevelDoc;
if (base.bounds.halfExtent !== OLD_HALF_M) throw new Error(`${file} is ${base.bounds.halfExtent * 2} m wide already: restore the 2.2 km level first`);

const r1 = (v: number) => Math.round(v * 10) / 10;
const outside = (x: number, z: number, by = 0) => Math.max(Math.abs(x), Math.abs(z)) > OLD_HALF_M + by;
const bakeOf = (doc: LevelDoc): CityBake => {
  const parsed = parseContent(doc, file, ContentFormat.Level);
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
  return bakeLevel(parsed.value as Level, GAME_CONTENT);
};

// --- The map ---------------------------------------------------------------
const data = mergeOsmData(readdirSync(folder).sort().map((f) => parseOsm(readFileSync(join(folder, f), 'utf8'))));
const { level: incoming } = osmToLevel(data, {
  id: base.id,
  name: base.name,
  halfExtent: NEW_HALF_M,
  centerLat: plan.lat,
  centerLon: plan.lon,
  maxBuildings: plan.maxBuildings,
  mappedHalfExtent: OLD_HALF_M,
});
const { level: merged, diff } = mergeOsmLevel(base, incoming, { keepInside: true });
const oldRoads = base.roads.paths!.length;
const oldEntities = base.entities!.length;
type Road = NonNullable<LevelDoc['roads']['paths']>[number];
let roads: Road[] = merged.roads.paths!;

function onRoad(r: Road, x: number, z: number, by: number): boolean {
  return r.points.some((b, i) => {
    if (i === 0) return false;
    const a = r.points[i - 1];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
    return Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z) < by;
  });
}
for (const [x, z] of plan.drop) {
  const hit = roads.findIndex((r, i) => i >= oldRoads && onRoad(r, x, z, 2));
  if (hit < 0) throw new Error(`no new road at ${x}, ${z} to leave out`);
  roads = roads.filter((_, i) => i !== hit);
}
const heights = fixRoadHeights(roads, oldRoads);

// Roads that no other road leads to: a car that got there could not leave.
let islands = 0;
for (;;) {
  const nodes = bakeOf({ ...merged, roads: { ...merged.roads, paths: roads } }).roadGraph.nodes;
  const group = new Array<number>(nodes.length).fill(-1);
  const sizes: number[] = [];
  nodes.forEach((_, i) => {
    if (group[i] >= 0) return;
    const queue = [i];
    group[i] = sizes.length;
    let n = 0;
    while (queue.length) {
      const k = queue.pop()!;
      n++;
      for (const m of nodes[k].neighbors) {
        if (group[m] >= 0) continue;
        group[m] = sizes.length;
        queue.push(m);
      }
    }
    sizes.push(n);
  });
  const main = sizes.indexOf(Math.max(...sizes));
  const lost = nodes.filter((_, i) => group[i] !== main);
  const kept = roads.filter((r, i) => i < oldRoads || !r.points.every((p) => lost.some((n) => Math.hypot(n.x - p[0], n.z - p[1]) < 4.5 && Math.abs((n.y ?? 0) - (p[2] ?? 0)) < 2)));
  if (kept.length === roads.length) break;
  islands += roads.length - kept.length;
  roads = kept;
}

const ground = merged.entities!.filter((e, i) => {
  if (i < oldEntities || e.kind !== 'ground' || !('points' in e) || !e.points) return true;
  return Math.abs(polygonArea(e.points as Array<[number, number]>)) >= MIN_GROUND_M2;
});
const doc: LevelDoc = { ...merged, roads: { ...merged.roads, paths: roads }, entities: ground };

// --- Missions, walkers and crowds on the new part ----------------------------
const bake = bakeOf(doc);
const city = createCitySim(bake);
const nodes = bake.roadGraph.nodes;
const buildings = bake.baseColliders.filter((c) => c.kind === 'box' && c.max.y > 1);
const limit = NEW_HALF_M - 90;
const inside = (x: number, z: number, pad = 1.5) =>
  buildings.some((c) => {
    if (c.kind !== 'box') return false;
    const p = c.turn ? boxLocalPoint(c.turn, x, z, { x: 0, z: 0 }) : { x, z };
    return p.x > c.min.x - pad && p.x < c.max.x + pad && p.z > c.min.z - pad && p.z < c.max.z + pad;
  });
const onStreet = (x: number, z: number) => city.getSurfaceAt(x, z) === 'asphalt' && !inside(x, z);
const edges = bake.pathEdges
  .filter((e) => !e.freeway && (nodes[e.a].y ?? 0) < 0.3 && (nodes[e.b].y ?? 0) < 0.3)
  .map((e) => ({ ...e, A: nodes[e.a], B: nodes[e.b], len: Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z) }))
  .filter((e) => Math.max(Math.abs(e.A.x), Math.abs(e.A.z), Math.abs(e.B.x), Math.abs(e.B.z)) < limit);
const junctions = nodes.filter((n) => (n.y ?? 0) < 0.3 && n.neighbors.length >= 3 && Math.max(Math.abs(n.x), Math.abs(n.z)) < limit - 30 && onStreet(n.x, n.z));

const added: NonNullable<LevelDoc['entities']> = [];
const missions = [...(base.missions ?? [])].map((m) => (m.id === plan.cruise.id ? { ...m, subtitle: plan.cruise.subtitle } : m));

function checkpoint(id: string, [x, z, label]: Spot): { x: number; z: number } {
  const best = junctions.reduce((a, b) => (Math.hypot(b.x - x, b.z - z) < Math.hypot(a.x - x, a.z - z) ? b : a));
  const off = Math.hypot(best.x - x, best.z - z);
  if (off > MAX_SNAP_M) throw new Error(`${label}: the nearest street junction on the ground is ${Math.round(off)} m away, at ${r1(best.x)}, ${r1(best.z)}`);
  added.push({ kind: 'marker', id, at: [r1(best.x), 0, r1(best.z)], radius: 16, label });
  return best;
}

/** A start on a street near the spot, facing down the road that leads to the first stop. */
function startAt(id: string, [x, z, label]: Spot, to: { x: number; z: number }): { x: number; z: number } {
  let best: { score: number; x: number; z: number; yaw: number } | null = null;
  for (const e of edges) {
    if (e.len < 45 || Math.hypot((e.A.x + e.B.x) / 2 - x, (e.A.z + e.B.z) / 2 - z) > 260) continue;
    for (const [from, next] of e.oneWay ? [[e.A, e.B]] : [[e.A, e.B], [e.B, e.A]]) {
      const dx = (next.x - from.x) / e.len;
      const dz = (next.z - from.z) / e.len;
      const px = from.x + dx * 14;
      const pz = from.z + dz * 14;
      if (!onStreet(px, pz) || !onStreet(px + dx * 20, pz + dz * 20)) continue;
      const facing = (dx * (to.x - px) + dz * (to.z - pz)) / (Math.hypot(to.x - px, to.z - pz) || 1);
      const score = Math.hypot(px - x, pz - z) - facing * 80;
      if (!best || score < best.score) best = { score, x: px, z: pz, yaw: Math.atan2(-dx, -dz) };
    }
  }
  if (!best) throw new Error(`no street to start ${id} on`);
  added.push({ kind: 'marker', id, at: [r1(best.x), 0, r1(best.z)], yawRad: Math.round(best.yaw * 10_000) / 10_000, label });
  return best;
}

for (const m of plan.missions) {
  const stops = m.stops.map((s, i) => checkpoint(`cp-${m.id}-${i + 1}`, s));
  const from = startAt(`start-${m.id}`, m.start, stops[0]);
  let metres = 0;
  [from, ...stops].reduce((a, b) => {
    const route = planRoadRoute(bake.roadGraph, a.x, a.z, b.x, b.z);
    if (route.length === 0) throw new Error(`${m.id}: no road from ${r1(a.x)}, ${r1(a.z)} to ${r1(b.x)}, ${r1(b.z)}`);
    [a, ...route, b].reduce((p, q) => ((metres += Math.hypot(q.x - p.x, q.z - p.z)), q));
    return b;
  });
  const timeLimitSec = Math.ceil((metres / m.paceMs + 10) / 5) * 5;
  missions.push({
    id: m.id,
    title: m.title,
    subtitle: m.subtitle,
    kind: m.kind,
    start: `start-${m.id}`,
    checkpoints: stops.map((_, i) => `cp-${m.id}-${i + 1}`),
    timeLimitSec,
    ...(m.kind === 'checkpoint' ? { rivals: true } : {}),
    ...(m.kind === 'delivery' ? { fragility: 2 } : {}),
  } as (typeof missions)[number]);
  console.log(`  ${m.id}: ${Math.round(metres)} m, ${timeLimitSec} s`);
}

const walks: Array<[number, number, number, number]> = [];
for (const e of edges) {
  if (e.len < 48 || walks.length >= 130 || !outside((e.A.x + e.B.x) / 2, (e.A.z + e.B.z) / 2)) continue;
  const ux = (e.B.x - e.A.x) / e.len;
  const uz = (e.B.z - e.A.z) / e.len;
  for (const side of [1, -1]) {
    const off = (e.halfWidth + 2) * side;
    const w: [number, number, number, number] = [e.A.x + ux * 10 - uz * off, e.A.z + uz * 10 + ux * off, e.B.x - ux * 10 - uz * off, e.B.z - uz * 10 + ux * off];
    if (walks.some((p) => Math.hypot(p[0] - w[0], p[1] - w[1]) < 90)) continue;
    let good = true;
    for (let i = 0; i <= 100 && good; i++) {
      const t = i / 100;
      const x = w[0] + (w[2] - w[0]) * t;
      const z = w[1] + (w[3] - w[1]) * t;
      if (city.getSurfaceAt(x, z) !== 'sidewalk' || inside(x, z, 0.6)) good = false;
    }
    if (good) walks.push(w.map(r1) as [number, number, number, number]);
  }
}
const crowds: Array<{ at: [number, number]; radius: number; count: number }> = [];
for (const e of ground) {
  if (e.kind !== 'ground' || !('points' in e) || !e.points || crowds.length >= 6) continue;
  const x = e.points.reduce((s, p) => s + p[0], 0) / e.points.length;
  const z = e.points.reduce((s, p) => s + p[1], 0) / e.points.length;
  if (!outside(x, z, 60) || Math.max(Math.abs(x), Math.abs(z)) > limit - 40 || crowds.some((c) => Math.hypot(c.at[0] - x, c.at[1] - z) < 700)) continue;
  let clear = true;
  for (let a = 0; a < 12 && clear; a++) for (const r of [0, 4, 8]) if (!/^(plaza|grass|concrete)$/.test(city.getSurfaceAt(x + Math.cos(a) * r, z + Math.sin(a) * r)) || inside(x + Math.cos(a) * r, z + Math.sin(a) * r)) clear = false;
  if (clear) crowds.push({ at: [r1(x), r1(z)], radius: 6, count: 7 + (crowds.length % 3) });
}

const people = base.population!.pedestrians!;
const population = {
  ...base.population,
  pedestrians: { ...people, count: people.count + 40, paths: [...(people.paths ?? []), ...walks], crowds: [...(people.crowds ?? []), ...crowds] },
};

// Buildings the editor would flag (in the river, across a road) go.
let entities: NonNullable<LevelDoc['entities']> = [...ground, ...added];
let dropped = 0;
let warnings: string[] = [];
for (;;) {
  const trial = { ...doc, entities, missions, population } as LevelDoc;
  warnings = levelWarnings(trial, GAME_CONTENT, bakeOf(trial)).map((w) => w.message);
  const bad = new Set(warnings.map((w) => Number(/^building \S+ \(entities\[(\d+)\]\)/.exec(w)?.[1] ?? -1)).filter((i) => i >= oldEntities));
  if (bad.size === 0) break;
  dropped += bad.size;
  entities = entities.filter((_, i) => !bad.has(i));
}

writeFileSync(file, formatContentJson({ ...doc, entities, missions, population } as LevelDoc));
console.log(
  `Wrote ${file}: +${diff.addedRoads} roads (${plan.drop.length + islands} left out), +${diff.addedBuildings - dropped} buildings, +${walks.length} walker paths, +${crowds.length} crowds, ` +
    `+${plan.missions.length} missions; ramp faults ${heights.before} -> ${heights.after}.`,
);
for (const w of warnings) console.log(`  warning: ${w}`);

/*
 * npx tsx scripts/levels/chicagoDesign.ts
 *
 * Lays the game onto the expanded 2.2 km Chicago Loop + River + Grant Park
 * OpenStreetMap import: mission starts and checkpoints across the full Loop,
 * West Loop, River North, and Michigan Avenue, a rampage prop pile, circuit
 * barriers, stunt ramps in Grant Park, walker paths, crowds and expanded
 * population, then writes content/levels/chicago/level.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { ContentFormat, formatContentJson, Level, parseContent } from '@metro/content';
import { boxLocalPoint } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { planRoadRoute } from '@metro/sim/game/roadRoute';
import { distanceToSegment } from '../../src/editor/osm/geometry';
import { levelWarnings } from '../../src/editor/levelWarnings';

const IMPORT = 'data/osm/chicago-import.json';
const OUT = 'content/levels/chicago/level.json';
const midtown = JSON.parse(readFileSync('content/levels/midtown/level.json', 'utf8'));
const doc = JSON.parse(readFileSync(IMPORT, 'utf8'));

const parsed = parseContent(doc, IMPORT, ContentFormat.Level);
if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
const bake = bakeLevel(parsed.value as Level, GAME_CONTENT);
const city = createCitySim(bake);
const nodes = bake.roadGraph.nodes;
const buildings = bake.baseColliders.filter((c) => c.kind === 'box' && c.max.y > 1);
const limit = (doc.bounds?.halfExtent ?? 1100) - 90;
const r1 = (v: number) => Math.round(v * 10) / 10;
const r4 = (v: number) => Math.round(v * 10000) / 10000;

function inside(x: number, z: number, pad = 1.5): boolean {
  return buildings.some((c) => {
    if (c.kind !== 'box') return false;
    const p = c.turn ? boxLocalPoint(c.turn, x, z, { x: 0, z: 0 }) : { x, z };
    return p.x > c.min.x - pad && p.x < c.max.x + pad && p.z > c.min.z - pad && p.z < c.max.z + pad;
  });
}
const onStreet = (x: number, z: number) => city.getSurfaceAt(x, z) === 'asphalt' && !inside(x, z);

/** Street edges on the ground, long enough to start on. */
const edges = bake.pathEdges
  .filter((e) => !e.freeway && (nodes[e.a].y ?? 0) < 0.3 && (nodes[e.b].y ?? 0) < 0.3)
  .map((e) => ({ ...e, A: nodes[e.a], B: nodes[e.b], len: Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z) }))
  .filter((e) => Math.max(Math.abs(e.A.x), Math.abs(e.A.z), Math.abs(e.B.x), Math.abs(e.B.z)) < limit);
const junctions = nodes.filter(
  (n) => (n.y ?? 0) < 0.3 && n.neighbors.length >= 3 && Math.max(Math.abs(n.x), Math.abs(n.z)) < limit - 30 && onStreet(n.x, n.z),
);

const entities: unknown[] = [];
const used = new Set<string>();

/** A junction checkpoint near (x, z). */
function cp(id: string, x: number, z: number, label: string, radius = 15): string {
  if (used.has(id)) return id;
  let best = junctions[0];
  for (const n of junctions) if (Math.hypot(n.x - x, n.z - z) < Math.hypot(best.x - x, best.z - z)) best = n;
  entities.push({ kind: 'marker', id, at: [r1(best.x), 0, r1(best.z)], radius, label });
  used.add(id);
  return id;
}

/**
 * A start on a street near (x, z), facing toward (tx, tz) as far as the
 * street allows: on an edge at least `minLen` long, `along` metres in.
 */
function start(id: string, x: number, z: number, tx: number, tz: number, label: string, minLen = 55, along = 14) {
  let best: { score: number; px: number; pz: number; yaw: number; e: (typeof edges)[number]; dir: number } | null = null;
  for (const e of edges) {
    if (e.len < minLen) continue;
    for (const dir of [1, -1]) {
      const [S, T] = dir === 1 ? [e.A, e.B] : [e.B, e.A];
      const dx = (T.x - S.x) / e.len;
      const dz = (T.z - S.z) / e.len;
      const px = S.x + dx * along;
      const pz = S.z + dz * along;
      if (!onStreet(px, pz) || !onStreet(px + dx * 20, pz + dz * 20)) continue;
      const toT = Math.hypot(tx - px, tz - pz) || 1;
      const facing = (dx * (tx - px) + dz * (tz - pz)) / toT;
      const score = Math.hypot(px - x, pz - z) - facing * 40;
      if (!best || score < best.score) best = { score, px, pz, yaw: Math.atan2(-dx, -dz), e, dir };
    }
  }
  if (!best) throw new Error(`no start near ${x},${z}`);
  entities.push({ kind: 'marker', id, at: [r1(best.px), 0, r1(best.pz)], yawRad: r4(best.yaw), label });
  used.add(id);
  return best;
}

function markerPos(id: string): { x: number; z: number } {
  const e = entities.find((x) => (x as { id?: string }).id === id) as { at: number[] };
  return { x: e.at[0], z: e.at[2] };
}

function routeOk(a: { x: number; z: number }, b: { x: number; z: number }): boolean {
  return planRoadRoute(bake.roadGraph, a.x, a.z, b.x, b.z).length > 0;
}

// --- Missions -------------------------------------------------------------
const missions: unknown[] = [];

start('start-loop-south', 60, 740, 40, -600, 'South Loop');
cp('cp-blitz-mid', 40, 0, 'State and Madison');
cp('cp-blitz-river', 80, -560, 'River North');
missions.push({
  id: 'chicago-blitz-wacker',
  title: 'Wacker Drive Blitz',
  subtitle: 'Beat the clock from the South Loop across the river into River North.',
  kind: 'blitz',
  start: 'start-loop-south',
  checkpoints: ['cp-blitz-mid', 'cp-blitz-river'],
  timeLimitSec: 85,
});

start('start-loop-west', -760, 260, 0, 200, 'West Loop');
cp('cp-race-a', -160, -480, 'River North West');
cp('cp-race-b', 420, -460, 'Michigan and Illinois');
cp('cp-race-c', 440, 240, 'Michigan Avenue');
cp('cp-race-d', 120, 740, 'Roosevelt Finish', 16);
missions.push({
  id: 'chicago-loop-race',
  title: 'Loop Street Race',
  subtitle: 'From the West Loop across the river and down Michigan Avenue vs 3 Rival Drivers.',
  kind: 'checkpoint',
  start: 'start-loop-west',
  checkpoints: ['cp-race-a', 'cp-race-b', 'cp-race-c', 'cp-race-d'],
  timeLimitSec: 195,
  rivals: true,
});

const grid = start('start-circuit-grid', -360, 420, -360, -420, 'Circuit Grid', 70);
cp('cp-circuit-nw', -360, -420, 'North-West Turn', 16);
cp('cp-circuit-ne', 340, -420, 'North-East Turn', 16);
cp('cp-circuit-se', 340, 420, 'South-East Turn', 16);
cp('cp-circuit-finish', grid.px - Math.sin(grid.yaw) * 18, grid.pz - Math.cos(grid.yaw) * 18, 'Circuit Finish', 16);
missions.push({
  id: 'chicago-loop-circuit',
  title: 'Loop Circuit',
  subtitle: '2 laps round the expanded Chicago Loop vs 3 Rival Drivers.',
  kind: 'circuit',
  start: 'start-circuit-grid',
  checkpoints: ['cp-circuit-nw', 'cp-circuit-ne', 'cp-circuit-se', 'cp-circuit-finish'],
  timeLimitSec: 290,
  laps: 2,
  rivals: true,
});

// Place circuit barriers along side streets bordering the Loop Circuit
{
  const stops = [
    { x: grid.px, z: grid.pz },
    markerPos('cp-circuit-nw'),
    markerPos('cp-circuit-ne'),
    markerPos('cp-circuit-se'),
    markerPos('cp-circuit-finish'),
    markerPos('cp-circuit-nw'),
  ];
  const line: Array<{ x: number; z: number }> = [stops[0]];
  for (let i = 1; i < stops.length; i++) {
    line.push(...planRoadRoute(bake.roadGraph, stops[i - 1].x, stops[i - 1].z, stops[i].x, stops[i].z));
  }
  let barriers = 0;
  for (const e of edges) {
    if (barriers >= 20 || e.len < 28) continue;
    const mx = (e.A.x + e.B.x) * 0.5;
    const mz = (e.A.z + e.B.z) * 0.5;
    if (!onStreet(mx, mz)) continue;
    let nearest = Infinity;
    for (let i = 1; i < line.length; i++) {
      nearest = Math.min(nearest, distanceToSegment(mx, mz, [line[i - 1].x, line[i - 1].z], [line[i].x, line[i].z]));
    }
    if (nearest > 14 && nearest < 95) {
      const yaw = Math.atan2(-(e.B.x - e.A.x), -(e.B.z - e.A.z));
      entities.push({
        kind: 'prop',
        prefab: 'circuit_barrier',
        at: [r1(mx), 0, r1(mz)],
        size: [Math.min(22, Math.max(14, Math.round(e.halfWidth * 2))), 1.5, 4],
        yawRad: r4(yaw),
        onlyIn: 'circuit',
      });
      barriers++;
    }
  }
}

// Rampage: a pile of props on the clearest plaza near the middle.
const plazas = (doc.entities as Array<{ kind: string; surface?: string; points?: number[][] }>).filter((e) => e.kind === 'ground' && e.points);
function clearSpot(surfaces: string[], near: { x: number; z: number }, r: number, avoid: Array<{ x: number; z: number }> = []) {
  const spots: Array<{ x: number; z: number; d: number }> = [];
  for (const g of plazas) {
    if (!surfaces.includes(g.surface ?? '')) continue;
    const cx = g.points!.reduce((s, p) => s + p[0], 0) / g.points!.length;
    const cz = g.points!.reduce((s, p) => s + p[1], 0) / g.points!.length;
    if (Math.max(Math.abs(cx), Math.abs(cz)) > limit - 40) continue;
    if (avoid.some((a) => Math.hypot(a.x - cx, a.z - cz) < 75)) continue;
    let ok = true;
    for (let a = 0; a < 12 && ok; a++) for (const rr of [0, r / 2, r]) {
      const px = cx + Math.cos(a) * rr;
      const pz = cz + Math.sin(a) * rr;
      const s = city.getSurfaceAt(px, pz);
      if (s === 'asphalt' || s === 'water' || inside(px, pz)) ok = false;
    }
    if (ok) spots.push({ x: cx, z: cz, d: Math.hypot(cx - near.x, cz - near.z) });
  }
  spots.sort((a, b) => a.d - b.d);
  return spots;
}
const [pile] = clearSpot(['plaza'], { x: -150, z: 100 }, 9);
if (!pile) throw new Error('no plaza for the rampage');
const PILE = ['crate', 'barrel', 'hydrant', 'crate', 'barrel', 'crate'];
for (let i = 0; i < 24; i++) {
  const a = (i / 24) * Math.PI * 2;
  const rr = 2.5 + (i % 3) * 2.2;
  entities.push({ kind: 'prop', prefab: PILE[i % PILE.length], at: [r1(pile.x + Math.cos(a) * rr), 0, r1(pile.z + Math.sin(a) * rr)] });
}
entities.push({ kind: 'marker', id: 'cp-rampage-pile', at: [r1(pile.x), 0, r1(pile.z)], radius: 18, label: 'Prop Pile' });
start('start-rampage', pile.x, pile.z + 90, pile.x, pile.z, 'Rampage Start');
missions.push({ id: 'chicago-rampage', title: 'Loop Smash-Up', subtitle: 'Smash 12 crates, barrels or hydrants in 60 seconds.', kind: 'rampage', start: 'start-rampage', checkpoints: ['cp-rampage-pile'], timeLimitSec: 60, targetSmashCount: 12 });

start('start-civic', 40, 20, 40, -400, 'Daley Plaza');
missions.push({ id: 'chicago-cruise', title: 'Loop Free Cruise', subtitle: 'Explore 2.2 km of Chicago: the river bridges, Lakefront, Grant Park and West Loop.', kind: 'cruise', start: 'start-civic' });

start('start-delivery', -620, 560, 380, 0, 'Union Station Yard');
cp('cp-drop-a', 200, 360, 'Dearborn Drop');
cp('cp-drop-b', 420, -380, 'Michigan Avenue Drop');
missions.push({ id: 'chicago-fragile-freight', title: 'Loop Glass Run', subtitle: 'Drop a load of glass on Dearborn, then Michigan Avenue. Every knock cracks some of it.', kind: 'delivery', start: 'start-delivery', checkpoints: ['cp-drop-a', 'cp-drop-b'], timeLimitSec: 155, fragility: 2 });

start('start-escape', 200, 0, -200, 0, 'Monroe Street');
missions.push({ id: 'chicago-escape', title: 'Loop Heat', subtitle: 'Four squad cars are on you from the start. Shake them all and lie low for 12 seconds.', kind: 'escape', start: 'start-escape', checkpoints: [], timeLimitSec: 165, copCount: 4, escapeSec: 12 });

// Tail: the courier starts 34 m ahead on the player's street.
const tailStart = start('start-tail', -220, -100, -220, -520, 'Tail Pickup', 80, 14);
{
  const { e, dir } = tailStart;
  const [S, T] = dir === 1 ? [e.A, e.B] : [e.B, e.A];
  const dx = (T.x - S.x) / e.len;
  const dz = (T.z - S.z) / e.len;
  entities.push({ kind: 'marker', id: 'start-tail-target', at: [r1(tailStart.px + dx * 34), 0, r1(tailStart.pz + dz * 34)], yawRad: r4(tailStart.yaw), label: 'Courier' });
}
cp('cp-tail-a', 180, -440, 'River North Stop');
cp('cp-tail-b', 280, 380, 'Van Buren Stop');
missions.push({ id: 'chicago-tail-courier', title: 'Shadow the Loop Courier', subtitle: 'Follow the courier to its drop-offs. Stay within 90 m, but never closer than 14 m.', kind: 'tail', start: 'start-tail', checkpoints: ['cp-tail-a', 'cp-tail-b'], timeLimitSec: 220, tail: { prefab: 'traffic_marquis_plum', start: 'start-tail-target', speedMs: 14 } });

// Stunt: two ramps on the Grant Park grass, each with a straight run-up from a street.
const ok = (x: number, z: number) => !inside(x, z) && city.getSurfaceAt(x, z) !== 'water';
const ramps: Array<{ rx: number; rz: number; dx: number; dz: number; sx: number; sz: number }> = [];
for (let rz = -350; rz <= 700 && ramps.length < 2; rz += 8) {
  for (let rx = 420; rx <= 860 && ramps.length < 2; rx += 8) {
    if (city.getSurfaceAt(rx, rz) !== 'grass') continue;
    if (ramps.some((r) => Math.hypot(r.rx - rx, r.rz - rz) < 180)) continue;
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const dx = Math.sin(ang);
      const dz = Math.cos(ang);
      let back = 0;
      for (let t = 0; t <= 80; t += 2) { if (!ok(rx - dx * t, rz - dz * t)) break; back = t; }
      let fwd = 0;
      for (let t = 0; t <= 50; t += 2) { if (!ok(rx + dx * t, rz + dz * t) || city.getSurfaceAt(rx + dx * t, rz + dz * t) === 'asphalt') break; fwd = t; }
      let wide = true;
      for (const s of [-4, 4]) for (let t = -10; t <= 40; t += 4) if (!ok(rx + dx * t - dz * s, rz + dz * t + dx * s)) wide = false;
      for (let t = -9; t <= 9 && wide; t += 3) for (let sd = -7; sd <= 7; sd += 3.5) if (city.getSurfaceAt(rx + dx * t - dz * sd, rz + dz * t + dx * sd) === 'asphalt') wide = false;
      if (back < 60 || fwd < 40 || !wide) continue;
      let found = false;
      for (let t = 75; t >= 50 && !found; t -= 5) {
        const sx = rx - dx * t;
        const sz = rz - dz * t;
        if (onStreet(sx, sz) && onStreet(sx + dx * 15, sz + dz * 15) && Math.max(Math.abs(sx), Math.abs(sz)) < limit) {
          ramps.push({ rx, rz, dx, dz, sx, sz });
          found = true;
        }
      }
      if (found) break;
    }
  }
}
if (ramps.length === 0) throw new Error('no room for stunt ramps');
for (const r of ramps) {
  entities.push({ kind: 'ramp', prefab: 'hazard_ramp', at: [r1(r.rx), 0, r1(r.rz)], size: [12, 4, 14], yawRad: r4(Math.atan2(-r.dx, -r.dz)) });
}
const r0 = ramps[0];
entities.push({ kind: 'marker', id: 'start-stunt', at: [r1(r0.sx), 0, r1(r0.sz)], yawRad: r4(Math.atan2(-r0.dx, -r0.dz)), label: 'Grant Park Stunt Run' });
missions.push({ id: 'chicago-stunt-grant-park', title: 'Grant Park Stunt Show', subtitle: `Jumps and drifts for 2000 points: ${ramps.length} ramp${ramps.length > 1 ? 's' : ''} in Grant Park, a combo for every stunt in a row.`, kind: 'stunt', start: 'start-stunt', checkpoints: [], timeLimitSec: 120, targetScore: 2000 });

// --- Walkers, crowds, expanded population -----------------------------------------
const paths: number[][] = [];
for (const e of edges) {
  if (e.len < 48 || paths.length >= 120) continue;
  const nx = -(e.B.z - e.A.z) / e.len;
  const nz = (e.B.x - e.A.x) / e.len;
  const off = e.halfWidth + 2;
  for (const side of [1, -1]) {
    const ax = e.A.x + ((e.B.x - e.A.x) / e.len) * 10 + nx * off * side;
    const az = e.A.z + ((e.B.z - e.A.z) / e.len) * 10 + nz * off * side;
    const bx = e.B.x - ((e.B.x - e.A.x) / e.len) * 10 + nx * off * side;
    const bz = e.B.z - ((e.B.z - e.A.z) / e.len) * 10 + nz * off * side;
    let good = true;
    for (let t = 0; t <= 1 && good; t += 0.1) {
      const px = ax + (bx - ax) * t;
      const pz = az + (bz - az) * t;
      if (city.getSurfaceAt(px, pz) !== 'sidewalk' || inside(px, pz, 0.5)) good = false;
    }
    if (good && !paths.some((p) => Math.hypot(p[0] - ax, p[1] - az) < 42)) paths.push([r1(ax), r1(az), r1(bx), r1(bz)]);
  }
}
const crowdSpots = clearSpot(['plaza', 'grass'], { x: 0, z: 0 }, 7, [{ x: pile.x, z: pile.z }, ...ramps.map((r) => ({ x: r.rx, z: r.rz }))]).slice(0, 8);
const crowds = crowdSpots.map((s, i) => ({ at: [r1(s.x), r1(s.z)], radius: 6, count: 7 + (i % 3) }));

const population = {
  traffic: { ...midtown.population.traffic, count: 76 },
  police: { count: 8, prefab: 'interceptor_gt' },
  // The last two join only where the player asks for more opponents: no race here is for their class.
  rivals: midtown.population.rivals.filter((r: { name: string; class?: string }) => !r.class || ['Strata Noir', 'Rumbler Blaze'].includes(r.name)),
  pedestrians: { count: 140, crossers: 28, pool: midtown.population.pedestrians.pool, paths, crowds },
};

// Every race leg must be drivable.
for (const m of missions as Array<{ id: string; start: string; checkpoints?: string[] }>) {
  const stops = [m.start, ...(m.checkpoints ?? [])].map(markerPos);
  for (let i = 1; i < stops.length; i++) if (!routeOk(stops[i - 1], stops[i])) throw new Error(`${m.id}: no road route to stop ${i}`);
}

// Drop the imported buildings the editor would flag (in the river, across a road).
let docEntities = doc.entities.filter((e: { kind: string }) => e.kind !== 'marker');
for (;;) {
  const trial = { ...doc, entities: [...docEntities, ...entities], missions, population };
  const bad = new Set(
    levelWarnings(trial, GAME_CONTENT, bake)
      .map((w) => /^building \S+ \(entities\[(\d+)\]\)/.exec(w.message)?.[1])
      .filter((i): i is string => i !== undefined)
      .map(Number),
  );
  if (bad.size === 0) break;
  docEntities = docEntities.filter((_: unknown, i: number) => !bad.has(i));
}

const level = {
  ...doc,
  revision: 1,
  seed: 1871,
  entities: [...docEntities, ...entities],
  missions,
  population,
};
writeFileSync(OUT, formatContentJson(level));
console.log(`Wrote ${OUT}: ${missions.length} missions, ${ramps.length} ramps, ${paths.length} walker paths, ${crowds.length} crowds.`);

/*
 * npx tsx scripts/levels/midtownDesign.ts
 *
 * Lays the game onto the expanded Downtown Los Angeles OpenStreetMap import:
 * preserves every legacy mission id & kind, adds class races + delivery +
 * escape + stunt + tail missions across the 2.2 km downtown core, adds
 * circuit barriers, rampage prop piles, stunt ramps, sidewalk walker paths,
 * crowds, and expanded traffic/pedestrian population, then writes
 * content/levels/midtown/level.json.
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

const IMPORT = 'data/osm/midtown-import.json';
const OUT = 'content/levels/midtown/level.json';
const prevMidtown = JSON.parse(readFileSync(OUT, 'utf8'));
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

const edges = bake.pathEdges
  .filter((e) => !e.freeway && (nodes[e.a].y ?? 0) < 0.3 && (nodes[e.b].y ?? 0) < 0.3)
  .map((e) => ({ ...e, A: nodes[e.a], B: nodes[e.b], len: Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z) }))
  .filter((e) => Math.max(Math.abs(e.A.x), Math.abs(e.A.z), Math.abs(e.B.x), Math.abs(e.B.z)) < limit);

const junctions = nodes.filter(
  (n) => (n.y ?? 0) < 0.3 && n.neighbors.length >= 3 && Math.max(Math.abs(n.x), Math.abs(n.z)) < limit - 30 && onStreet(n.x, n.z),
);

const entities: unknown[] = [];
const used = new Set<string>();

function cp(id: string, x: number, z: number, label: string, radius = 15): string {
  if (used.has(id)) return id;
  let best = junctions[0];
  for (const n of junctions) if (Math.hypot(n.x - x, n.z - z) < Math.hypot(best.x - x, best.z - z)) best = n;
  entities.push({ kind: 'marker', id, at: [r1(best.x), 0, r1(best.z)], radius, label });
  used.add(id);
  return id;
}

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
      if (!onStreet(px, pz) || !onStreet(px + dx * 18, pz + dz * 18)) continue;
      const toT = Math.hypot(tx - px, tz - pz) || 1;
      const facing = (dx * (tx - px) + dz * (tz - pz)) / toT;
      const score = Math.hypot(px - x, pz - z) - facing * 45;
      if (!best || score < best.score) best = { score, px, pz, yaw: Math.atan2(-dx, -dz), e, dir };
    }
  }
  if (!best) throw new Error(`no start near ${x},${z}`);
  entities.push({ kind: 'marker', id, at: [r1(best.px), 0, r1(best.pz)], yawRad: r4(best.yaw), label });
  used.add(id);
  return best;
}

function markerPos(id: string): { x: number; z: number } {
  const m = entities.find((e) => (e as { id?: string }).id === id) as { at: number[] };
  return { x: m.at[0], z: m.at[2] };
}

function routeOk(a: { x: number; z: number }, b: { x: number; z: number }): boolean {
  return planRoadRoute(bake.roadGraph, a.x, a.z, b.x, b.z).length > 0;
}

// --- Core & Class Missions (preserve MIDTOWN_LEVEL ids & order first) ---
const missions: unknown[] = [];

// 1. blitz-harbor-dash
start('start-south-side', 120, 420, -450, -520, 'South Park');
cp('cp-blitz-west', -240, -120, 'Figueroa Corridor');
cp('cp-blitz-freeway', -420, -580, 'Harbor Freeway Ramps', 16);
missions.push({
  id: 'blitz-harbor-dash',
  title: 'Freeway Blitz',
  subtitle: 'Beat the clock from South Park up Figueroa to the northern freeway ramps.',
  kind: 'blitz',
  start: 'start-south-side',
  checkpoints: ['cp-blitz-west', 'cp-blitz-freeway'],
  timeLimitSec: 90,
});

// 2. checkpoint-midtown-loop
start('start-west-side', -520, 140, 120, -280, 'West Side');
cp('cp-race-park', 120, -260, 'Pershing Square');
cp('cp-race-north-east', 540, -480, 'Civic North-East');
cp('cp-race-east', 560, 160, 'Historic Core East');
cp('cp-race-south', 280, 560, 'South Finish', 16);
missions.push({
  id: 'checkpoint-midtown-loop',
  title: 'Midtown Checkpoint Race',
  subtitle: 'Street sprint vs 3 Rival Drivers from the West Side across Downtown to the South Finish.',
  kind: 'checkpoint',
  start: 'start-west-side',
  checkpoints: ['cp-race-park', 'cp-race-north-east', 'cp-race-east', 'cp-race-south'],
  timeLimitSec: 185,
  rivals: true,
});

// 3. circuit-downtown-gp
const grid = start('start-circuit-grid', -60, 40, 260, -420, 'Circuit Grid', 70);
cp('cp-circuit-north', 280, -460, 'Civic Center North', 16);
cp('cp-circuit-east', 640, -140, 'Spring Street Corner', 16);
cp('cp-circuit-south', 260, 320, 'South Broadway Corner', 16);
cp('cp-circuit-finish', grid.px - Math.sin(grid.yaw) * 18, grid.pz - Math.cos(grid.yaw) * 18, 'Civic Finish', 16);
missions.push({
  id: 'circuit-downtown-gp',
  title: 'Downtown Grand Prix',
  subtitle: '2 laps round Downtown Los Angeles on closed streets vs 3 Rival Drivers.',
  kind: 'circuit',
  start: 'start-circuit-grid',
  checkpoints: ['cp-circuit-north', 'cp-circuit-east', 'cp-circuit-south', 'cp-circuit-finish'],
  timeLimitSec: 280,
  laps: 2,
  rivals: true,
});

// Place circuit barriers along side streets branching off the circuit race line
{
  const stops = [
    { x: grid.px, z: grid.pz },
    markerPos('cp-circuit-north'),
    markerPos('cp-circuit-east'),
    markerPos('cp-circuit-south'),
    markerPos('cp-circuit-finish'),
    markerPos('cp-circuit-north'),
  ];
  const line: Array<{ x: number; z: number }> = [stops[0]];
  for (let i = 1; i < stops.length; i++) {
    line.push(...planRoadRoute(bake.roadGraph, stops[i - 1].x, stops[i - 1].z, stops[i].x, stops[i].z));
  }
  let barriers = 0;
  for (const e of edges) {
    if (barriers >= 22 || e.len < 28) continue;
    const mx = (e.A.x + e.B.x) * 0.5;
    const mz = (e.A.z + e.B.z) * 0.5;
    if (!onStreet(mx, mz)) continue;
    let nearest = Infinity;
    for (let i = 1; i < line.length; i++) {
      nearest = Math.min(nearest, distanceToSegment(mx, mz, [line[i - 1].x, line[i - 1].z], [line[i].x, line[i].z]));
    }
    // Block streets just off the circuit loop (> 14m from loop center, < 95m away)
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
  if (barriers < 10) throw new Error(`Only placed ${barriers} circuit barriers`);
}

// 4. rampage-street-sweep (find clear plaza near center)
const plazas = (doc.entities as Array<{ kind: string; surface?: string; points?: number[][] }>).filter((e) => e.kind === 'ground' && e.points);
function clearSpot(surfaces: string[], near: { x: number; z: number }, r: number, avoid: Array<{ x: number; z: number }> = []) {
  const spots: Array<{ x: number; z: number; d: number }> = [];
  for (const g of plazas) {
    if (!surfaces.includes(g.surface ?? '')) continue;
    const cx = g.points!.reduce((s, p) => s + p[0], 0) / g.points!.length;
    const cz = g.points!.reduce((s, p) => s + p[1], 0) / g.points!.length;
    if (Math.max(Math.abs(cx), Math.abs(cz)) > limit - 40) continue;
    if (avoid.some((a) => Math.hypot(a.x - cx, a.z - cz) < 80)) continue;
    let ok = true;
    for (let a = 0; a < 12 && ok; a++) {
      for (const rr of [0, r / 2, r]) {
        const px = cx + Math.cos(a) * rr;
        const pz = cz + Math.sin(a) * rr;
        const s = city.getSurfaceAt(px, pz);
        if (s === 'asphalt' || s === 'water' || inside(px, pz)) ok = false;
      }
    }
    if (ok) spots.push({ x: cx, z: cz, d: Math.hypot(cx - near.x, cz - near.z) });
  }
  spots.sort((a, b) => a.d - b.d);
  return spots;
}

const [pile] = clearSpot(['plaza', 'grass'], { x: -120, z: -80 }, 10);
if (!pile) throw new Error('no clear plaza/park for midtown rampage');
const PILE = ['crate', 'barrel', 'hydrant', 'crate', 'barrel', 'crate'];
for (let i = 0; i < 24; i++) {
  const a = (i / 24) * Math.PI * 2;
  const rr = 2.4 + (i % 3) * 2.4;
  entities.push({
    kind: 'prop',
    prefab: PILE[i % PILE.length],
    at: [r1(pile.x + Math.cos(a) * rr), 0, r1(pile.z + Math.sin(a) * rr)],
  });
}
cp('cp-rampage-crates', pile.x, pile.z, 'Crate Pile', 18);
const pileCp = markerPos('cp-rampage-crates');
start('start-rampage', pileCp.x - 45, pileCp.z + 85, pileCp.x, pileCp.z, 'Market Street');
missions.push({
  id: 'rampage-street-sweep',
  title: 'Street Sweep Rampage',
  subtitle: 'Smash 15 hydrants, streetlamps, crates, or barrels in 60 seconds.',
  kind: 'rampage',
  start: 'start-rampage',
  checkpoints: ['cp-rampage-crates'],
  timeLimitSec: 60,
  targetSmashCount: 15,
});

// Scatter street poles & hydrants along clean sidewalks across downtown
let propExtras = 0;
for (const e of edges) {
  if (propExtras >= 44 || e.len < 65) continue;
  const nx = -(e.B.z - e.A.z) / e.len;
  const nz = (e.B.x - e.A.x) / e.len;
  const off = e.halfWidth + 1.5;
  for (const t of [0.35, 0.65]) {
    const px = e.A.x + (e.B.x - e.A.x) * t + nx * off;
    const pz = e.A.z + (e.B.z - e.A.z) * t + nz * off;
    if (city.getSurfaceAt(px, pz) === 'sidewalk' && !inside(px, pz, 0.8)) {
      entities.push({ kind: 'prop', prefab: propExtras % 3 === 0 ? 'hydrant' : 'street_pole', at: [r1(px), 0, r1(pz)] });
      propExtras++;
    }
  }
}

// 5. cruise-free-roam
start('start-civic-center', -20, -15, 200, -250, 'Civic Center');
missions.push({
  id: 'cruise-free-roam',
  title: 'Midtown Free Cruise',
  subtitle: 'Explore 2.2 km of Downtown Los Angeles: Grand Park, Bunker Hill, freeways and avenues.',
  kind: 'cruise',
  start: 'start-civic-center',
});

// 6-9. Class races
missions.push(
  {
    id: 'class-compact-cup',
    title: 'Compact Cup',
    subtitle: 'Compact cars only: West Side across Downtown vs 3 compact rivals.',
    kind: 'checkpoint',
    start: 'start-west-side',
    checkpoints: ['cp-race-park', 'cp-race-north-east', 'cp-race-east', 'cp-race-south'],
    timeLimitSec: 205,
    rivals: true,
    carClass: 'compact',
  },
  {
    id: 'class-sport-circuit',
    title: 'Sport Circuit Trophy',
    subtitle: 'Sport cars only: 3 laps round Downtown vs 3 sport rivals.',
    kind: 'circuit',
    start: 'start-circuit-grid',
    checkpoints: ['cp-circuit-north', 'cp-circuit-east', 'cp-circuit-south', 'cp-circuit-finish'],
    timeLimitSec: 390,
    laps: 3,
    rivals: true,
    carClass: 'sport',
  },
  {
    id: 'class-heavy-haul',
    title: 'Heavy Haul Derby',
    subtitle: 'Heavy vehicles only: 2 laps round Downtown vs a pickup, a van and a bus.',
    kind: 'circuit',
    start: 'start-circuit-grid',
    checkpoints: ['cp-circuit-north', 'cp-circuit-east', 'cp-circuit-south', 'cp-circuit-finish'],
    timeLimitSec: 340,
    laps: 2,
    rivals: true,
    carClass: 'heavy',
  },
  {
    id: 'class-special-sprint',
    title: 'Oddball Sprint',
    subtitle: 'Special cars only: the Downtown street sprint vs a buggy, an electric car and a luxury coupe.',
    kind: 'checkpoint',
    start: 'start-west-side',
    checkpoints: ['cp-race-park', 'cp-race-north-east', 'cp-race-east', 'cp-race-south'],
    timeLimitSec: 195,
    rivals: true,
    carClass: 'special',
  },
);

// 10. delivery-fragile-freight
{
  // The same spot as the Freeway Blitz, facing the other way: its road leads back east.
  const [x, z] = Object.values(markerPos('start-south-side'));
  const { yawRad } = entities.find((e) => (e as { id?: string }).id === 'start-south-side') as { yawRad: number };
  entities.push({ kind: 'marker', id: 'start-fragile-freight', at: [x, 0, z], yawRad: r4(yawRad - Math.PI), label: 'South Park' });
  used.add('start-fragile-freight');
}
missions.push({
  id: 'delivery-fragile-freight',
  title: 'Fragile Freight',
  subtitle: 'Drop a load of glass at Historic Core East, then South Finish. Every knock cracks some of it.',
  kind: 'delivery',
  start: 'start-fragile-freight',
  checkpoints: ['cp-race-east', 'cp-race-south'],
  timeLimitSec: 150,
  fragility: 2,
});

// 11. escape-market-heat
missions.push({
  id: 'escape-market-heat',
  title: 'Market Street Heat',
  subtitle: 'Three squad cars are on you from the start. Shake them all and lie low for 10 seconds.',
  kind: 'escape',
  start: 'start-rampage',
  checkpoints: [],
  timeLimitSec: 165,
  copCount: 3,
  escapeSec: 10,
});

// 12. stunt-park-square (two ramps on open grass/plaza with clean street run-up)
const ok = (x: number, z: number) => !inside(x, z) && city.getSurfaceAt(x, z) !== 'water';
const ramps: Array<{ rx: number; rz: number; dx: number; dz: number; sx: number; sz: number }> = [];
for (let rz = -700; rz <= 700 && ramps.length < 2; rz += 12) {
  for (let rx = -700; rx <= 700 && ramps.length < 2; rx += 12) {
    const s = city.getSurfaceAt(rx, rz);
    if (s !== 'grass') continue;
    if (ramps.some((r) => Math.hypot(r.rx - rx, r.rz - rz) < 180)) continue;
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const dx = Math.sin(ang);
      const dz = Math.cos(ang);
      let back = 0;
      for (let t = 0; t <= 80; t += 4) { if (!ok(rx - dx * t, rz - dz * t)) break; back = t; }
      let fwd = 0;
      for (let t = 0; t <= 45; t += 3) { if (!ok(rx + dx * t, rz + dz * t) || city.getSurfaceAt(rx + dx * t, rz + dz * t) === 'asphalt') break; fwd = t; }
      let wide = true;
      for (const sd of [-4, 4]) for (let t = -8; t <= 36; t += 6) if (!ok(rx + dx * t - dz * sd, rz + dz * t + dx * sd)) wide = false;
      for (let t = -9; t <= 9 && wide; t += 3) for (let sd = -7; sd <= 7; sd += 3.5) if (city.getSurfaceAt(rx + dx * t - dz * sd, rz + dz * t + dx * sd) === 'asphalt') wide = false;
      if (back < 55 || fwd < 36 || !wide) continue;
      let found = false;
      for (let t = 75; t >= 45 && !found; t -= 5) {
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
if (ramps.length === 0) throw new Error('no room for midtown stunt ramps');
for (const r of ramps) {
  entities.push({ kind: 'ramp', prefab: 'hazard_ramp', at: [r1(r.rx), 0, r1(r.rz)], size: [12, 4, 14], yawRad: r4(Math.atan2(-r.dx, -r.dz)) });
}
const r0 = ramps[0];
entities.push({ kind: 'marker', id: 'start-stunt-park', at: [r1(r0.sx), 0, r1(r0.sz)], yawRad: r4(Math.atan2(-r0.dx, -r0.dz)), label: 'Grand Park Stunt Run' });
missions.push({
  id: 'stunt-park-square',
  title: 'Park Square Stunt Show',
  subtitle: 'Jumps and drifts for 2000 points: ramps across downtown parks, a combo for every stunt in a row.',
  kind: 'stunt',
  start: 'start-stunt-park',
  checkpoints: [],
  timeLimitSec: 120,
  targetScore: 2000,
});

// 13. tail-courier
const tailStart = start('start-tail-midtown', -180, -140, 120, -260, 'Tail Pickup', 80, 14);
{
  const { e, dir } = tailStart;
  const [S, T] = dir === 1 ? [e.A, e.B] : [e.B, e.A];
  const dx = (T.x - S.x) / e.len;
  const dz = (T.z - S.z) / e.len;
  entities.push({
    kind: 'marker',
    id: 'start-tail-target',
    at: [r1(tailStart.px + dx * 34), 0, r1(tailStart.pz + dz * 34)],
    yawRad: r4(tailStart.yaw),
    label: 'Courier Pickup',
  });
}
missions.push({
  id: 'tail-courier',
  title: 'Shadow the Courier',
  subtitle: 'Follow the plum Marquis to its drop-offs. Stay within 90 m, but never closer than 14 m.',
  kind: 'tail',
  start: 'start-tail-midtown',
  checkpoints: ['cp-race-park', 'cp-race-east'],
  timeLimitSec: 220,
  tail: { prefab: 'traffic_marquis_plum', start: 'start-tail-target', speedMs: 14 },
});

// --- Walkers, crowds, expanded population ---
const paths: number[][] = [];
for (const e of edges) {
  if (e.len < 45 || paths.length >= 110) continue;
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
  traffic: { ...prevMidtown.population.traffic, count: 72 },
  police: { count: 8, prefab: 'interceptor_gt' },
  rivals: prevMidtown.population.rivals,
  pedestrians: {
    count: 130,
    crossers: 26,
    pool: prevMidtown.population.pedestrians.pool,
    paths,
    crowds,
  },
};

// Verify every race leg is drivable
for (const m of missions as Array<{ id: string; start: string; checkpoints?: string[] }>) {
  const stops = [m.start, ...(m.checkpoints ?? [])].map(markerPos);
  for (let i = 1; i < stops.length; i++) if (!routeOk(stops[i - 1], stops[i])) throw new Error(`${m.id}: no road route to stop ${i}`);
}

// Strip imported buildings flagged by levelWarnings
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
  revision: 4,
  seed: 1999,
  entities: [...docEntities, ...entities],
  missions,
  population,
};
writeFileSync(OUT, formatContentJson(level));
console.log(`Wrote ${OUT}: ${missions.length} missions, ${ramps.length} ramps, ${paths.length} walker paths, ${crowds.length} crowds.`);

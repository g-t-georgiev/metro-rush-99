/*
 * Repairs a city's road layout where the map import left it wrong: streets
 * nothing leads to, raised roads that end in the air, and ramps that run
 * inside another road. What can be joined or levelled is; a road is only
 * taken out when it still runs inside another and everybody gets everywhere
 * without it. No race route is touched, nor a road with a mission's place on it.
 *
 *   bun scripts/levels/repairRoads.ts <level id> [file to write instead of the level]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { formatContentJson, type Level, parseContent } from '@metro/content';
import { bakeLevel, type CityBake } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { raceCourse } from '@metro/sim/game/raceGates';
import { type CityRoadEdge, coversPoint, distanceToEdge, edgeHeightAt, nodeY } from '@metro/sim/game/roadNetwork';
import { separateRoads } from '../../src/editor/roadOverlaps';
import { addLandings, type ForkRoad, levelForks } from './levelForks';
import { cutOffStreets, endsInTheAir, LANE_EDGE_M, type Overlap, roadOverlaps } from './roadFaults';

/** Two roads that part are one slope up to this far apart in height (`deckWedges.ts`); any others are not. */
const WEDGE_M = 1.76;
const STEP_M = 0.6;
/** A raised road that ends this near to another's middle, at its height, is joined to it. */
const JOIN_M = 8;
/** Or this near, if it points there. */
const JOIN_AHEAD_M = 18;
const JOIN_STEP_M = 0.7;
/** Dead ahead, the road goes on there: a higher step becomes a slope. */
const JOIN_SLOPE_M = 2;
const JUNCTION_M = 6;
/** An end this low comes down to the ground instead. */
const LOW_END_M = 1.6;
/** Two roads side by side at different heights give up at most this share of their width to stay clear of each other. */
const MOST_NARROWER = 0.35;
const LEAST_ONE_WAY_M = 6;
const LEAST_TWO_WAY_M = 8;
/** Room for the wall between them. */
const BETWEEN_M = 0.6;
const PARALLEL_COS = 0.85;
const MAX_GRADE = 0.12;
/** The most road taken out for one fault: first only short pieces, then the rest is levelled again, which may do for what is left. */
const MOST_M = [130, 130, 260, 260, 500, 500];
const DEFAULT_WIDTH_M = 20;
/** Heights set by hand (x, z, height), where the solver finds none. */
const BY_HAND: Record<string, ReadonlyArray<readonly [number, number, number]>> = {
  midtown: [
    // No hump behind the ramp that leaves here.
    [71, -1249, 6.5],
    [63, -1240, 6.9],
    // The deck comes down a little to meet a ramp that climbs as steeply as it may.
    [-878, -245, 4.85],
    [-868, -252, 4.95],
    [-858, -259, 5.3],
    // This ramp climbs only once it is clear of the road it leaves.
    [-86, -1120, 0.1],
    [-94, -1112, 1.05],
    [-110, -1096, 3.7],
    [-54, -747, 4.52],
  ],
  chicago: [
    [-793, -669, 4.75],
    [-780, -670, 5.55],
    [-430, 912, 2.5],
    [-436, 903, 1.25],
    [-442, 893, 0],
    // Short ramps that met the junction with a step.
    [-567, -152, 2.2],
    [-559, -161, 2.1],
    [-841, -671, 2.6],
  ],
};

type Point = ForkRoad['points'][number];
interface Road extends ForkRoad {
  oneWay?: boolean;
  [key: string]: unknown;
}

const dist = (p: { x: number; z: number }, q: { x: number; z: number }) => Math.hypot(p.x - q.x, p.z - q.z);
const spot = (n: { x: number; z: number }) => `(${Math.round(n.x)},${Math.round(n.z)})`;

function footOn(a: { x: number; z: number }, b: { x: number; z: number }, n: { x: number; z: number }) {
  const u = Math.max(0, Math.min(1, ((n.x - a.x) * (b.x - a.x) + (n.z - a.z) * (b.z - a.z)) / (dist(a, b) ** 2 || 1)));
  return { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u };
}

/** The faults that are left after wedges and wheels have had their say. */
export function realOverlaps(bake: CityBake, edgeM?: number): Overlap[] {
  return roadOverlaps(bake, edgeM).filter(({ over, under, worstM }) => {
    const fork = [over.a, over.b].some((id) => id === under.a || id === under.b);
    return worstM > (fork ? WEDGE_M : STEP_M);
  });
}

class Network {
  readonly nodes;
  readonly edges: readonly CityRoadEdge[];
  readonly at = new Map<number, CityRoadEdge[]>();
  /** Roads that have to stay. */
  readonly kept = new Set<CityRoadEdge>();
  readonly gone = new Set<CityRoadEdge>();
  private readonly start: number;

  constructor(
    readonly bake: CityBake,
    level: Level,
  ) {
    this.nodes = bake.roadGraph.nodes;
    this.edges = bake.roadGraph.edges ?? [];
    for (const e of this.edges) for (const id of [e.a, e.b]) this.at.set(id, [...(this.at.get(id) ?? []), e]);
    const key = (p: { x: number; z: number }, q: { x: number; z: number }) => `${p.x.toFixed(1)},${p.z.toFixed(1)}|${q.x.toFixed(1)},${q.z.toFixed(1)}`;
    const raced = new Set<string>();
    for (const mission of missionsFromLevel(level)) {
      if (!mission.checkpoints.length) continue;
      const { legs, wrap } = raceCourse(mission, bake.roadGraph);
      for (const { points } of wrap ? [...legs, wrap] : legs) points.slice(1).forEach((q, i) => raced.add(key(points[i], q)).add(key(q, points[i])));
    }
    const places = level.entities.filter((e) => e.kind === 'marker').map((e) => ({ x: e.at[0], z: e.at[2] }));
    for (const e of this.edges) if (raced.has(key(this.nodes[e.a], this.nodes[e.b])) || places.some((p) => coversPoint(this.nodes, e, p.x, p.z))) this.kept.add(e);
    let [best, start] = [0, 0];
    for (let i = 0; i < 40; i++) {
      const from = Math.floor((this.nodes.length * (i + 0.5)) / 40);
      const size = this.core(new Set(), from).size;
      if (size > best) [best, start] = [size, from];
    }
    this.start = start;
  }

  lengthOf = (e: CityRoadEdge) => dist(this.nodes[e.a], this.nodes[e.b]);

  /** Every junction one can drive to from `from` and back, by the one-way rules. */
  private core(without: ReadonlySet<CityRoadEdge>, from = this.start): Set<number> {
    const reach = (back: boolean) => {
      const seen = new Set([from]);
      for (const id of seen)
        for (const e of this.at.get(id) ?? []) {
          if (without.has(e) || (e.oneWay && (back ? e.b : e.a) !== id)) continue;
          seen.add(e.a === id ? e.b : e.a);
        }
      return seen;
    };
    const [out, back] = [reach(false), reach(true)];
    return new Set([...out].filter((id) => back.has(id)));
  }

  /** `e` and what it runs on into on both sides, up to the next junctions. */
  private stretch(e: CityRoadEdge): CityRoadEdge[] {
    const all = new Set([e]);
    for (const end of [e.a, e.b]) {
      for (let [id, last] = [end, e]; ; ) {
        const on = this.at.get(id)!.filter((x) => !this.gone.has(x));
        const next = on.find((x) => x !== last);
        if (on.length !== 2 || !next || all.has(next)) break;
        all.add(next);
        [id, last] = [next.a === id ? next.b : next.a, next];
      }
    }
    return [...all];
  }

  /** What goes with `e`: its stretch, and every road that led only there. Null if that is too much, or a road that has to stay. */
  without(e: CityRoadEdge, mostM: number): { roads: Set<CityRoadEdge>; lengthM: number } | null {
    if (this.gone.has(e)) return null;
    const before = this.core(this.gone);
    const roads = new Set(this.stretch(e));
    for (let more = true; more; ) {
      more = false;
      const now = this.core(new Set([...this.gone, ...roads]));
      for (const id of before) {
        if (now.has(id)) continue;
        for (const x of this.at.get(id)!) if (!roads.has(x) && !this.gone.has(x)) roads.add(x), (more = true);
      }
      const lengthM = [...roads].reduce((sum, x) => sum + this.lengthOf(x), 0);
      if (lengthM > mostM || [...roads].some((x) => this.kept.has(x))) return null;
      if (!more) return { roads, lengthM };
    }
    return null;
  }

  drop(roads: Iterable<CityRoadEdge>): void {
    for (const e of roads) this.gone.add(e);
  }
}

/** Finds the level's path that a piece of the baked network was laid from, and how far along it the piece lies. */
function finder(paths: readonly Road[], nodes: Network['nodes']) {
  const along = paths.map((r) => r.points.reduce<number[]>((s, p, i) => [...s, i ? s[i - 1] + Math.hypot(p[0] - r.points[i - 1][0], p[1] - r.points[i - 1][1]) : 0], []));
  const foot = (road: number, n: { x: number; z: number }, y: number) => {
    let best = { d: Infinity, s: 0 };
    const { points } = paths[road];
    for (let i = 1; i < points.length; i++) {
      const [p, q] = [points[i - 1], points[i]];
      const len = along[road][i] - along[road][i - 1];
      if (len === 0) continue;
      const u = Math.max(0, Math.min(1, ((n.x - p[0]) * (q[0] - p[0]) + (n.z - p[1]) * (q[1] - p[1])) / len ** 2));
      const h = (p[2] ?? 0) + ((q[2] ?? 0) - (p[2] ?? 0)) * u;
      const d = Math.hypot(p[0] + (q[0] - p[0]) * u - n.x, p[1] + (q[1] - p[1]) * u - n.z) + Math.max(0, Math.abs(h - y) - 1) * 4;
      if (d < best.d) best = { d, s: along[road][i - 1] + len * u };
    }
    return best;
  };
  const find = (e: CityRoadEdge) => {
    const [a, b] = [nodes[e.a], nodes[e.b]];
    const len = dist(a, b);
    let found = { score: 9, road: -1, from: 0, to: 0 };
    paths.forEach((r, road) => {
      if (Math.abs((r.widthM ?? DEFAULT_WIDTH_M) / 2 - e.halfWidth) > 0.01 || !!r.oneWay !== !!e.oneWay) return;
      const [p, q] = [foot(road, a, nodeY(a)), foot(road, b, nodeY(b))];
      const score = p.d + q.d + Math.abs(Math.abs(q.s - p.s) - len);
      if (score < found.score) found = { score, road, from: Math.min(p.s, q.s), to: Math.max(p.s, q.s) };
    });
    return found;
  };
  return { along, find };
}

/** Takes the roads that are gone out of the level's paths. */
function cut(paths: Road[], { nodes, gone }: Network): Road[] {
  const parts = paths.map(() => [] as Array<[number, number]>);
  const { along, find } = finder(paths, nodes);
  for (const e of gone) {
    const found = find(e);
    if (found.road < 0) console.log('  not found in the level:', spot(nodes[e.a]), spot(nodes[e.b]));
    else parts[found.road].push([found.from, found.to]);
  }
  return paths.flatMap((r, road) => {
    if (!parts[road].length) return [r];
    const at = (s: number): Point => {
      const i = Math.max(1, along[road].findIndex((l) => l >= s - 1e-6));
      const u = (s - along[road][i - 1]) / (along[road][i] - along[road][i - 1] || 1);
      const [p, q] = [r.points[i - 1], r.points[i]];
      const mix = (k: number) => Math.round(((p[k] ?? 0) + ((q[k] ?? 0) - (p[k] ?? 0)) * u) * 100) / 100;
      return mix(2) ? [mix(0), mix(1), mix(2)] : [mix(0), mix(1)];
    };
    const end = along[road][along[road].length - 1];
    const left: Road[] = [];
    let from = 0;
    for (const [s, t] of [...parts[road].sort((p, q) => p[0] - q[0]), [end, end]]) {
      if (s - from > 1.5) left.push({ ...r, points: [from === 0 ? r.points[0] : at(from), ...r.points.filter((_, i) => along[road][i] > from + 0.3 && along[road][i] < s - 0.3), s === end ? r.points[r.points.length - 1] : at(s)] });
      from = Math.max(from, t);
    }
    return left;
  });
}

/** Narrows roads that run side by side at different heights with one's edge over the other. Returns how many. */
function narrow(paths: Road[], { bake, nodes }: Network): number {
  const { find } = finder(paths, nodes);
  const widths = new Map<number, number>();
  for (const { over, under } of realOverlaps(bake)) {
    const [a, b, p, q] = [nodes[over.a], nodes[over.b], nodes[under.a], nodes[under.b]];
    if (Math.abs((b.x - a.x) * (q.x - p.x) + (b.z - a.z) * (q.z - p.z)) < PARALLEL_COS * dist(a, b) * dist(p, q)) continue;
    let apart = Infinity;
    for (let t = 0; t <= 1; t += 0.1) {
      const at = { x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t };
      const f = footOn(a, b, at);
      if (Math.abs((at.x - f.x) * (b.x - a.x) + (at.z - f.z) * (b.z - a.z)) < 0.1 * dist(a, b)) apart = Math.min(apart, dist(at, f));
    }
    const less = (over.halfWidth + under.halfWidth + BETWEEN_M - apart) * 2;
    if (!Number.isFinite(less) || less <= 0) continue;
    const spare = [over, under].map((e) => Math.max(0, Math.min(e.halfWidth * 2 * MOST_NARROWER, e.halfWidth * 2 - (e.oneWay ? LEAST_ONE_WAY_M : LEAST_TWO_WAY_M))));
    if (less > spare[0] + spare[1]) continue;
    [over, under].forEach((e, i) => {
      const { road } = find(e);
      const width = Math.floor((e.halfWidth * 2 - (less * spare[i]) / (spare[0] + spare[1])) * 2) / 2;
      if (road >= 0) widths.set(road, Math.min(widths.get(road) ?? Infinity, width));
    });
  }
  for (const [road, widthM] of widths) paths[road].widthM = Math.max(widthM, paths[road].oneWay ? LEAST_ONE_WAY_M : LEAST_TWO_WAY_M);
  return widths.size;
}

/** The part of a road from one point of it to another. */
function between(road: Road, from: Point, to: Point): Road {
  const { points } = road;
  const along = (n: Point) => {
    let best = { d: Infinity, s: 0, p: n };
    let s = 0;
    for (let i = 1; i < points.length; i++) {
      const [p, q] = [points[i - 1], points[i]];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const u = Math.max(0, Math.min(1, ((n[0] - p[0]) * (q[0] - p[0]) + (n[1] - p[1]) * (q[1] - p[1])) / len ** 2));
      const at = [0, 1, 2].map((k) => Math.round(((p[k] ?? 0) + ((q[k] ?? 0) - (p[k] ?? 0)) * u) * 100) / 100);
      const d = Math.hypot(at[0] - n[0], at[1] - n[1]);
      if (d < best.d) best = { d, s: s + len * u, p: at[2] ? [at[0], at[1], at[2]] : [at[0], at[1]] };
      s += len;
    }
    return best;
  };
  const [a, b] = [along(from), along(to)];
  let s = 0;
  const inside = points.filter((p, i) => {
    if (i) s += Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]);
    return s > a.s + 0.3 && s < b.s - 0.3;
  });
  // A road that comes back to where it started is all there.
  return b.s - a.s < 0.5 ? road : { ...road, points: [a.p, ...inside, b.p] };
}

/** Leads raised roads that end right beside another at its height on into it. Returns where. */
function joinEnds(paths: Road[], { bake, nodes, edges, at }: Network): Array<{ x: number; z: number }> {
  const joined: Array<{ x: number; z: number }> = [];
  const done = new Set<number>();
  for (const n of endsInTheAir(bake)) {
    const own = new Set(at.get(n.id)!.flatMap((e) => [e.a, e.b]));
    const other = nodes[[...own].find((id) => id !== n.id)!];
    const ahead = (e: CityRoadEdge, cos = 0.7) => {
      const p = footOn(nodes[e.a], nodes[e.b], n);
      return (p.x - n.x) * (n.x - other.x) + (p.z - n.z) * (n.z - other.z) > cos * dist(p, n) * dist(n, other);
    };
    const near = edges
      .filter((e) => !own.has(e.a) && !own.has(e.b))
      .map((e) => ({ e, d: distanceToEdge(nodes, e, n.x, n.z), y: edgeHeightAt(nodes, e, n.x, n.z) }))
      .filter((o) => (o.d < JOIN_M || (o.d < JOIN_AHEAD_M && ahead(o.e))) && Math.abs(o.y - n.y) < (o.d < JOIN_M && ahead(o.e, 0.97) ? JOIN_SLOPE_M : JOIN_STEP_M))
      .sort((p, q) => p.d - q.d)[0];
    // Two ends that face each other need one road between them, not two.
    if (!near || done.has(near.e.a) || done.has(near.e.b)) continue;
    const [a, b] = [nodes[near.e.a], nodes[near.e.b]];
    // At a junction close by rather than beside it: two that near would not become one.
    const foot = footOn(a, b, n);
    const p = [a, b].find((end) => dist(end, foot) < JUNCTION_M) ?? foot;
    const goesOn = ahead(near.e, 0.97);
    const to: Point = [Math.round(p.x * 10) / 10, Math.round(p.z * 10) / 10, Math.round(near.y * 100) / 100];
    for (const r of paths) {
      const last = r.points.length - 1;
      const i = [0, last].find((k) => Math.hypot(r.points[k][0] - n.x, r.points[k][1] - n.z) < 0.6 && Math.abs((r.points[k][2] ?? 0) - n.y) < 1);
      if (i === undefined) continue;
      // Where the road just goes on it is one piece up to there.
      const own = goesOn ? r.points.filter((_, k) => k !== i) : r.points;
      r.points = i === 0 ? [to, ...own] : [...own, to];
      done.add(n.id);
      joined.push({ x: n.x, z: n.z });
      break;
    }
  }
  return joined;
}

/** Brings raised roads that end just above the ground down to it. Returns where. */
function lowerEnds(paths: Road[], { bake }: Network): string[] {
  return endsInTheAir(bake).flatMap((n) => {
    if (n.y > LOW_END_M) return [];
    for (const r of paths) {
      const last = r.points.length - 1;
      const i = [0, last].find((k) => Math.hypot(r.points[k][0] - n.x, r.points[k][1] - n.z) < 0.6 && Math.abs((r.points[k][2] ?? 0) - n.y) < 1);
      if (i === undefined) continue;
      const [p, q] = [r.points[i], r.points[i === 0 ? 1 : last - 1]];
      if ((q[2] ?? 0) > MAX_GRADE * Math.hypot(p[0] - q[0], p[1] - q[1])) return [];
      r.points = r.points.map((x, k): Point => (k === i ? [x[0], x[1]] : x));
      return [spot(n)];
    }
    return [];
  });
}

export function repairRoads(level: { id: string; roads: { paths: Road[] } }, log: (line: string) => void): void {
  const look = () => lookAt(level);
  const { paths } = level.roads;
  let net = look();
  log(`before: ${count(net.bake)}`);

  const joined = joinEnds(paths, net);
  log(`joined: ${joined.map(spot).join(' ')}`);
  log(`led down to the ground: ${lowerEnds(paths, net).join(' ')}`);
  net = look();
  for (const group of cutOffStreets(net.bake)) {
    const roads = net.edges.filter((e) => group.includes(e.a));
    log(`cut off from every road, out: ${[...roads].reduce((s, e) => s + net.lengthOf(e), 0).toFixed(0)} m at ${spot(net.nodes[group[0]])}${roads.some((e) => net.kept.has(e)) ? ' KEPT: a mission needs it' : ''}`);
    if (!roads.some((e) => net.kept.has(e))) net.drop(roads);
  }
  level.roads.paths = cut(paths, net);
  log(`narrowed: ${narrow(level.roads.paths, look())}`);
  const first = structuredClone(level.roads.paths);
  level.roads.paths.forEach((road, i) => (road.from = i));

  for (const [go, mostM] of MOST_M.entries()) {
    net = look();
    const spots = realOverlaps(net.bake);
    if (spots.length || joined.length) levelForks(level.roads.paths, [...spots, ...joined]);
    net = look();
    log(`levelled: ${count(net.bake)}`);
    const faults = [
      ...realOverlaps(net.bake, LANE_EDGE_M).map((o) => ({ what: `${o.lengthM.toFixed(0)} m inside another road, ${o.worstM.toFixed(1)} m apart, ${spot(o)}`, roads: [o.over, o.under] })),
      ...endsInTheAir(net.bake).map((n) => ({ what: `ends ${n.y.toFixed(1)} m up ${spot(n)}`, roads: net.at.get(n.id)! })),
    ];
    const clears = (out: Set<CityRoadEdge>) => faults.filter((f) => f.roads.some((e) => out.has(e)) && !f.roads.some((e) => net.gone.has(e))).length;
    for (const { what, roads } of faults) {
      if (roads.some((e) => net.gone.has(e))) continue;
      const ways = roads.flatMap((e) => net.without(e, mostM) ?? []).sort((p, q) => p.lengthM / clears(p.roads) - q.lengthM / clears(q.roads));
      if (ways.length) net.drop(ways[0].roads);
      if (ways.length || go === MOST_M.length - 1) log(`${ways.length ? `out ${ways[0].lengthM.toFixed(0)} m` : 'LEFT'}: ${what}`);
    }
    if (!faults.length) break;
    level.roads.paths = cut(level.roads.paths, net);
    lowerEnds(level.roads.paths, look());
  }
  // What was levelled for the sake of a road that is gone now goes back to its height.
  level.roads.paths = level.roads.paths.map(({ from, points }) => between(first[from as number], points[0], points[points.length - 1]));
  lowerEnds(level.roads.paths, look());
  for (let go = 0; go < 4; go++) {
    const spots = realOverlaps(look().bake);
    if (!spots.length && go > 0) break;
    levelForks(level.roads.paths, [...spots, ...joined]);
    log(`narrowed: ${narrow(level.roads.paths, look())}`);
  }
  for (const [x, z, y] of BY_HAND[level.id] ?? []) {
    let set = 0;
    for (const road of level.roads.paths) road.points = road.points.map((p): Point => (Math.hypot(p[0] - x, p[1] - z) < 1.2 && Math.abs((p[2] ?? 0) - y) < 2.5 ? (set++, y ? [p[0], p[1], y] : [p[0], p[1]]) : p));
    if (!set) log(`no point to set at (${x},${z})`);
  }
  // Side by side at one height, two roads may not share a lane.
  level.roads.paths = separateRoads(level.roads.paths);
  clearJoins(level, log);
  net = look();
  for (const o of realOverlaps(net.bake)) log(`still ${o.lengthM.toFixed(0)} m inside another road, ${o.worstM.toFixed(1)} m apart, ${spot(o)}`);
  log(`after: ${count(net.bake)}`);
}

/** The angles between two roads at which they part at a junction, not beside it. */
const PARTS_FROM_SIN = 0.35;
/** The edge is clear this far past the other road. */
const LANDING_M = 0.4;

/**
 * Where a road climbs from the very middle of a junction, its edge soon lies
 * over the lanes of the roads it meets there, and they seem to come out from
 * under it. This keeps it level until it is clear of them.
 */
export function clearJoins(level: { id: string; roads: { paths: Road[] } }, log: (line: string) => void): void {
  for (let go = 0; go < 5; go++) {
    const { bake, nodes, at } = lookAt(level);
    const all = roadOverlaps(bake);
    log(`roads that come out from under another: ${all.length} (${all.reduce((s, o) => s + o.lengthM, 0).toFixed(0)} m)`);
    if (!all.length) break;
    const landings = new Map<string, Parameters<typeof addLandings>[1][number]>();
    for (const { over, under } of all) {
      const id = [over.a, over.b].find((n) => n === under.a || n === under.b);
      if (id === undefined) continue;
      const n = nodes[id];
      const way = (e: CityRoadEdge) => {
        const to = nodes[e.a === id ? e.b : e.a];
        return { ux: (to.x - n.x) / dist(n, to), uz: (to.z - n.z) / dist(n, to) };
      };
      for (const e of at.get(id)!) {
        const u = way(e);
        for (const other of at.get(id)!) {
          const v = way(other);
          const [sin, cos] = [Math.abs(u.ux * v.uz - u.uz * v.ux), u.ux * v.ux + u.uz * v.uz];
          if (e === other || sin < PARTS_FROM_SIN) continue;
          const clearM = (other.halfWidth + e.halfWidth * cos) / sin + LANDING_M;
          const key = `${id}/${e.a}-${e.b}`;
          if (clearM > (landings.get(key)?.clearM ?? 0)) landings.set(key, { x: n.x, z: n.z, y: nodeY(n), ...u, clearM });
        }
      }
    }
    const added = addLandings(level.roads.paths, [...landings.values()]);
    const { moved } = levelForks(level.roads.paths, all, true);
    log(`  ${added} points added, ${moved} heights changed`);
  }
}

function lookAt(level: { id: string; roads: { paths: Road[] } }): Network {
  const plain = { ...level, roads: { ...level.roads, paths: level.roads.paths.map(({ from: _, ...road }) => road) } };
  const parsed = parseContent(JSON.parse(JSON.stringify(plain)), 'level');
  if (!parsed.ok) throw new Error(parsed.errors.slice(0, 5).join('\n'));
  return new Network(bakeLevel(parsed.value as Level, GAME_CONTENT), parsed.value as Level);
}

function count(bake: CityBake): string {
  const bad = realOverlaps(bake);
  const { nodes, edges = [] } = bake.roadGraph;
  const km = edges.reduce((s, e) => s + dist(nodes[e.a], nodes[e.b]), 0) / 1000;
  return `${bad.length} stretches inside other roads (${bad.reduce((s, o) => s + o.lengthM, 0).toFixed(0)} m), ${endsInTheAir(bake).length} ends in the air, ${cutOffStreets(bake).length} cut-off groups, ${km.toFixed(1)} km`;
}

if (import.meta.main) {
  const file = `content/levels/${process.argv[2]}/level.json`;
  const level = JSON.parse(readFileSync(file, 'utf8'));
  const [out] = process.argv.slice(3).filter((a) => a !== '--joins');
  (process.argv.includes('--joins') ? clearJoins : repairRoads)(level, (line) => console.log(line));
  writeFileSync(out ?? file, formatContentJson(level));
}

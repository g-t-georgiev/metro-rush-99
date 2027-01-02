import type { DrivingRules } from '@metro/content';
import { clamp } from '../engine/math';
import { raycastWorld, StaticCollider } from '../engine/physics';
import type { CityRoadGraph } from '../game/cityBake';
import type { CitySim } from '../game/citySim';
import { patrolWays } from '../game/oneWay';
import type { MissionDefinition } from '../game/missions';
import type { RaceCourse } from '../game/raceGates';
import { distanceToEdge, edgeHeightAt, edgesNear } from '../game/roadNetwork';
import { planRoadRoute } from '../game/roadRoute';
import { roadsFor, shortcutPrice, usesShortcut } from '../game/shortcutRoads';

/*
 * The way an open race is driven, as points for the racing line: the course's
 * own roads, with a loop to swing round in where they turn back at a gate,
 * and the road on past the finish, where cars that are done roll out.
 */

interface Point {
  x: number;
  z: number;
}

/** The road into a gate and the one out this near to the same (the cosine between them) are a turn back. */
const TURN_BACK_DOT = 0.85;
/** How far from the gate the way in or out is looked at to tell. */
const TELL_M = 20;
/** The loop's far end is this far short of the gate, which a car passes well before its middle. */
const SHORT_M = 4;
/** A car's middle keeps this far from the edge of the asphalt in the loop. */
const EDGE_M = 2.4;
const LOOP_RADIUS_M = { min: 3.2, max: 8.5 };
/** In the loop cars keep this near to the line, m to either side. */
const LOOP_HALF_WIDTH_M = 2.2;
/** The way in and out runs over to the loop and back in this length. */
const SWING_M = 26;
/** How far to either side asphalt is looked for. */
const PROBE_M = 20;
/** The road is followed this far past the finish. */
export const RUN_OUT_M = 110;

export interface RaceLine {
  points: Point[];
  /** By gate, counted on over the laps: where the loop round it begins, if it has one. */
  loopStarts: ReadonlyMap<number, Point>;
  /** Half the width cars have near (x, z) where that is less than the road's, as in a loop; else Infinity. */
  halfWidthAt: (x: number, z: number) => number;
}

/** The unit direction from `a` to the point `dist` along `path` from its start. */
function directionAlong(path: readonly Point[], dist: number): Point | null {
  const [from] = path;
  if (!from) return null;
  let left = dist;
  let to = from;
  for (let i = 1; i < path.length && left > 0; i++) {
    const len = Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
    if (len < 1e-3) continue;
    const t = Math.min(1, left / len);
    to = { x: path[i - 1].x + (path[i].x - path[i - 1].x) * t, z: path[i - 1].z + (path[i].z - path[i - 1].z) * t };
    left -= len;
  }
  const len = Math.hypot(to.x - from.x, to.z - from.z);
  return len < 1 ? null : { x: (to.x - from.x) / len, z: (to.z - from.z) / len };
}

/** `path` without its first `dist` metres. */
function dropStart(path: readonly Point[], dist: number): Point[] {
  let left = dist;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len > left) return [{ x: a.x + ((b.x - a.x) * left) / len, z: a.z + ((b.z - a.z) * left) / len }, ...path.slice(i)];
    left -= len;
  }
  return path.slice(-1);
}

/** How much open asphalt there is from (x, z) along (dx, dz). */
function asphaltRoom(city: CitySim, x: number, z: number, dx: number, dz: number, scratch: StaticCollider[]): number {
  let room = 0;
  while (room < PROBE_M && city.getSurfaceAt(x + dx * (room + 0.5), z + dz * (room + 0.5)) === 'asphalt') room += 0.5;
  scratch.length = 0;
  const near = city.spatialGrid.queryRadius(x + (dx * room) / 2, z + (dz * room) / 2, room / 2 + 1, scratch);
  const hit = raycastWorld({ x, y: 0.75, z }, { x: dx, y: 0, z: dz }, room, near);
  return hit ? Math.min(room, hit.distance) : room;
}

/** The loop round which a car going `u` turns back before `gate`, in on its right and out on its right again. */
function turnLoop(city: CitySim, gate: Point, u: Point, scratch: StaticCollider[]): { points: Point[]; centre: Point; radius: number } {
  const n = { x: -u.z, z: u.x };
  const at = (back: number, side: number): Point => ({ x: gate.x - u.x * back + n.x * side, z: gate.z - u.z * back + n.z * side });
  let [lo, hi] = [-Infinity, Infinity];
  // The asphalt that is open along the whole loop.
  for (const back of [SHORT_M, SHORT_M + LOOP_RADIUS_M.max]) {
    const from = at(back, 0);
    lo = Math.max(lo, -asphaltRoom(city, from.x, from.z, -n.x, -n.z, scratch));
    hi = Math.min(hi, asphaltRoom(city, from.x, from.z, n.x, n.z, scratch));
  }
  const radius = clamp((hi - lo) / 2 - EDGE_M, LOOP_RADIUS_M.min, LOOP_RADIUS_M.max);
  const middle = (lo + hi) / 2;
  const back = SHORT_M + radius;
  const points: Point[] = [];
  for (let k = 0; k <= 6; k++) {
    const angle = (Math.PI * k) / 6;
    points.push(at(back - Math.sin(angle) * radius, middle + Math.cos(angle) * radius));
  }
  return { points, centre: at(back, middle), radius };
}

/** The road on from `from` for a car going `dir`: straight on where it can, for `RUN_OUT_M` or to the road's end. */
export function runOutPoints(graph: CityRoadGraph, from: Point, dir: Point): Point[] {
  const { nodes } = graph;
  let node = nodes[0];
  for (const n of nodes) if (Math.hypot(n.x - from.x, n.z - from.z) < Math.hypot(node.x - from.x, node.z - from.z)) node = n;
  const out: Point[] = [];
  let [cur, way, length] = [from, dir, 0];
  // The nearest junction may be the one just passed.
  if ((node.x - from.x) * dir.x + (node.z - from.z) * dir.z > 1) {
    out.push({ x: node.x, z: node.z });
    length = Math.hypot(node.x - from.x, node.z - from.z);
    cur = node;
  }
  const seen = new Set([node.id]);
  while (length < RUN_OUT_M) {
    let best: { id: number; to: Point; len: number; dot: number } | null = null;
    // With the traffic if there is such a way on, else any.
    for (const ids of [patrolWays(node), node.neighbors]) {
      for (const id of ids) {
        if (seen.has(id)) continue;
        const to = { x: nodes[id].x - cur.x, z: nodes[id].z - cur.z };
        const len = Math.hypot(to.x, to.z);
        const dot = len > 0 ? (to.x * way.x + to.z * way.z) / len : -1;
        if (dot > (best?.dot ?? 0.3)) best = { id, to, len, dot };
      }
      if (best) break;
    }
    if (!best) break;
    const part = Math.min(1, (RUN_OUT_M - length) / best.len);
    out.push({ x: cur.x + best.to.x * part, z: cur.z + best.to.z * part });
    length += best.len;
    way = { x: best.to.x / best.len, z: best.to.z / best.len };
    node = nodes[best.id];
    cur = node;
    seen.add(best.id);
  }
  return out;
}

/** The roads from gate to gate, one after the other over all laps. */
export const legsDriven = ({ legs, wrap, laps }: RaceCourse): RaceCourse['legs'] => (wrap ? [...legs, ...Array.from({ length: laps - 1 }, () => [wrap, ...legs.slice(1)]).flat()] : legs);

/** Starting a leg the other way than the car faces counts as this much more way, m. */
const TURN_ROUND_M = 60;

/** The height of the road whose middle is nearest to a point of the course. */
function roadHeightAt({ roadGraph: { nodes, edges = [] } }: CitySim, { x, z }: Point): number {
  let [y, near] = [0, Infinity];
  for (const e of edgesNear(nodes, edges, x, z)) {
    const off = distanceToEdge(nodes, e, x, z);
    if (off < near) [y, near] = [edgeHeightAt(nodes, e, x, z), off];
  }
  return y;
}

/**
 * The same roads as `legsDriven`, but from gate to gate by a shortcut drawn on the map where that saves as much as the
 * driver asks for. That is only the way they drive: the course, and how far along it somebody is, stay as they are.
 */
export function legsByShortcut(city: CitySim, course: RaceCourse, spawn: Readonly<MissionDefinition['spawn']>, rules: Readonly<Pick<DrivingRules, 'shortcuts'>>): (readonly Point[])[] {
  const roads = roadsFor(city, rules);
  const legs = legsDriven(course);
  if (!roads.ways) return legs.map((leg) => leg.points);
  let facing = { x: -Math.sin(spawn.yawRad), z: -Math.cos(spawn.yawRad) };
  return legs.map(({ points, lengthM }) => {
    const [from, to] = [points[0], points[points.length - 1]];
    const way = planRoadRoute(roads, from.x, from.z, to.x, to.z, 1, {
      from: roadHeightAt(city, from),
      to: roadHeightAt(city, to),
      shortcutM: shortcutPrice(rules),
      going: { ...facing, turnRoundM: TURN_ROUND_M },
    });
    const driven = [from, ...way.map(({ x, z }) => ({ x, z }))].filter((p, k, all) => k === 0 || Math.hypot(p.x - all[k - 1].x, p.z - all[k - 1].z) > 0.5);
    let wayM = 0;
    for (let k = 1; k < driven.length; k++) wayM += Math.hypot(driven[k].x - driven[k - 1].x, driven[k].z - driven[k - 1].z);
    const better = usesShortcut(roads, way.flatMap((p) => (p.node === undefined ? [] : [p.node]))) && wayM + shortcutPrice(rules) <= lengthM;
    const leg = better ? driven : points;
    const back = directionAlong([...leg].reverse(), TELL_M);
    if (back) facing = { x: -back.x, z: -back.z };
    return leg;
  });
}

/** The points an open race's line is drawn through, lap after lap; `legs` are the ways from gate to gate if they are not the course's own. */
export function raceLine(city: CitySim, course: RaceCourse, legs: readonly (readonly Point[])[] = legsDriven(course).map((leg) => leg.points)): RaceLine {
  const loops: { centre: Point; radius: number }[] = [];
  const loopStarts = new Map<number, Point>();
  const scratch: StaticCollider[] = [];
  const points: Point[] = [];
  let next = [...(legs[0] ?? [])];
  for (let i = 0; i < legs.length; i++) {
    const way = next;
    const gate = legs[i][legs[i].length - 1];
    const back = directionAlong([...legs[i]].reverse(), TELL_M);
    if (i === legs.length - 1) {
      points.push(...way);
      if (back) points.push(...runOutPoints(city.roadGraph, gate, { x: -back.x, z: -back.z }));
      break;
    }
    const on = directionAlong(legs[i + 1], TELL_M);
    if (back && on && back.x * on.x + back.z * on.z > TURN_BACK_DOT) {
      const loop = turnLoop(city, gate, { x: -back.x, z: -back.z }, scratch);
      loops.push(loop);
      loopStarts.set(i, loop.points[0]);
      const cut = SHORT_M + loop.radius + SWING_M;
      points.push(...dropStart([...way].reverse(), cut).reverse(), ...loop.points);
      next = dropStart(legs[i + 1], cut);
    } else {
      points.push(...way);
      next = legs[i + 1].slice(1);
    }
  }
  return {
    points,
    loopStarts,
    halfWidthAt: (x, z) => (loops.some((l) => Math.hypot(x - l.centre.x, z - l.centre.z) < l.radius + 2) ? LOOP_HALF_WIDTH_M : Infinity),
  };
}

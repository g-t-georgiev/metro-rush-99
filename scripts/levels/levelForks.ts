/*
 * Levels raised roads where they split and join. Two roads that part at a
 * shallow angle run side by side for a while, one's lanes over the other's
 * edge: as long as they do, both must be at one height, or the edge of the
 * higher one is a ledge in the lower one's lane. Only heights change, and long
 * stretches beside another road get points of their own to bend at.
 *
 *   bun scripts/levels/levelForks.ts <level id>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { formatContentJson } from '../../packages/content/src/index';

export interface ForkRoad {
  points: Array<[number, number] | [number, number, number]>;
  widthM?: number;
}

/** A road path's width when its file gives none. */
const DEFAULT_WIDTH_M = 20;
const MAX_GRADE = 0.112;
/** From one point to the next the grade changes by no more than this, or it was so before: no road gets humps. */
const MAX_BEND = 0.05;
/** New points are this far apart, and this far from every other road: closer ones would become one junction with it. */
const SPLIT_M = 12;
const SNAP_M = 4.6;
/** Roads side by side are compared every so many metres. */
const SAMPLE_M = 3;
/** A car's side keeps this far off the edge of its road. */
const LANE_EDGE_M = 1.2;
/** The slab at a road's end reaches about this far past it. */
const PAST_END_M = 6;
const RUNS_ON_M = 14;
/** Roads further apart in height than this pass over each other, and keep their distance (up to `KEEP_CLEAR_M`). */
const OVER_M = 3.2;
const KEEP_CLEAR_M = 5;
/** Roads joined within this far along the network belong to one fork. */
const FORK_M = 110;
/** Points at most this far apart in height at one place are one junction (`ROAD_LEVEL_M`). */
const LEVEL_M = 1.5;
const ROUNDS = 3000;
/** With places to work on there is less to settle. */
const SPOT_ROUNDS = 800;
/** Heights change up to this far from such a place. */
const SPOT_M = 130;
/** Up to this far from the junction where a ramp leaves a road, the two are kept level wherever they overlap, even if one was drawn far below the other. */
const PARTING_M = 90;
const PARTING_GAP_M = 6;
/**
 * Where two roads cannot be level all the way until they part, the last of it
 * is given up (what is still this far off after each go), so the rest can be.
 */
const GIVE_UP_M = [4, 2.5, 1.6, 1, 0.6, 0.35, 0];
/** Each round a height goes back this share of the way to where it was: only what has to move does. */
const HOMING = 0.01;
/** Where roads meet, no part of one may lie further than this over another (`clearJoins`); past that it looks like a road coming out from under it. */
const CLEAR_M = 0.3;
/** Pairs further apart than this are not one junction. */
const CLEAR_UP_TO_M = 2.4;
/** Heights change up to this far from such a junction, and the grade may change by this much at one point near it: the ramp starts there instead of at its middle. */
const CLEAR_SPOT_M = 90;
const CLEAR_BEND = 0.11;
/** An added point this near to the straight line between its neighbours is not needed. */
const SPARE_M = 0.06;

interface Seg {
  a: number;
  b: number;
  road: number;
  len: number;
  hw: number;
}

interface Pair {
  s: Seg;
  t: number;
  r: Seg;
  u: number;
  /** At most `gap` apart in height (`joints`, `level`), or at least that much with `s` on top (`over`). */
  gap: number;
}

/**
 * Gives the roads at `joins` a point where the edge of one is clear of the
 * other, so that it can run level up to there and climb only then.
 */
export function addLandings(roads: ForkRoad[], joins: ReadonlyArray<{ x: number; z: number; y: number; ux: number; uz: number; clearM: number }>): number {
  let added = 0;
  for (const { x, z, y, ux, uz, clearM } of joins) {
    for (const road of roads) {
      const { points } = road;
      const start = points.findIndex((p) => Math.hypot(p[0] - x, p[1] - z) < 0.6 && Math.abs((p[2] ?? 0) - y) < LEVEL_M);
      if (start < 0) continue;
      const way = [1, -1].find((d) => {
        const q = points[start + d];
        const l = q && Math.hypot(q[0] - x, q[1] - z);
        return l && ((q[0] - x) * ux + (q[1] - z) * uz) / l > 0.98;
      });
      if (!way) continue;
      let left = clearM;
      for (let i = start; points[i + way]; i += way) {
        const [p, q] = [points[i], points[i + way]];
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (left > l) {
          left -= l;
          continue;
        }
        const to = (k: number, digits: number) => Math.round(((p[k] ?? 0) + ((q[k] ?? 0) - (p[k] ?? 0)) * (left / l)) * digits) / digits;
        const at: [number, number, number] = [to(0, 10), to(1, 10), to(2, 100)];
        // Nearer to another point it would become one with it.
        if (roads.some((r) => r.points.some((o) => Math.hypot(o[0] - at[0], o[1] - at[1]) < SNAP_M && Math.abs((o[2] ?? 0) - at[2]) < LEVEL_M))) break;
        points.splice(way > 0 ? i + 1 : i, 0, at[2] ? at : [at[0], at[1]]);
        added++;
        break;
      }
    }
  }
  return added;
}

/** Changes the heights of `roads` in place, only round `spots` if there are any. Returns the worst ledge in a lane before and after. */
export function levelForks(roads: ForkRoad[], spots?: ReadonlyArray<{ x: number; z: number }>, clearJoins = false, limits = { grade: MAX_GRADE, bend: MAX_BEND }): { before: number; after: number; moved: number; left: number; of: number } {
  const len = (p: readonly number[], q: readonly number[]) => Math.hypot(q[0] - p[0], q[1] - p[1]);
  const footOn = (x: number, z: number, p: readonly number[], q: readonly number[]) => {
    const [dx, dz] = [q[0] - p[0], q[1] - p[1]];
    const u = Math.max(0, Math.min(1, ((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz || 1)));
    return { u, d: Math.hypot(p[0] + dx * u - x, p[1] + dz * u - z) };
  };
  const up = (p: readonly number[]) => p[2] ?? 0;
  const rounds = spots ? SPOT_ROUNDS : ROUNDS;
  const nearSpot = (x: number, z: number) => !spots || spots.some((s) => Math.hypot(s.x - x, s.z - z) < (clearJoins ? CLEAR_SPOT_M : SPOT_M));

  // 1. Points of their own for long stretches that run beside another road.
  const given = new Set(roads.flatMap((r) => r.points));
  const pieces = roads.flatMap((r, road) => r.points.slice(1).map((q, i) => ({ p: r.points[i], q, road, hw: (r.widthM ?? DEFAULT_WIDTH_M) / 2 })));
  const cell = 60;
  const grid = new Map<string, typeof pieces>();
  for (const s of pieces) {
    for (let i = Math.floor((Math.min(s.p[0], s.q[0]) - 20) / cell); i <= (Math.max(s.p[0], s.q[0]) + 20) / cell; i++)
      for (let j = Math.floor((Math.min(s.p[1], s.q[1]) - 20) / cell); j <= (Math.max(s.p[1], s.q[1]) + 20) / cell; j++) {
        const k = `${i},${j}`;
        (grid.get(k) ?? grid.set(k, []).get(k)!).push(s);
      }
  }
  const near = (x: number, z: number) => grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? [];
  roads.forEach((r, road) => {
    r.points = r.points.flatMap((q, i): ForkRoad['points'] => {
      if (i === 0) return [q];
      const p = r.points[i - 1];
      const n = Math.round(len(p, q) / SPLIT_M);
      if (n < 2 || Math.max(up(p), up(q)) <= 0.3) return [q];
      const out: ForkRoad['points'] = [];
      for (let k = 1; k < n; k++) {
        const at = (c: number) => (p[c] ?? 0) + ((q[c] ?? 0) - (p[c] ?? 0)) * (k / n);
        const [x, z, y] = [at(0), at(1), at(2)];
        if (!nearSpot(x, z)) continue;
        let beside = false;
        let clear = true;
        for (const s of near(x, z)) {
          if (s.road === road && (s.p === p || s.q === q)) continue;
          const f = footOn(x, z, s.p, s.q);
          const gap = Math.abs(up(s.p) + (up(s.q) - up(s.p)) * f.u - y);
          if (f.d < SNAP_M && gap < OVER_M) clear = false;
          if (f.d < s.hw + (r.widthM ?? DEFAULT_WIDTH_M) / 2 + SPLIT_M && gap < OVER_M) beside = true;
        }
        if (beside && clear) out.push([Math.round(x * 10) / 10, Math.round(z * 10) / 10, Math.round(y * 10) / 10]);
      }
      return [...out, q];
    });
  });

  // 2. One height per place and level.
  const ys: number[] = [];
  const at: Array<[number, number]> = [];
  const places = new Map<string, number[]>();
  const ids = roads.map((r) =>
    r.points.map((p) => {
      const key = `${Math.round(p[0] * 5)},${Math.round(p[1] * 5)}`;
      const list = places.get(key) ?? places.set(key, []).get(key)!;
      let id = list.find((i) => Math.abs(ys[i] - up(p)) < LEVEL_M);
      if (id === undefined) {
        id = ys.length;
        ys.push(up(p));
        at.push([p[0], p[1]]);
        list.push(id);
      }
      return id;
    }),
  );
  const segs: Seg[] = roads.flatMap((r, road) =>
    ids[road].slice(1).flatMap((b, i) => {
      const a = ids[road][i];
      const l = len(at[a], at[b]);
      return l < 0.3 ? [] : [{ a, b, road, len: l, hw: (r.widthM ?? DEFAULT_WIDTH_M) / 2 }];
    }),
  );
  const old = [...ys];
  // The ground stays the ground, but a ramp may come down a little further on.
  const uses = new Map<number, number>();
  for (const list of ids) for (const id of new Set(list)) uses.set(id, (uses.get(id) ?? 0) + 1);
  const raised = ys.map((y) => y > 0.05);
  for (const list of ids) {
    const foot = list.filter((id, i) => ys[id] <= 0.05 && uses.get(id) === 1 && [i - 2, i - 1, i + 1, i + 2].some((k) => list[k] !== undefined && ys[list[k]] > 0.05));
    for (const id of foot) raised[id] = true;
  }
  at.forEach(([x, z], i) => (raised[i] &&= nearSpot(x, z)));
  const links = new Map<number, Array<{ to: number; len: number }>>();
  const link = (a: number, b: number, l: number) => {
    (links.get(a) ?? links.set(a, []).get(a)!).push({ to: b, len: l });
    (links.get(b) ?? links.set(b, []).get(b)!).push({ to: a, len: l });
  };
  for (const s of segs) link(s.a, s.b, s.len);

  // 3. What has to hold between two roads.
  const segGrid = new Map<string, Seg[]>();
  for (const s of segs) {
    const [p, q] = [at[s.a], at[s.b]];
    for (let i = Math.floor((Math.min(p[0], q[0]) - 32) / cell); i <= (Math.max(p[0], q[0]) + 32) / cell; i++)
      for (let j = Math.floor((Math.min(p[1], q[1]) - 32) / cell); j <= (Math.max(p[1], q[1]) + 32) / cell; j++) {
        const k = `${i},${j}`;
        (segGrid.get(k) ?? segGrid.set(k, []).get(k)!).push(s);
      }
  }
  const height = (s: Seg, t: number, y = ys) => y[s.a] + (y[s.b] - y[s.a]) * t;
  // A road that ends part way along another, or crosses it at its height, is joined to it there.
  const joints: Pair[] = [];
  for (const s of segs) {
    for (const [id, t] of [
      [s.a, 0],
      [s.b, 1],
    ] as const) {
      for (const r of segGrid.get(`${Math.floor(at[id][0] / cell)},${Math.floor(at[id][1] / cell)}`) ?? []) {
        if (r.a === id || r.b === id || r === s) continue;
        const f = footOn(at[id][0], at[id][1], at[r.a], at[r.b]);
        if (f.d > 4 || Math.abs(height(r, f.u) - ys[id]) > LEVEL_M) continue;
        joints.push({ s, t, r, u: f.u, gap: Math.abs(height(r, f.u) - ys[id]) });
        link(id, f.u < 0.5 ? r.a : r.b, f.d + Math.min(f.u, 1 - f.u) * r.len);
      }
    }
  }
  for (const s of segs) {
    const [p, q] = [at[s.a], at[s.b]];
    const met = new Set<Seg>();
    for (let k = 0; k <= Math.ceil(s.len / 30); k++) {
      const t = k / Math.ceil(s.len / 30);
      for (const r of segGrid.get(`${Math.floor((p[0] + (q[0] - p[0]) * t) / cell)},${Math.floor((p[1] + (q[1] - p[1]) * t) / cell)}`) ?? []) met.add(r);
    }
    for (const r of met) {
      if (r.road <= s.road || r.a === s.a || r.a === s.b || r.b === s.a || r.b === s.b) continue;
      const [v, w] = [at[r.a], at[r.b]];
      const den = (q[0] - p[0]) * (w[1] - v[1]) - (q[1] - p[1]) * (w[0] - v[0]);
      if (Math.abs(den) < 1e-9) continue;
      const t = ((v[0] - p[0]) * (w[1] - v[1]) - (v[1] - p[1]) * (w[0] - v[0])) / den;
      const u = ((v[0] - p[0]) * (q[1] - p[1]) - (v[1] - p[1]) * (q[0] - p[0])) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const gap = Math.abs(height(s, t) - height(r, u));
      if (gap > LEVEL_M) continue;
      joints.push({ s, t, r, u, gap });
      link(t < 0.5 ? s.a : s.b, u < 0.5 ? r.a : r.b, Math.min(t, 1 - t) * s.len + Math.min(u, 1 - u) * r.len);
    }
  }
  const reach = (from: number) => {
    const way = new Map([[from, 0]]);
    const open = [from];
    for (let id = open.shift(); id !== undefined; id = open.shift()) {
      for (const { to, len: l } of links.get(id) ?? []) {
        const d = way.get(id)! + l;
        if (d >= FORK_M || d >= (way.get(to) ?? Infinity)) continue;
        way.set(to, d);
        open.push(to);
      }
    }
    return way;
  };
  const reaches = new Map<number, Map<number, number>>();
  const joined = (s: Seg, r: Seg) => {
    let way = reaches.get(s.a);
    if (!way) reaches.set(s.a, (way = reach(s.a)));
    return way.has(r.a) || way.has(r.b);
  };
  /** Whether the road goes on from that point to `s` in a few metres, so that nothing ends there. */
  const runsOn = (s: Seg, id: number) =>
    [s.a, s.b].some((from) => {
      let way = reaches.get(from);
      if (!way) reaches.set(from, (way = reach(from)));
      return (way.get(id) ?? Infinity) < RUNS_ON_M;
    });
  /** Whether both spots are about equally far from a junction the two roads part at: one is a ramp of the other there. */
  const parting = (s: Seg, t: number, r: Seg, u: number) => {
    const way = (g: Seg, v: number) => {
      const out = new Map<number, number>();
      for (const [id, l] of [
        [g.a, v * g.len],
        [g.b, (1 - v) * g.len],
      ]) {
        let w = reaches.get(id);
        if (!w) reaches.set(id, (w = reach(id)));
        for (const [to, d] of w) if (d + l < (out.get(to) ?? Infinity)) out.set(to, d + l);
      }
      return out;
    };
    const [p, q] = [way(s, t), way(r, u)];
    for (const [id, d] of p) if (d < PARTING_M && Math.abs(d - (q.get(id) ?? Infinity)) < 6) return true;
    return false;
  };
  /** Where something is being put right, a road that passes under another gets all the room it needs. */
  const clearance = (gap: number) => (spots && gap > OVER_M ? KEEP_CLEAR_M + 0.05 : Math.min(gap, KEEP_CLEAR_M));
  let level: Pair[] = [];
  const over: Pair[] = [];
  const lanes: Pair[] = [];
  for (const s of segs) {
    const [p, q] = [at[s.a], at[s.b]];
    const n = Math.max(1, Math.round(s.len / SAMPLE_M));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const [x, z] = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      for (const r of segGrid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? []) {
        if (r === s || (!raised[s.a] && !raised[s.b] && !raised[r.a] && !raised[r.b])) continue;
        const f = footOn(x, z, at[r.a], at[r.b]);
        if (f.d > s.hw + r.hw - LANE_EDGE_M || ((f.u === 0 || f.u === 1) && f.d > (runsOn(s, f.u === 0 ? r.a : r.b) ? 1 : PAST_END_M))) continue;
        const gap = height(s, t) - height(r, f.u);
        if (Math.abs(gap) < LEVEL_M || (Math.abs(gap) < OVER_M && joined(s, r)) || (Math.abs(gap) < PARTING_GAP_M && parting(s, t, r, f.u))) {
          const pair = { s, t, r, u: f.u, gap: 0 };
          level.push(pair);
          lanes.push(pair);
        } else if (gap > 1) over.push({ s, t, r, u: f.u, gap: clearance(gap) });
        else if (gap < -1) over.push({ s: r, t: f.u, r: s, u: t, gap: clearance(-gap) });
      }
    }
  }
  // Where roads meet, the surface of one all the way across, not only its middle, against the others over or under it.
  const covers: Pair[] = [];
  if (clearJoins) {
    for (const r of segs) {
      const [p, q] = [at[r.a], at[r.b]];
      const [ux, uz] = [(q[0] - p[0]) / r.len, (q[1] - p[1]) / r.len];
      const n = Math.max(1, Math.round(r.len / 1.5));
      for (let k = 0; k <= n; k++) {
        for (const side of [-1, -0.5, 0, 0.5, 1]) {
          const u = k / n;
          const [x, z] = [p[0] + ux * r.len * u - uz * r.hw * side, p[1] + uz * r.len * u + ux * r.hw * side];
          if (!nearSpot(x, z)) continue;
          for (const s of segGrid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? []) {
            if (s === r || (!raised[s.a] && !raised[s.b] && !raised[r.a] && !raised[r.b])) continue;
            const f = footOn(x, z, at[s.a], at[s.b]);
            if (f.d > s.hw || f.u === 0 || f.u === 1) continue;
            if (Math.abs(height(s, f.u) - height(r, u)) < CLEAR_UP_TO_M) covers.push({ s, t: f.u, r, u, gap: CLEAR_M });
          }
        }
      }
    }
  }
  const worst = (y: number[]) => lanes.reduce((w, c) => Math.max(w, Math.abs(height(c.s, c.t, y) - height(c.r, c.u, y))), 0);
  const before = worst(ys);

  // A narrow ramp gives way to the wide road it leaves.
  const ease = ys.map((_, i): number => (raised[i] ? 1 : 0));
  for (const s of segs) for (const i of [s.a, s.b]) ease[i] = Math.min(ease[i], (4 / Math.max(4, s.hw)) ** 2);
  // Along each road, how much its grade may change at every point.
  const bends = roads.flatMap((_, road) => {
    const own = segs.filter((s) => s.road === road);
    return own.slice(1).flatMap((t, i) => {
      const s = own[i];
      if (s.b !== t.a) return [];
      const was = Math.abs((ys[t.b] - ys[t.a]) / t.len - (ys[s.b] - ys[s.a]) / s.len);
      return [{ a: s.a, b: s.b, c: t.b, s: s.len, t: t.len, most: Math.max(clearJoins && nearSpot(...at[s.b]) ? CLEAR_BEND : limits.bend, was) }];
    });
  });

  const free = (s: Seg) => raised[s.a] || raised[s.b];
  const keep = (c: Pair) => free(c.s) || free(c.r);
  level = level.filter(keep);
  const overs = over.filter(keep);
  const joins = joints.filter(keep);
  const slopes = segs.filter(free);
  const turns = bends.filter((b) => raised[b.a] || raised[b.b] || raised[b.c]);

  // 4. Every rule in turn moves the points it is about just as far as it needs, until they all agree.
  const push = (parts: ReadonlyArray<readonly [number, number]>, by: number) => {
    let sum = 0;
    for (const [id, w] of parts) sum += w * w * ease[id];
    if (sum < 1e-9) return;
    for (const [id, w] of parts) if (raised[id]) ys[id] = Math.max(0, ys[id] + (w * ease[id] * by) / sum);
  };
  const pull = (c: Pair, by: number) =>
    push(
      [
        [c.s.a, 1 - c.t],
        [c.s.b, c.t],
        [c.r.a, c.u - 1],
        [c.r.b, -c.u],
      ],
      by,
    );
  const grade = slopes.map((s) => Math.max(limits.grade, Math.min(0.1195, Math.abs(ys[s.b] - ys[s.a]) / s.len)));
  for (let round = 0; round < rounds * GIVE_UP_M.length; round++) {
    if (round > 0 && round % rounds === 0) {
      const most = GIVE_UP_M[round / rounds - 1];
      level = level.filter((c) => Math.abs(height(c.s, c.t) - height(c.r, c.u)) < most);
    }
    // The last go is for the rules that may not be broken.
    const soft = round < rounds * (GIVE_UP_M.length - 0.5);
    if (soft) for (let i = 0; i < ys.length; i++) ys[i] += (old[i] - ys[i]) * HOMING;
    if (soft) for (const c of level) pull(c, (height(c.r, c.u) - height(c.s, c.t)) * 0.5);
    for (const c of overs) {
      const gap = height(c.s, c.t) - height(c.r, c.u);
      if (gap < c.gap) pull(c, c.gap - gap);
    }
    for (const c of clearJoins ? [...joins, ...covers] : joins) {
      const gap = height(c.s, c.t) - height(c.r, c.u);
      if (Math.abs(gap) > c.gap) pull(c, Math.sign(gap) * c.gap - gap);
    }
    for (const { a, b, c, s, t, most } of turns) {
      const bend = (ys[c] - ys[b]) / t - (ys[b] - ys[a]) / s;
      if (Math.abs(bend) > most)
        push(
          [
            [c, 1 / t],
            [b, -1 / t - 1 / s],
            [a, 1 / s],
          ],
          Math.sign(bend) * most - bend,
        );
    }
    slopes.forEach((s, i) => {
      const rise = ys[s.b] - ys[s.a];
      const most = grade[i] * s.len;
      if (Math.abs(rise) > most)
        push(
          [
            [s.b, 1],
            [s.a, -1],
          ],
          Math.sign(rise) * most - rise,
        );
    });
  }
  let moved = 0;
  ys.forEach((y, i) => {
    ys[i] = Math.abs(y - old[i]) < (old[i] > 0.05 ? 0.03 : 0.12) ? old[i] : Math.round(y * 100) / 100;
    if (ys[i] !== old[i]) moved++;
  });
  roads.forEach((r, road) => {
    const kept: ForkRoad['points'] = [];
    let last = 0;
    const y = (i: number) => (raised[ids[road][i]] ? ys[ids[road][i]] : up(r.points[i]));
    /** Whether the points between two others lie on the line between them. */
    const straight = (i: number, j: number) => {
      const [p, q] = [r.points[i], r.points[j]];
      for (let k = i + 1; k < j; k++) if (Math.abs(y(i) + (y(j) - y(i)) * (len(p, r.points[k]) / len(p, q)) - y(k)) > SPARE_M) return false;
      return true;
    };
    r.points.forEach((p, i) => {
      const spare = !given.has(p) && uses.get(ids[road][i]) === 1 && i + 1 < r.points.length && straight(last, i + 1);
      if (spare) return;
      last = i;
      kept.push(raised[ids[road][i]] && ys[ids[road][i]] !== up(p) ? [p[0], p[1], ys[ids[road][i]]] : p);
    });
    r.points = kept;
  });
  return { before, after: worst(ys), moved, left: lanes.filter((c) => Math.abs(height(c.s, c.t) - height(c.r, c.u)) > 0.15).length, of: lanes.length };
}

if (import.meta.main) {
  const id = process.argv[2];
  const file = `content/levels/${id}/level.json`;
  const level = JSON.parse(readFileSync(file, 'utf8'));
  console.log(id, levelForks(level.roads.paths));
  writeFileSync(file, formatContentJson(level));
}

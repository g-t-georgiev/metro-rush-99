/*
 * Straightens out the heights of roads imported from OpenStreetMap: ramps
 * steeper than a car should meet and decks too low over the road below. The
 * map only says which road is on top, so the import guesses, and here and
 * there guesses badly.
 */
import { simplify } from '../../src/editor/osm/geometry';

export interface HeightRoad {
  points: Array<[number, number] | [number, number, number]>;
}

const MAX_GRADE = 0.12;
/** New ramps are a little gentler than the limit, so rounding cannot push them over. */
const RAMP_GRADE = 0.112;
const CLEARANCE_M = 4.5;
const DECK_GAP_M = 5.2;
const MAX_Y = 24;
const SPLIT_M = 20;

interface Crossing {
  a: number;
  ta: number;
  b: number;
  tb: number;
}

/**
 * Changes only roads from index `firstNew` on. Every fix is tried both ways
 * (bring the high side down, or the low side up) and kept only when fewer
 * faults are left, counting roads that would come apart where they met.
 * Returns how many faults there were and are.
 */
export function fixRoadHeights(roads: HeightRoad[], firstNew: number): { before: number; after: number } {
  // Long stretches get points of their own, so a ramp can start where it has to.
  const near = roads.flatMap((r) => r.points.filter((p) => (p[2] ?? 0) > 0));
  roads.forEach((r, ri) => {
    if (ri < firstNew || !r.points.some((p) => near.some((q) => Math.abs(p[0] - q[0]) < 150 && Math.abs(p[1] - q[1]) < 150))) return;
    r.points = r.points.flatMap((b, i): HeightRoad['points'] => {
      if (i === 0) return [b];
      const a = r.points[i - 1];
      const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / SPLIT_M));
      const mix = (k: number, t: number) => (a[k] ?? 0) + ((b[k] ?? 0) - (a[k] ?? 0)) * t;
      return Array.from({ length: n }, (_, k) => (k === n - 1 ? b : [mix(0, (k + 1) / n), mix(1, (k + 1) / n), mix(2, (k + 1) / n)]));
    });
  });
  // Points that lie on each other at one height are one point: they move together.
  const ids = new Map<string, number>();
  const xs: number[] = [];
  const zs: number[] = [];
  let y: number[] = [];
  const fixed: boolean[] = [];
  const idsOf = roads.map((r, ri) =>
    r.points.map((p) => {
      const key = `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)},${Math.round((p[2] ?? 0) / 2)}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = xs.length;
        ids.set(key, id);
        xs.push(p[0]);
        zs.push(p[1]);
        y.push(p[2] ?? 0);
        fixed.push(false);
      }
      if (ri < firstNew) fixed[id] = true;
      return id;
    }),
  );
  const segs: Array<{ a: number; b: number; road: number; len: number }> = [];
  const links = new Map<number, Array<{ to: number; len: number }>>();
  idsOf.forEach((list, road) => {
    for (let i = 1; i < list.length; i++) {
      const [a, b] = [list[i - 1], list[i]];
      const len = Math.hypot(xs[b] - xs[a], zs[b] - zs[a]);
      if (len < 0.5) continue;
      segs.push({ a, b, road, len });
      (links.get(a) ?? links.set(a, []).get(a)!).push({ to: b, len });
      (links.get(b) ?? links.set(b, []).get(b)!).push({ to: a, len });
    }
  });

  // Where roads cross, and where one ends part way along another: neither moves in plan.
  const crossings: Crossing[] = [];
  const rests: Crossing[] = [];
  const CELL = 60;
  const grid = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (let cx = Math.floor(Math.min(xs[s.a], xs[s.b]) / CELL); cx <= Math.floor(Math.max(xs[s.a], xs[s.b]) / CELL); cx++)
      for (let cz = Math.floor(Math.min(zs[s.a], zs[s.b]) / CELL); cz <= Math.floor(Math.max(zs[s.a], zs[s.b]) / CELL); cz++) {
        const k = `${cx},${cz}`;
        (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
      }
  });
  const seen = new Set<number>();
  for (const cell of grid.values()) {
    for (const i of cell) {
      for (const j of cell) {
        if (j <= i || seen.has(i * segs.length + j)) continue;
        seen.add(i * segs.length + j);
        const [s, t] = [segs[i], segs[j]];
        if ((s.road < firstNew && t.road < firstNew) || s.a === t.a || s.a === t.b || s.b === t.a || s.b === t.b) continue;
        const rx = xs[s.b] - xs[s.a];
        const rz = zs[s.b] - zs[s.a];
        const qx = xs[t.b] - xs[t.a];
        const qz = zs[t.b] - zs[t.a];
        const den = rx * qz - rz * qx;
        if (Math.abs(den) < 1e-9) continue;
        const ta = ((xs[t.a] - xs[s.a]) * qz - (zs[t.a] - zs[s.a]) * qx) / den;
        const tb = ((xs[t.a] - xs[s.a]) * rz - (zs[t.a] - zs[s.a]) * rx) / den;
        const padA = 1.5 / s.len;
        const padB = 1.5 / t.len;
        if (ta < -padA || ta > 1 + padA || tb < -padB || tb > 1 + padB) continue;
        const c = { a: i, ta: Math.max(0, Math.min(1, ta)), b: j, tb: Math.max(0, Math.min(1, tb)) };
        const meet = Math.abs(at(c.a, c.ta) - at(c.b, c.tb)) < 1.5;
        (meet ? rests : crossings).push(c);
      }
    }
  }
  function at(seg: number, t: number): number {
    const s = segs[seg];
    return y[s.a] + (y[s.b] - y[s.a]) * t;
  }
  const gapOf = (c: Crossing) => at(c.a, c.ta) - at(c.b, c.tb);
  const isSteep = (s: (typeof segs)[number]) => s.road >= firstNew && Math.abs(y[s.b] - y[s.a]) / s.len > MAX_GRADE + 0.001;
  const isLow = (c: Crossing) => Math.abs(gapOf(c)) > 0.3 && Math.abs(gapOf(c)) < CLEARANCE_M;
  const isApart = (c: Crossing) => Math.abs(gapOf(c)) > 1.2;
  const faults = () => segs.filter(isSteep).length + crossings.filter(isLow).length + rests.filter(isApart).length * 3;

  /** Moves point `id` to `to` and everything joined to it as far as the grade allows, first `at` it. */
  const pull = (sources: Array<[number, number]>) => {
    const queue: number[] = [];
    for (const [id, to] of sources) {
      if (fixed[id]) continue;
      y[id] = Math.max(0, Math.min(MAX_Y, to));
      queue.push(id);
    }
    const moved = new Set(queue);
    for (let n = 0; queue.length && n < 4000; n++) {
      const id = queue.shift()!;
      for (const { to, len } of links.get(id) ?? []) {
        if (fixed[to]) continue;
        const next = Math.max(y[id] - RAMP_GRADE * len, Math.min(y[id] + RAMP_GRADE * len, y[to]));
        if (Math.abs(next - y[to]) < 0.02 || (sources.some(([s]) => s === to) && moved.has(to))) continue;
        y[to] = next;
        moved.add(to);
        queue.push(to);
      }
      // A road that ends on a moved one goes with it.
      for (const c of rests) {
        for (const [on, tOn, by, tBy] of [
          [c.a, c.ta, c.b, c.tb],
          [c.b, c.tb, c.a, c.ta],
        ] as const) {
          if (segs[on].a !== id && segs[on].b !== id) continue;
          const end = tBy < 0.5 ? segs[by].a : segs[by].b;
          const want = at(on, tOn);
          if ((tBy > 0.02 && tBy < 0.98) || fixed[end] || moved.has(end) || Math.abs(y[end] - want) < 0.3) continue;
          y[end] = want;
          moved.add(end);
          queue.push(end);
        }
      }
    }
  };

  const repairs = (): Array<Array<[number, number]>> => {
    const moves: Array<Array<[number, number]>> = [];
    for (const s of segs.filter(isSteep)) {
      const [low, high] = y[s.a] < y[s.b] ? [s.a, s.b] : [s.b, s.a];
      const [a, b] = [y[low], y[high]];
      moves.push([[high, a + RAMP_GRADE * s.len]], [[low, b - RAMP_GRADE * s.len]], [[low, a], [high, a]], [[low, b], [high, b]]);
    }
    for (const c of crossings.filter(isLow)) {
      const [up, down] = gapOf(c) > 0 ? [c.a, c.b] : [c.b, c.a];
      const [tu, td] = gapOf(c) > 0 ? [c.ta, c.tb] : [c.tb, c.ta];
      const [hi, lo] = [at(up, tu), at(down, td)];
      const lift = lo + DECK_GAP_M - hi;
      const drop = Math.max(0, lo - (hi - DECK_GAP_M));
      const [u, d] = [segs[up], segs[down]];
      moves.push(
        [[u.a, y[u.a] + lift], [u.b, y[u.b] + lift]],
        [[d.a, y[d.a] - drop], [d.b, y[d.b] - drop]],
        [[d.a, 0], [d.b, 0]],
        [[u.a, 0], [u.b, 0], [d.a, 0], [d.b, 0]],
      );
    }
    return moves;
  };

  const before = faults();
  let left = before;
  for (let round = 0; round < 12 && left > 0; round++) {
    const start = left;
    for (const move of repairs()) {
      const kept = [...y];
      pull(move);
      const now = faults();
      if (now < left) {
        left = now;
        continue;
      }
      // Not better by itself: it may be with one more.
      const once = [...y];
      let better: number[] | null = null;
      if (now <= left + 3) {
        for (const second of repairs()) {
          y = [...once];
          pull(second);
          const n = faults();
          if (n < left) {
            left = n;
            better = [...y];
          }
        }
      }
      y = better ?? kept;
    }
    if (left === start) break;
  }

  roads.forEach((r, ri) => {
    if (ri < firstNew) return;
    const pts = r.points.map((p, i) => [p[0], p[1], y[idsOf[ri][i]]]);
    const r1 = (v: number) => Math.round(v * 10) / 10;
    r.points = simplify(pts, 0.4).map((p) => (p[2] >= 0.3 ? [r1(p[0]), r1(p[1]), r1(p[2])] : [r1(p[0]), r1(p[1])]));
  });
  return { before, after: left };
}

import { looksOf } from '@metro/sim/game/cityBake';
import { describe, expect, test } from 'bun:test';
import { bakeLevel, type CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { roundDeckBends } from '@metro/sim/game/deckBends';
import { bakeDeckRibbons, easeDeckWidths, insideRibbon, ribbonPoint } from '@metro/sim/game/deckRibbon';
import { LONE_RAIL_GAP_M, LONE_RAIL_M, RAIL_VIS_W } from '@metro/sim/game/roadDecks';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';

/** Corners of two raised roads that run on into each other may lie this far apart where they meet. */
const CORNER_M = 0.05;
/** Hairpins and pieces too short to end on a slant, which keep a slab between them: they may only get fewer. */
const NOT_JOINED: Record<string, number> = { midtown: 5, chicago: 11 };
/** Bends of more than 20 degrees left, where there is no room to round them: they may only get fewer. */
const SHARP: Record<string, number> = { midtown: 7, chicago: 28 };

interface Point {
  x: number;
  z: number;
}
const apart = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.z - q.z);

function wayTo(p: Point, a: Point, b: Point): number {
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z);
}

for (const id of ['midtown', 'chicago']) {
  describe(`the raised roads of ${id}`, () => {
    const bake = bakeLevel(getLevel(id), GAME_CONTENT);
    const { nodes } = bake.roadGraph;

    test('run on into each other without a corner that sticks out', () => {
      const at = new Map<number, CityRoadEdge[]>();
      for (const e of looksOf(bake).deckRibbons.keys()) for (const n of [e.a, e.b]) at.set(n, [...(at.get(n) ?? []), e]);
      const out: string[] = [];
      let joints = 0;
      let kept = 0;
      let sharp = 0;
      for (const [n, roads] of at) {
        if (roads.length !== 2 || nodes[n].neighbors.length !== 2) continue;
        const corners = roads.map((e) => {
          const ribbon = looksOf(bake).deckRibbons.get(e)!;
          const end = e.a === n ? 0 : 1;
          return { ribbon, joined: ribbon.joined[end], left: ribbonPoint(ribbon, end === 0 ? -1 : 1, end), right: ribbonPoint(ribbon, end === 0 ? 1 : -1, end) };
        });
        if (!corners.every((c) => c.joined)) {
          kept++;
          continue;
        }
        joints++;
        const [p, q] = corners;
        if (Math.max(apart(p.left, q.right), apart(p.right, q.left)) > CORNER_M) out.push(`${Math.round(nodes[n].x)}, ${Math.round(nodes[n].z)}`);
        if (Math.abs(p.ribbon.ux * q.ribbon.ux + p.ribbon.uz * q.ribbon.uz) < Math.cos((20 * Math.PI) / 180)) sharp++;
      }
      expect(joints).toBeGreaterThan(1000);
      expect(out).toEqual([]);
      expect(kept).toBeLessThanOrEqual(NOT_JOINED[id]);
      expect(sharp).toBeLessThanOrEqual(SHARP[id]);
    });

    test('have no short piece of rail that stands alone', () => {
      const rails: Array<{ p: Point; q: Point; y: number }> = [];
      for (const [e, spans] of looksOf(bake).deckSideRails) {
        const ribbon = looksOf(bake).deckRibbons.get(e)!;
        for (const s of spans) {
          for (const [side, on] of [[-1, s.left], [1, s.right]] as const) {
            if (!on) continue;
            const [p, q] = [ribbonPoint(ribbon, side, s.t0, RAIL_VIS_W / 2), ribbonPoint(ribbon, side, s.t1, RAIL_VIS_W / 2)];
            rails.push({ p, q, y: Math.min(p.y, q.y) });
          }
        }
      }
      for (const r of looksOf(bake).deckPadRails) {
        const [dx, dz] = [(Math.cos(r.yaw) * r.width) / 2, (-Math.sin(r.yaw) * r.width) / 2];
        rails.push({ p: { x: r.x - dx, z: r.z - dz }, q: { x: r.x + dx, z: r.z + dz }, y: r.y });
      }
      expect(rails.length).toBeGreaterThan(5000);
      // Rails that all but touch are one.
      rails.sort((a, b) => a.p.x - b.p.x);
      const parent = rails.map((_, i) => i);
      const root = (i: number): number => {
        while (parent[i] !== i) i = parent[i] = parent[parent[i]];
        return i;
      };
      rails.forEach((a, i) => {
        for (let k = i + 1; k < rails.length && rails[k].p.x - a.p.x < 20; k++) {
          const b = rails[k];
          if (Math.abs(a.p.z - b.p.z) > 20 || Math.abs(a.y - b.y) > 2.5) continue;
          if (Math.min(wayTo(a.p, b.p, b.q), wayTo(a.q, b.p, b.q), wayTo(b.p, a.p, a.q), wayTo(b.q, a.p, a.q)) < LONE_RAIL_GAP_M) parent[root(i)] = root(k);
        }
      });
      const long = new Map<number, number>();
      rails.forEach((r, i) => long.set(root(i), (long.get(root(i)) ?? 0) + apart(r.p, r.q)));
      const lone = [...long].filter(([, m]) => m < LONE_RAIL_M).map(([i, m]) => `${m.toFixed(1)} m at ${Math.round(rails[i].p.x)}, ${Math.round(rails[i].p.z)}`);
      expect(lone).toEqual([]);
    });
  });
}

describe('one bend', () => {
  test('a dead straight joint is joined, whatever the rounding', () => {
    for (let i = 0; i < 360; i++) {
      const [dx, dz] = [Math.cos(i) * 11.7, Math.sin(i) * 11.7];
      const nodes: CityRoadNode[] = [0, 1, 2].map((k) => ({ id: k, x: dx * k, z: dz * k, y: 6, neighbors: k === 1 ? [0, 2] : [1] }));
      const edges: CityRoadEdge[] = [0, 1].map((k) => ({ a: k, b: k + 1, halfWidth: 5, path: true }));
      expect(bakeDeckRibbons(nodes, edges).get(edges[0])!.joined).toEqual([false, true]);
    }
  });

  const corner = (): { nodes: CityRoadNode[]; edges: CityRoadEdge[] } => ({
    nodes: [
      { id: 0, x: 0, z: 0, y: 6, neighbors: [1] },
      { id: 1, x: 0, z: -60, y: 6, neighbors: [0, 2] },
      { id: 2, x: 40, z: -100, y: 8, neighbors: [1] },
    ],
    edges: [
      { a: 0, b: 1, halfWidth: 5, path: true, oneWay: true },
      { a: 1, b: 2, halfWidth: 5, path: true, oneWay: true },
    ],
  });

  test('is rounded into short pieces that still lead from one end to the other', () => {
    const { nodes, edges } = corner();
    roundDeckBends(nodes, edges);
    let [at, turns, length] = [0, 0, 0];
    let heading: number | null = null;
    while (at !== 2) {
      const e = edges.find((o) => o.a === at)!;
      const [p, q] = [nodes[e.a], nodes[e.b]];
      const way = Math.atan2(q.x - p.x, p.z - q.z);
      if (heading !== null) turns = Math.max(turns, Math.abs(way - heading));
      heading = way;
      length += apart(p, q);
      expect(q.neighbors).toContain(p.id);
      expect(p.neighbors).toContain(q.id);
      at = e.b;
    }
    // Three pieces of 15 degrees: none is shorter than 3 m.
    expect((turns * 180) / Math.PI).toBeLessThan(15.5);
    expect(length).toBeGreaterThan(114);
    expect(length).toBeLessThan(60 + Math.hypot(40, 40));
    // The road itself passes about a metre from the old corner: the arc keeps to 1 m, its straight pieces cut in a little more.
    expect(Math.min(...edges.map((e) => wayTo({ x: 0, z: -60 }, nodes[e.a], nodes[e.b])))).toBeLessThan(1.2);
  });

  test('a narrow road after a wide one: it narrows gently, on both sides, and nothing of it is left outside', () => {
    const { nodes, edges } = corner();
    edges[1].halfWidth = 3;
    easeDeckWidths(nodes, edges);
    expect(edges[0].halfWidth).toBe(5);
    const wide = bakeDeckRibbons(nodes, edges).get(edges[0])!;
    expect(wide.sections.map((s) => s.halves)).toEqual([[5, 5], [5, 5], [3, 3]]);
    expect(insideRibbon(wide, 4.9, -40)).toBe(true);
    expect(insideRibbon(wide, 4.9, -57)).toBe(false);
    // Where the narrow road leaves a junction, only the side by it comes in: a wide road goes on along the other.
    const fork: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, y: 6, neighbors: [1] },
      { id: 1, x: 0, z: -60, y: 6, neighbors: [0, 2, 3] },
      { id: 2, x: -30, z: -120, y: 6, neighbors: [1] },
      { id: 3, x: 30, z: -120, y: 6, neighbors: [1] },
    ];
    const road = (a: number, b: number, halfWidth: number): CityRoadEdge => ({ ...edges[0], a, b, halfWidth });
    const roads = [road(0, 1, 8), road(1, 2, 8), road(1, 3, 3)];
    const [left, right] = bakeDeckRibbons(fork, roads).get(roads[0])!.sections.slice(-1)[0].halves;
    expect(Math.max(left, right)).toBe(8);
    expect(Math.min(left, right)).toBeLessThan(7);
    // Too short to narrow by so much, it is narrower all along.
    edges[0].halfWidth = 13;
    easeDeckWidths(nodes, edges);
    expect(edges[0].halfWidth).toBeCloseTo(3 + 60 / 8, 6);
  });
});

import { describe, expect, test } from 'bun:test';
import { boxLocalPoint, type StaticBoxCollider } from '@metro/sim/engine/physics';
import { BoxGrid } from '@metro/sim/game/boxGrid';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { planRoadRoute } from '@metro/sim/game/roadRoute';
import { fixRoadHeights } from '../scripts/levels/roadHeights';
import { levelWarnings } from '../src/editor/levelWarnings';

/** Where the cities ended before they grew. */
const OLD_HALF_M = 1100;

const CITIES = [
  {
    id: 'midtown',
    kept: [
      'blitz-harbor-dash', 'checkpoint-midtown-loop', 'circuit-downtown-gp', 'class-compact-cup', 'class-sport-circuit',
      'class-heavy-haul', 'class-special-sprint', 'delivery-fragile-freight',
    ],
    added: ['checkpoint-east-side-dash', 'blitz-westlake-run', 'delivery-south-side-freight'],
  },
  {
    id: 'chicago',
    kept: ['chicago-blitz-wacker', 'chicago-loop-race', 'chicago-loop-circuit', 'chicago-fragile-freight', 'chicago-stunt-grant-park', 'chicago-cruise'],
    added: ['chicago-lakefront-sprint', 'chicago-near-north-blitz', 'chicago-west-side-freight'],
  },
];

for (const { id, kept, added } of CITIES) {
  describe(`${id} at 3.6 km a side`, () => {
    const level = getLevel(id);
    const bake = bakeLevel(level, GAME_CONTENT);
    const city = createCitySim(bake);
    const missions = missionsFromLevel(level);

    test('is 3.6 km a side and keeps the missions saved wins name', () => {
      expect(level.bounds.halfExtent).toBe(1800);
      const ids = missions.map((m) => m.id);
      for (const m of [...kept, ...added]) expect(ids).toContain(m);
      expect(new Set(ids).size).toBe(ids.length);
    });

    test('the editor finds nothing wrong with it', async () => {
      const doc = JSON.parse(await Bun.file(new URL(`../content/levels/${id}/level.json`, import.meta.url)).text());
      expect(levelWarnings(doc, GAME_CONTENT, bake).map((w) => w.message)).toEqual([]);
    });

    test('every new road can be reached from the rest of the city', () => {
      const nodes = bake.roadGraph.nodes;
      const seen = new Set<number>([missionNode()]);
      const queue = [...seen];
      while (queue.length) for (const n of nodes[queue.pop()!].neighbors) if (!seen.has(n)) queue.push((seen.add(n), n));
      const lost = nodes.filter((n) => n.neighbors.length > 0 && !seen.has(n.id) && Math.max(Math.abs(n.x), Math.abs(n.z)) > OLD_HALF_M + 5);
      expect(lost.map((n) => [Math.round(n.x), Math.round(n.z)])).toEqual([]);

      function missionNode(): number {
        const { x, z } = missions[0].spawn;
        return nodes.filter((n) => n.neighbors.length > 0).reduce((a, b) => (Math.hypot(b.x - x, b.z - z) < Math.hypot(a.x - x, a.z - z) ? b : a)).id;
      }
    });

    test('the new missions use the new streets, at a pace that can be driven', () => {
      for (const m of missions.filter((x) => added.includes(x.id))) {
        const stops = [m.spawn, ...m.checkpoints];
        expect(stops.some((s) => Math.max(Math.abs(s.x), Math.abs(s.z)) > OLD_HALF_M)).toBe(true);
        let metres = 0;
        for (let i = 0; i < stops.length; i++) {
          expect([m.id, i, city.getSurfaceAt(stops[i].x, stops[i].z)]).toEqual([m.id, i, 'asphalt']);
          if (i === 0) continue;
          const route = planRoadRoute(bake.roadGraph, stops[i - 1].x, stops[i - 1].z, stops[i].x, stops[i].z);
          expect(route.length).toBeGreaterThan(0);
          [stops[i - 1], ...route, stops[i]].reduce((a, b) => ((metres += Math.hypot(b.x - a.x, b.z - a.z)), b));
        }
        // The headless bot, which tops out near 100 km/h, wins all of these.
        expect(metres / m.timeLimitSec!).toBeLessThan(20);
        expect(metres / m.timeLimitSec!).toBeGreaterThan(8);
      }
    });

    test('looking boxes up by place finds the same ones as looking through them all', () => {
      const boxes = bake.baseColliders.filter((c): c is StaticBoxCollider => c.kind === 'box');
      const pad = 1.3;
      const grid = new BoxGrid(boxes, pad);
      const covers = (c: StaticBoxCollider, x: number, z: number) => {
        const p = c.turn ? boxLocalPoint(c.turn, x, z, { x: 0, z: 0 }) : { x, z };
        return p.x >= c.min.x - pad && p.x <= c.max.x + pad && p.z >= c.min.z - pad && p.z <= c.max.z + pad;
      };
      // Turning keeps distances, so a box covers nothing further from its middle than its furthest corner.
      const reaches = boxes.map((c) => {
        const [x, z] = c.turn ? [c.turn.cx, c.turn.cz] : [(c.min.x + c.max.x) / 2, (c.min.z + c.max.z) / 2];
        const mid = c.turn ? boxLocalPoint(c.turn, x, z, { x: 0, z: 0 }) : { x, z };
        const reach = Math.hypot(Math.max(c.max.x - mid.x, mid.x - c.min.x) + pad, Math.max(c.max.z - mid.z, mid.z - c.min.z) + pad) + 0.01;
        return { x, z, sq: reach * reach };
      });
      let covered = 0;
      for (let i = 0; i < 600; i++) {
        // Just inside and outside a corner of each of many boxes, where a wrong cell would show.
        const b = boxes[(i * 37) % boxes.length];
        const [x, z] = b.turn ? [b.turn.cx + (b.max.x - b.min.x) / 2, b.turn.cz + (b.max.z - b.min.z) / 2] : [b.max.x + 1, b.max.z + 1];
        const all = boxes.filter((c, k) => (x - reaches[k].x) ** 2 + (z - reaches[k].z) ** 2 <= reaches[k].sq && covers(c, x, z));
        covered += all.length;
        expect(new Set(grid.near(x, z).filter((c) => covers(c, x, z)))).toEqual(new Set(all));
      }
      expect(covered).toBeGreaterThan(100);
    });
  });
}

describe('fixing the heights of imported roads', () => {
  const steepest = (roads: ReadonlyArray<{ points: ReadonlyArray<readonly number[]> }>) =>
    Math.max(...roads.flatMap((r) => r.points.slice(1).map((b, i) => Math.abs((b[2] ?? 0) - (r.points[i][2] ?? 0)) / Math.hypot(b[0] - r.points[i][0], b[1] - r.points[i][1]))));

  test('a deck that drops to the street at a stroke becomes a ramp a car can climb, and mapped roads stay put', () => {
    const roads: Parameters<typeof fixRoadHeights>[0] = [
      { points: [[-200, 0], [200, 0]] },
      { points: [[0, 60, 7], [0, 200, 7]] },
      { points: [[0, 200, 7], [0, 210]] },
      { points: [[0, 210], [0, 420]] },
    ];
    const mapped = JSON.stringify(roads[0]);
    expect(steepest(roads)).toBeGreaterThan(0.5);
    const { before, after } = fixRoadHeights(roads, 1);
    expect(before).toBeGreaterThan(0);
    expect(after).toBe(0);
    expect(steepest(roads)).toBeLessThanOrEqual(0.121);
    expect(JSON.stringify(roads[0])).toBe(mapped);
  });
});

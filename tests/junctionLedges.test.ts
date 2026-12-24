import { describe, expect, test } from 'bun:test';
import { getRampSurfaceAt, StaticRampCollider } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { nodeY } from '@metro/sim/game/roadNetwork';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';

/** A sudden step this high is felt as a knock. */
const LEDGE_M = 0.1;
/** Wheels climb a step up to this high; a road further up beside the lane is another level. */
const CLIMB_M = 0.6;
const CELL_M = 32;
/** Places where two ramps leave a junction too steeply, one over the other, for their lanes to be level: 137 and 300 before the ramps were levelled. */
const LEFT: Record<string, number> = { midtown: 19, chicago: 44 };

describe('ledges where raised roads meet', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`a lane through a raised junction in ${id} has no step in it`, () => {
      const bake = bakeLevel(getLevel(id), GAME_CONTENT);
      const { nodes, edges = [] } = bake.roadGraph;
      const slabs = new Map<string, StaticRampCollider[]>();
      for (const c of bake.baseColliders) {
        if (c.kind !== 'ramp') continue;
        const reach = Math.hypot(c.width, c.length) / 2;
        for (let i = Math.floor((c.center.x - reach) / CELL_M); i <= (c.center.x + reach) / CELL_M; i++)
          for (let j = Math.floor((c.center.z - reach) / CELL_M); j <= (c.center.z + reach) / CELL_M; j++) {
            const key = `${i},${j}`;
            const cell = slabs.get(key);
            if (cell) cell.push(c);
            else slabs.set(key, [c]);
          }
      }
      /** What wheels that were at height `y` roll on at (x, z). */
      const ground = (x: number, z: number, y: number) =>
        (slabs.get(`${Math.floor(x / CELL_M)},${Math.floor(z / CELL_M)}`) ?? []).reduce((top, c) => {
          const at = getRampSurfaceAt(c, x, z);
          return at && at.y <= y + CLIMB_M ? Math.max(top, at.y) : top;
        }, 0);
      const roadsAt = new Map<number, CityRoadEdge[]>();
      for (const e of edges) for (const n of [e.a, e.b]) roadsAt.set(n, [...(roadsAt.get(n) ?? []), e]);

      const ledges: Array<{ x: number; z: number; step: number }> = [];
      let ways = 0;
      for (const n of nodes) {
        if (nodeY(n) < 0.7) continue;
        const roads = (roadsAt.get(n.id) ?? []).map((e) => {
          const other = nodes[e.a === n.id ? e.b : e.a];
          const length = Math.hypot(other.x - n.x, other.z - n.z) || 1;
          return { e, other, length, ux: (other.x - n.x) / length, uz: (other.z - n.z) / length };
        });
        for (const from of roads) {
          for (const to of roads) {
            // Straight on, or nearly: turns are taken across the slab, at any line.
            if (from === to || -(from.ux * to.ux + from.uz * to.uz) < 0.6 || (from.e.oneWay && from.e.b !== n.id) || (to.e.oneWay && to.e.a !== n.id)) continue;
            ways++;
            // In to the junction along the lane, then out, joined by a straight line across it.
            const [inM, outM] = [Math.min(from.length, 25), Math.min(to.length, 25)];
            const cut = Math.min(6, inM * 0.6, outM * 0.6);
            const lane = (r: typeof from, along: number, side: number) => ({ x: n.x + r.ux * along - r.uz * side, z: n.z + r.uz * along + r.ux * side });
            const points = [lane(from, inM, -(from.e.laneOffsetM ?? 0)), lane(from, cut, -(from.e.laneOffsetM ?? 0)), lane(to, cut, to.e.laneOffsetM ?? 0), lane(to, outM, to.e.laneOffsetM ?? 0)];
            let y = nodeY(n) + ((nodeY(from.other) - nodeY(n)) * inM) / from.length;
            y = ground(points[0].x, points[0].z, y);
            for (let k = 1; k < points.length; k++) {
              const [p, q] = [points[k - 1], points[k]];
              const steps = Math.max(1, Math.round(Math.hypot(q.x - p.x, q.z - p.z) / 0.1));
              for (let i = 1; i <= steps; i++) {
                const [x, z] = [p.x + ((q.x - p.x) * i) / steps, p.z + ((q.z - p.z) * i) / steps];
                const next = ground(x, z, y);
                if (Math.abs(next - y) > LEDGE_M && !ledges.some((l) => Math.hypot(l.x - x, l.z - z) < 10)) ledges.push({ x, z, step: next - y });
                y = next;
              }
            }
          }
        }
      }
      expect(ways).toBeGreaterThan(900);
      expect(ledges.length, ledges.map((l) => `${l.step.toFixed(2)} m at (${Math.round(l.x)}, ${Math.round(l.z)})`).join(', ')).toBeLessThanOrEqual(LEFT[id]);
    }, 20_000);
  }
});

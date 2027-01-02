/**
 * Lists places where a car could leave one road, cross open ground and come out on another, with how much way
 * that saves: what to draw as `roads.shortcuts` in the level editor. Nothing is changed.
 *
 *   bun scripts/levels/findShortcuts.ts <level> [how many]
 */
import type { StaticCollider } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { distanceToEdge, edgesNear } from '@metro/sim/game/roadNetwork';
import { planRoadRoute } from '@metro/sim/game/roadRoute';

/** Half the width that has to be free, the longest one, and how much open ground makes one, m. */
const HALF_WIDTH_M = 3.5;
const LONGEST_M = 260;
const LEAST_OFF_ROAD_M = 16;
/** It has to save this much, and be this much shorter in all. */
const SAVES_M = 50;
const SHORTER = 0.7;
/** Nothing so near the edge of the map, where roads just end, m. */
const EDGE_M = 120;
const ANGLES = [-45, -30, -15, 0, 15, 30, 45];

const [id = 'midtown', most = '30'] = process.argv.slice(2);
const level = getLevel(id);
const city = createCitySim(bakeLevel(level, GAME_CONTENT));
const { nodes, edges = [] } = city.roadGraph;
const roadAt = (x: number, z: number) => edgesNear(nodes, edges, x, z).find((e) => (nodes[e.a].y ?? 0) < 0.3 && (nodes[e.b].y ?? 0) < 0.3 && distanceToEdge(nodes, e, x, z) <= e.halfWidth);
const scratch: StaticCollider[] = [];
const free = (x: number, z: number) => {
  if (city.getSurfaceAt(x, z, 0) === 'water' || Math.abs(city.groundHeightAt(x, z, 0, 3)) > 0.3) return false;
  return !city.spatialGrid.near(x, z, 2, scratch).some((c) => (c.kind === 'box' ? c.max.y > 0.3 && c.min.y < 3 && !c.turn && x > c.min.x - 1 && x < c.max.x + 1 && z > c.min.z - 1 && z < c.max.z + 1 : false)) && !city.spatialGrid.near(x, z, 1, scratch).some((c) => c.kind !== 'box' || (c.turn !== undefined && c.max.y > 0.3 && c.min.y < 3));
};

interface Way { ax: number; az: number; bx: number; bz: number; m: number; saves: number; ground: string }
const found: Way[] = [];
for (const e of edges) {
  const [a, b] = [nodes[e.a], nodes[e.b]];
  if (e.freeway || (a.y ?? 0) > 0.1 || (b.y ?? 0) > 0.1) continue;
  if (Math.max(...[a, b].flatMap((n) => [Math.abs(n.x), Math.abs(n.z)])) > city.halfExtent - EDGE_M) continue;
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  for (let s = 12; s <= len - 12; s += 10) {
    const [ux, uz] = [(b.x - a.x) / len, (b.z - a.z) / len];
    const [x0, z0] = [a.x + ux * s, a.z + uz * s];
    for (const side of [1, -1]) for (const deg of ANGLES) {
      const r = (deg * Math.PI) / 180;
      const [dx, dz] = [side * -uz * Math.cos(r) + ux * Math.sin(r), side * ux * Math.cos(r) + uz * Math.sin(r)];
      let off = 0;
      let end: { x: number; z: number } | null = null;
      for (let m = 2; m < LONGEST_M; m += 2) {
        const [x, z] = [x0 + dx * m, z0 + dz * m];
        const road = roadAt(x, z);
        if (road && off > 0) {
          if (off >= LEAST_OFF_ROAD_M && !road.freeway) {
            const [p, q] = [nodes[road.a], nodes[road.b]];
            const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
            const cross = Math.abs((dx * (q.z - p.z) - dz * (q.x - p.x)) / l);
            if (cross > 0.5) end = { x: x + (dx * road.halfWidth) / cross, z: z + (dz * road.halfWidth) / cross };
          }
          break;
        }
        if (!road) off += 2;
        if (![0, -HALF_WIDTH_M, HALF_WIDTH_M, -HALF_WIDTH_M / 2, HALF_WIDTH_M / 2].every((w) => free(x - dz * w, z + dx * w))) break;
      }
      if (!end) continue;
      const m = Math.hypot(end.x - x0, end.z - z0);
      if (found.some((f) => f.m <= m && Math.hypot(f.ax - x0, f.az - z0) < 15 && Math.hypot(f.bx - end.x, f.bz - end.z) < 15)) continue;
      let by = 0;
      let at = { x: x0, z: z0 };
      for (const p of planRoadRoute(city.roadGraph, x0, z0, end.x, end.z, 1, { from: 0, to: 0 })) {
        by += Math.hypot(p.x - at.x, p.z - at.z);
        at = p;
      }
      if (by - m < SAVES_M || m / by > SHORTER) continue;
      found.push({ ax: x0, az: z0, bx: end.x, bz: end.z, m, saves: by - m, ground: city.getSurfaceAt(x0 + (dx * m) / 2, z0 + (dz * m) / 2, 0) });
    }
  }
}
found.sort((p, q) => q.saves / q.m - p.saves / p.m);
const kept: Way[] = [];
for (const f of found) {
  const [x, z] = [(f.ax + f.bx) / 2, (f.az + f.bz) / 2];
  if (kept.every((k) => Math.hypot((k.ax + k.bx) / 2 - x, (k.az + k.bz) / 2 - z) > 90)) kept.push(f);
}
console.log(`${id}: ${found.length} ways, ${kept.length} apart from each other`);
for (const k of kept.slice(0, Number(most))) console.log(`${k.ax.toFixed(0)},${k.az.toFixed(0)} -> ${k.bx.toFixed(0)},${k.bz.toFixed(0)}  ${k.m.toFixed(0)} m, saves ${k.saves.toFixed(0)} m, over ${k.ground}`);

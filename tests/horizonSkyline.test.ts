import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { buildHorizonSkylineMesh, OUTSKIRTS_M } from '../src/game/worldStreamingRuntime';

type Box = { x0: number; x1: number; z0: number; z1: number };

/** The ground each piece of the skyline stands on (a piece is a wall and a roof: 8 points). */
function pieces(halfExtent: number, outskirtsM: number): Box[] {
  const { positions: p } = buildHorizonSkylineMesh(halfExtent, outskirtsM);
  const out: Box[] = [];
  for (let i = 0; i < p.length; i += 24) {
    const xs = Array.from({ length: 8 }, (_, k) => p[i + k * 3]);
    const zs = Array.from({ length: 8 }, (_, k) => p[i + k * 3 + 2]);
    out.push({ x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) });
  }
  return out;
}

const covers = (b: Box, x: number, z: number, r: number) => x > b.x0 - r && x < b.x1 + r && z > b.z0 - r && z < b.z1 + r;

describe('the skyline past the map walls', () => {
  test.each(['midtown', 'chicago', 'midtown-classic'])('covers no road of %s', (id) => {
    const bake = bakeLevel(getLevel(id), GAME_CONTENT);
    const { nodes, edges = [] } = bake.roadGraph;
    const boxes = pieces(bake.halfExtent, OUTSKIRTS_M);
    const roads = edges.map((e) => ({ ax: nodes[e.a].x, az: nodes[e.a].z, bx: nodes[e.b].x, bz: nodes[e.b].z, r: e.halfWidth }));
    // The roads out of town are drawn on past the wall.
    for (const x of bake.edgeExits) roads.push({ ax: x.edgeX, az: x.edgeZ, bx: x.edgeX + x.dirX * OUTSKIRTS_M, bz: x.edgeZ + x.dirZ * OUTSKIRTS_M, r: x.halfWidth });
    const covered: string[] = [];
    for (const { ax, az, bx, bz, r } of roads) {
      const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / 5) || 1;
      for (let s = 0; s <= steps; s++) {
        const x = ax + ((bx - ax) * s) / steps;
        const z = az + ((bz - az) * s) / steps;
        if (boxes.some((b) => covers(b, x, z, r))) covered.push(`(${Math.round(x)}, ${Math.round(z)})`);
      }
    }
    expect(roads.length).toBeGreaterThan(50);
    expect(covered).toEqual([]);
  });

  test.each([150, 600, 1800, 4000])('stands outside a map %d m from middle to wall and leaves no gap', (half) => {
    const boxes = pieces(half, OUTSKIRTS_M);
    const edge = half + OUTSKIRTS_M;
    // The square map with its outskirts, corners included, is free of it.
    expect(boxes.filter((b) => b.x0 < edge && b.x1 > -edge && b.z0 < edge && b.z1 > -edge)).toEqual([]);
    // Looking out from the middle, there is a piece whichever way.
    let gaps = 0;
    for (let deg = 0; deg < 360; deg++) {
      const ux = Math.cos((deg * Math.PI) / 180);
      const uz = Math.sin((deg * Math.PI) / 180);
      let seen = false;
      for (let d = edge; d < edge * 2; d += 5) seen ||= boxes.some((b) => covers(b, ux * d, uz * d, 0));
      if (!seen) gaps++;
    }
    expect(gaps).toBe(0);
  });
});

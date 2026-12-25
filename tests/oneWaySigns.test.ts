import { describe, expect, test } from 'bun:test';
import type { Level } from '@metro/content';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { edgesNear } from '@metro/sim/game/roadNetwork';
import { ARROW_LENGTH_M, oneWayArrows, oneWaySigns, SIGN_HALF_M } from '../src/game/oneWaySigns';
import { RaisedRoadIndex } from '../src/game/raisedRoads';
import { wallGrid } from '../src/game/streetTrees';

for (const id of ['midtown', 'chicago']) {
  describe(`one-way roads in ${id}`, () => {
    const city = createCitySim(bakeLevel(getLevel(id) as Level, GAME_CONTENT));
    const { bake } = city;
    const { nodes, edges } = bake.roadGraph;
    const arrows = oneWayArrows(bake, city);
    const [walls, raised] = [wallGrid(bake), new RaisedRoadIndex(bake)];
    const signs = oneWaySigns(bake, city, walls, raised, []);

    test('arrows point the way the traffic goes and lie on the road', () => {
      expect(arrows.length).toBeGreaterThan(1000);
      for (const a of arrows) {
        const [ux, uz] = [-Math.sin(a.yawRad), -Math.cos(a.yawRad)];
        const along = edgesNear(nodes, edges!, a.x, a.z).some((e) => {
          const [from, to] = [nodes[e.a], nodes[e.b]];
          const len = Math.hypot(to.x - from.x, to.z - from.z);
          return e.oneWay && ((to.x - from.x) * ux + (to.z - from.z) * uz) / len > 0.99;
        });
        expect(along).toBe(true);
        for (const m of [-ARROW_LENGTH_M / 2, 0, ARROW_LENGTH_M / 2]) {
          const y = a.y + Math.tan(a.pitchRad) * m;
          expect(Math.abs(city.groundHeightAt(a.x + ux * m, a.z + uz * m, y, 1) - y)).toBeLessThan(0.04);
        }
      }
    });

    test('signs stand clear of every lane and wall, and say what the road beside them does', () => {
      for (const kind of ['oneWay', 'noEntry']) expect(signs.filter((s) => s.kind === kind).length).toBeGreaterThan(200);
      for (const s of signs) {
        // The plate reaches this far to either side of its post.
        const [px, pz] = [Math.cos(s.yawRad) * SIGN_HALF_M, -Math.sin(s.yawRad) * SIGN_HALF_M];
        for (const side of [-1, 0, 1]) expect(['asphalt', 'water']).not.toContain(city.getSurfaceAt(s.x + px * side, s.z + pz * side));
        // The road is within a few metres on one side of it.
        const beside = [-1, 1].flatMap((side) => {
          const [x, z] = [s.x + (px / SIGN_HALF_M) * 3 * side, s.z + (pz / SIGN_HALF_M) * 3 * side];
          return edgesNear(nodes, edges!, x, z);
        });
        const into = [-Math.sin(s.yawRad), -Math.cos(s.yawRad)];
        const right = beside.some((e) => {
          const [from, to] = [nodes[e.a], nodes[e.b]];
          const cos = ((to.x - from.x) * into[0] + (to.z - from.z) * into[1]) / Math.hypot(to.x - from.x, to.z - from.z);
          return e.oneWay && (s.kind === 'oneWay' ? cos > 0.99 : cos < -0.99);
        });
        expect(right).toBe(true);
      }
    });

    test('a sign moves on from what already stands there', () => {
      const [first] = signs;
      const others = oneWaySigns(bake, city, walls, raised, [{ x: first.x, z: first.z, clearM: 1.5 }]);
      expect(others.length).toBeGreaterThan(signs.length - 5);
      for (const s of others) expect(Math.hypot(s.x - first.x, s.z - first.z)).toBeGreaterThanOrEqual(1.5);
    });
  });
}

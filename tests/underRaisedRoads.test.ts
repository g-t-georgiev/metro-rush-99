import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { DECK_THICKNESS_M } from '@metro/sim/game/deckWalls';
import { distanceToEdge, edgeHeightAt, edgesNear } from '@metro/sim/game/roadNetwork';
import { SIGNAL_ARM_M, SIGNAL_MAST_TOP_M, signalMastScale } from '../src/game/signalMasts';
import { RaisedRoadIndex } from '../src/game/raisedRoads';
import { placeStreetLamps } from '../src/game/streetLights';
import { crownRadius, placeStreetTrees } from '../src/game/streetTrees';

describe('nothing on the street sticks up into a raised road', () => {
  // Trees that did, from play-tests and a count.
  const wrong = { midtown: [[-1075, -136], [-856, -303], [-1428, 1067]], chicago: [[-924, 810], [-805, 850], [-808, 754]] };
  for (const id of ['midtown', 'chicago'] as const) {
    const bake = bakeLevel(getLevel(id), GAME_CONTENT);
    const city = createCitySim(bake);
    const { nodes } = bake.roadGraph;
    /** Heights of the raised roads within `radius` of a spot, measured straight from the road graph. */
    const over = (x: number, z: number, radius: number): number[] => {
      const found = new Set<number>();
      for (let a = 0; a < 8; a++) {
        const px = x + Math.cos((a * Math.PI) / 4) * radius;
        const pz = z + Math.sin((a * Math.PI) / 4) * radius;
        for (const e of edgesNear(nodes, bake.deckEdges, px, pz)) if (distanceToEdge(nodes, e, px, pz) < e.halfWidth) found.add(edgeHeightAt(nodes, e, px, pz));
      }
      return [...found];
    };

    test(`${id}: no tree has a leaf under or in one, however high`, () => {
      const trees = placeStreetTrees(bake, city.getSurfaceAt);
      expect(trees.length).toBeGreaterThan(1000);
      expect(trees.filter((t) => over(t.x, t.z, crownRadius(t)).length > 0)).toEqual([]);
      for (const [x, z] of wrong[id]) expect(trees.some((t) => Math.hypot(t.x - x, t.z - z) < 2)).toBe(false);
    });

    test(`${id}: no lamp arm reaches into one or hangs low over one`, () => {
      const lamps = placeStreetLamps(bake, city);
      expect(lamps.length).toBeGreaterThan(1000);
      expect(lamps.filter((l) => over(l.headX, l.headZ, 0.2).some((y) => y > l.y + 1.1 && y - DECK_THICKNESS_M < l.headY))).toEqual([]);
    });

    test(`${id}: traffic lights are drawn below one that passes over`, () => {
      const raised = new RaisedRoadIndex(bake);
      let shortened = 0;
      for (const h of bake.signalHeads) {
        const scale = signalMastScale(h, raised);
        if (scale < 1) shortened++;
        // Still high enough to read.
        expect(scale).toBeGreaterThan(0.65);
        for (let reach = 0; reach <= SIGNAL_ARM_M; reach += 0.5) {
          const yaw = h.yawRad ?? 0;
          const outM = h.left ? -reach : reach;
          const roads = over(h.x - Math.cos(yaw) * outM, h.z + Math.sin(yaw) * outM, 0.1).filter((y) => y > SIGNAL_MAST_TOP_M * 0.6);
          for (const y of roads) expect(SIGNAL_MAST_TOP_M * scale).toBeLessThan(y - DECK_THICKNESS_M);
        }
      }
      // In Chicago no road passes over a light that low any more.
      if (id === 'midtown') expect(shortened).toBeGreaterThan(0);
    });
  }
});

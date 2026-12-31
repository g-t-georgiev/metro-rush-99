import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { realOverlaps } from '../scripts/levels/repairRoads';
import { cutOffStreets, endsInTheAir, forksInTheAir, roadOverlaps } from '../scripts/levels/roadFaults';

describe('the road layout of the cities', () => {
  for (const id of ['midtown', 'chicago']) {
    const bake = bakeLevel(getLevel(id), GAME_CONTENT);
    const { nodes } = bake.roadGraph;
    const at = (n: { x: number; z: number }) => `(${Math.round(n.x)}, ${Math.round(n.z)})`;

    test(`${id}: no road runs inside another, comes out from under one or passes too low under one`, () => {
      expect(roadOverlaps(bake).map((o) => `${o.lengthM.toFixed(0)} m, ${o.worstM.toFixed(1)} m apart at ${at(o)}`)).toEqual([]);
    });

    test(`${id}: no raised road ends in the air`, () => {
      expect([...endsInTheAir(bake), ...forksInTheAir(bake)].map(at)).toEqual([]);
    });

    test(`${id}: every street can be reached from the others`, () => {
      expect(cutOffStreets(bake).map((ids) => at(nodes[ids[0]]))).toEqual([]);
    });
  }

  test('the check finds two raised roads that begin at one place with nothing leading there', () => {
    const level = structuredClone(getLevel('midtown-classic'));
    const road = (points: number[][]) => ({ points, widthM: 10, curveRadiusM: 0, kind: 'street' }) as (typeof level.roads.paths)[number];
    const parting = [road([[-400, -400, 6], [-200, -400, 6]]), road([[-400, -400, 6], [-200, -340, 6]])];
    // Not beside the map's edge.
    level.bounds.halfExtent = 800;
    level.roads.paths = parting;
    expect(forksInTheAir(bakeLevel(level, GAME_CONTENT)).length).toBe(1);
    level.roads.paths = [...parting, road([[-500, -410, 6], [-400, -400, 6]])];
    expect(forksInTheAir(bakeLevel(level, GAME_CONTENT)).length).toBe(0);
  });

  test('the check finds a road laid like that', () => {
    // Two raised roads crossing 2 m apart, one of them ending there.
    const level = structuredClone(getLevel('midtown-classic'));
    level.roads.paths = [
      { points: [[-900, -900, 6], [-700, -900, 6]], widthM: 10, curveRadiusM: 0, kind: 'street' },
      { points: [[-800, -960, 4], [-800, -860, 4]], widthM: 10, curveRadiusM: 0, kind: 'street' },
    ];
    const bake = bakeLevel(level, GAME_CONTENT);
    expect(realOverlaps(bake).length).toBeGreaterThan(0);
    expect(endsInTheAir(bake).length).toBeGreaterThan(0);
    expect(cutOffStreets(bake).length).toBeGreaterThan(0);
  });
});

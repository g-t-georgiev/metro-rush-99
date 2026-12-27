import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { Level } from '@metro/content';
import { bakeLevel, SIDEWALK_M } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { CurbIndex, curbsOf, type Footprint, footprintOf, LEAST_WALK_M, levelCurbs, setBack, WALK_SLACK_M } from '../src/editor/buildingSetback';
import type { LevelDoc } from '../src/editor/levelEdits';

const street = (z: number) => ({ a: [-200, z] as [number, number], b: [200, z] as [number, number], half: 5 });
const box = (z: number, w: number, d: number, yawRad = 0): Footprint => ({ x: 0, z, w, d, yawRad });

describe('a building beside a street', () => {
  const curbs = new CurbIndex([street(0)]);

  test('clear of the sidewalk stays as it is', () => {
    const f = box(30, 20, 40);
    expect(setBack(f, curbs)).toBe(f);
  });

  test('draws back the side on the sidewalk and no other', () => {
    const back = setBack(box(26, 20, 40), curbs)!;
    expect(curbs.walkLeft(back)).toBeGreaterThanOrEqual(SIDEWALK_M);
    expect(back.w).toBe(20);
    expect(back.z + back.d / 2).toBeCloseTo(46, 5);
    expect(back.d).toBeCloseTo(37, 0);
  });

  test('turned, never grows past where it stood', () => {
    const was = box(24, 30, 26, 0.4);
    const back = setBack(was, curbs)!;
    expect(curbs.walkLeft(back)).toBeGreaterThanOrEqual(SIDEWALK_M);
    const inside = Math.hypot(back.x - was.x, back.z - was.z) + 1e-6;
    expect(inside).toBeLessThanOrEqual((was.w - back.w + was.d - back.d) / 2 + 0.01);
  });

  test('a shallow lot leaves the least walk, and one with no room is dropped', () => {
    const back = setBack(box(9.5, 20, 7), curbs)!;
    expect(curbs.walkLeft(back)).toBeGreaterThanOrEqual(LEAST_WALK_M - 0.01);
    expect(back.d).toBeGreaterThanOrEqual(4);
    expect(setBack(box(7.6, 20, 4.5), curbs)).toBeNull();
  });

  test('between two streets gives way to both', () => {
    const two = new CurbIndex([street(0), street(50)]);
    const back = setBack(box(25, 20, 38), two)!;
    expect(two.walkLeft(back)).toBeGreaterThanOrEqual(SIDEWALK_M);
  });
});

describe('the sidewalks of the cities', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`${id}: every building leaves room to walk`, () => {
      const doc = JSON.parse(readFileSync(`content/levels/${id}/level.json`, 'utf8')) as LevelDoc;
      const bake = bakeLevel(getLevel(id) as Level, GAME_CONTENT);
      const curbs = new CurbIndex(curbsOf(bake.roadGraph.nodes, bake.sidewalkEdges, SIDEWALK_M));
      expect(levelCurbs(doc)).toHaveLength(bake.sidewalkEdges.length);
      const left = (doc.entities ?? []).flatMap((e) => footprintOf(e) ?? []).map((f) => curbs.walkLeft(f));
      expect(left.length).toBeGreaterThan(2000);
      expect(Math.min(...left)).toBeGreaterThanOrEqual(LEAST_WALK_M - WALK_SLACK_M);
      expect(left.filter((m) => m < SIDEWALK_M - WALK_SLACK_M).length).toBeLessThanOrEqual(60);
    });
  }
});

import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { describeEdit } from '../src/editor/editNames';
import type { LevelDoc } from '../src/editor/levelEdits';
import { bundledLevelFile, openLevelData } from '../src/editor/levelSource';
import { levelWarnings } from '../src/editor/levelWarnings';
import { addShortcut, curveOf, insertShortcutPoint, moveShortcutPoint, removeShortcut, removeShortcutPoint, setShortcutPoint, shortcutAt, shortcutList } from '../src/editor/shortcutEdits';

const level = (): LevelDoc => structuredClone(bundledLevelFile('midtown-classic')!.data) as LevelDoc;
function ok(r: { ok: true; doc: LevelDoc } | { ok: false; error: string }): LevelDoc {
  if (!r.ok) throw new Error(r.error);
  return r.doc;
}
const bare = level();
const [x0, x1] = bare.roads.grid!.avenuesX;
const z = (bare.roads.grid!.streetsZ[0] + bare.roads.grid!.streetsZ[1]) / 2;
const drawn = ok(addShortcut(bare, [[x0, z], [x0 + 30.4, z + 10.6], [x1, z]]));
const pointsOf = (doc: LevelDoc) => shortcutList(doc)[0].points;

describe('drawing shortcuts', () => {
  test('a new one keeps to whole meters, and the level stays valid', () => {
    expect(pointsOf(drawn)[1]).toEqual({ x: Math.round(x0 + 30.4), z: Math.round(z + 10.6) });
    expect(openLevelData(drawn, { kind: 'bundled', id: 'midtown-classic' } as never).errors).toEqual([]);
    expect(describeEdit(bare, drawn, GAME_CONTENT)).toBe('add shortcut');
  });

  test('the curve follows a dragged point and still goes through it', () => {
    const moved = ok(moveShortcutPoint(drawn, 0, 1, x0 + 40, z + 20));
    expect(curveOf(null, shortcutList(moved)[0]).curve).toContainEqual(expect.objectContaining({ x: Math.round(x0 + 40), z: Math.round(z + 20) }));
    expect(describeEdit(drawn, moved, GAME_CONTENT)).toBe('change shortcut');
    expect(pointsOf(drawn)[1].z).toBe(Math.round(z + 10.6));
  });

  test('points go in and out, but two stay', () => {
    const four = ok(insertShortcutPoint(drawn, 0, 1, x0 + 50, z));
    expect(pointsOf(four)).toHaveLength(4);
    const two = ok(removeShortcutPoint(ok(removeShortcutPoint(four, 0, 1)), 0, 1));
    expect(pointsOf(two)).toHaveLength(2);
    expect(removeShortcutPoint(two, 0, 0).ok).toBe(false);
  });

  test('height and width are set per point, and the usual ones stay out of the file', () => {
    const set = ok(setShortcutPoint(ok(setShortcutPoint(drawn, 0, 1, 'widthM', 9)), 0, 1, 'y', 0.5));
    expect(pointsOf(set)[1]).toMatchObject({ widthM: 9, y: 0.5 });
    expect(pointsOf(ok(setShortcutPoint(ok(setShortcutPoint(set, 0, 1, 'widthM', undefined)), 0, 1, 'y', undefined)))[1]).toEqual(pointsOf(drawn)[1]);
    expect(setShortcutPoint(drawn, 0, 1, 'widthM', -1).ok).toBe(false);
  });

  test('without the last one the level is as it was', () => {
    expect(ok(removeShortcut(drawn, 0))).toEqual(bare);
  });

  test('a click finds it by its curve', () => {
    expect(shortcutAt(drawn, null, x0 + 30, z + 11)).toBe(0);
    expect(shortcutAt(drawn, null, x0 + 30, z + 40)).toBeNull();
  });

  test('one that cars cannot drive is a warning that leads to it', () => {
    const doc = ok(addShortcut(bare, [[x0, z], [x0 + 30, z]]));
    const { level: read } = openLevelData(doc, { kind: 'bundled', id: 'midtown-classic' } as never);
    expect(levelWarnings(doc, GAME_CONTENT, bakeLevel(read!, GAME_CONTENT))).toContainEqual({ message: 'shortcut 1: both ends have to be on a road at ground level', shortcut: 0 });
  });
});

import { describe, expect, test } from 'bun:test';
import { bakeLevel, surfaceAt } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { bundledLevelFile, openLevelData } from '../src/editor/levelSource';
import type { LevelDoc } from '../src/editor/levelEdits';
import {
  addArea,
  addPath,
  insertOutlinePoint,
  insertPathPoint,
  moveOutlinePoint,
  movePathPoint,
  pathAt,
  pathList,
  pathPoint,
  pointHandles,
  removeOutlinePoint,
  removePath,
  removePathPoint,
  setPathField,
  setPathPointHeight,
  snapPathPoint,
} from '../src/editor/pathEdits';
import type { Level } from '@metro/content';

/*
 * The editor's tools for real-city layouts: roads at any angle (straight,
 * curved, raised) and water, parks and plazas drawn as outlines.
 */

function midtown(): LevelDoc {
  return structuredClone(bundledLevelFile('midtown-classic')!.data) as LevelDoc;
}

function ok(r: { ok: true; doc: LevelDoc } | { ok: false; error: string }): LevelDoc {
  if (!r.ok) throw new Error(r.error);
  return r.doc;
}

const STYLE = { widthM: 16, kind: 'street' as const, curveRadiusM: 0 };

describe('drawing roads at any angle', () => {
  test('a new road is written with only what differs from the defaults, and validates', () => {
    const doc = ok(addPath(midtown(), [pathPoint(-210.4, 150.2), pathPoint(60, -60)], STYLE));
    const p = pathList(doc).at(-1)!;
    expect(p).toEqual({ id: 'road', points: [[-210, 150], [60, -60]], widthM: 16 });
    const second = ok(addPath(doc, [pathPoint(0, 0), pathPoint(50, 50, 8)], { widthM: 20, kind: 'freeway', curveRadiusM: 40 }));
    expect(pathList(second).at(-1)).toEqual({ id: 'road-2', points: [[0, 0], [50, 50, 8]], curveRadiusM: 40, kind: 'freeway' });
    const opened = openLevelData(second, 'levels/midtown/level.json');
    expect(opened.errors).toEqual([]);
    // The bake lays it: halfway along the slanted road is asphalt.
    expect(surfaceAt(opened.bake!, -75, 45, 0)).toBe('asphalt');
  });

  test('refuses a road off the map, with one point, or with two points on one spot', () => {
    expect(addPath(midtown(), [pathPoint(0, 0)], STYLE).ok).toBe(false);
    expect(addPath(midtown(), [pathPoint(0, 0), pathPoint(400, 0)], STYLE).ok).toBe(false);
    expect(addPath(midtown(), [pathPoint(0, 0), pathPoint(0.2, 0.3)], STYLE).ok).toBe(false);
  });

  test('points move, go in, come out and rise; a road keeps two', () => {
    let doc = ok(addPath(midtown(), [pathPoint(-100, -100), pathPoint(100, 100)], STYLE));
    const i = pathList(doc).length - 1;
    doc = ok(insertPathPoint(doc, i, 0, 0, 30));
    expect(pathList(doc)[i].points).toEqual([[-100, -100], [0, 30], [100, 100]]);
    doc = ok(movePathPoint(doc, i, 1, 10.6, 20.2));
    expect(pathList(doc)[i].points[1]).toEqual([11, 20]);
    doc = ok(setPathPointHeight(doc, i, 2, 8));
    expect(pathList(doc)[i].points[2]).toEqual([100, 100, 8]);
    // A point put in between takes the height between its neighbours'; moving keeps a height.
    doc = ok(insertPathPoint(doc, i, 1, 50, 60));
    expect(pathList(doc)[i].points[2]).toEqual([50, 60, 4]);
    doc = ok(movePathPoint(doc, i, 2, 55, 60));
    expect(pathList(doc)[i].points[2]).toEqual([55, 60, 4]);
    doc = ok(setPathPointHeight(doc, i, 2, 0));
    expect(pathList(doc)[i].points[2]).toEqual([55, 60]);
    doc = ok(removePathPoint(doc, i, 1));
    doc = ok(removePathPoint(doc, i, 1));
    expect(removePathPoint(doc, i, 0).ok).toBe(false);
    doc = ok(setPathField(doc, i, 'kind', 'local'));
    expect(pathList(doc)[i].kind).toBe('local');
    doc = ok(setPathField(doc, i, 'kind', undefined));
    expect('kind' in pathList(doc)[i]).toBe(false);
    expect(pathList(ok(removePath(doc, i))).length).toBe(i);
  });

  test('a click near a road picks it; a new point snaps onto a junction at its height', () => {
    const doc = ok(addPath(midtown(), [pathPoint(-100, -100), pathPoint(100, 100)], STYLE));
    const i = pathList(doc).length - 1;
    expect(pathAt(doc, 3, -3)).toBe(i);
    expect(pathAt(doc, 30, -30)).toBe(null);
    const bake = openLevelData(doc, 'x').bake;
    // The grid junction at (-30, -30) is 4 m away.
    expect(snapPathPoint(doc, bake, -27, -32, 6)).toEqual({ x: -30, z: -30, snapped: true });
    // Up on a deck the street junction is not there to join.
    expect(snapPathPoint(doc, bake, -27, -32, 6, 8)).toEqual({ x: -27, z: -32, snapped: false });
    expect(snapPathPoint(doc, bake, -15.4, -11.6, 6).snapped).toBe(false);
  });

  test('handles sit on each point and in the middle of each side', () => {
    const open = pointHandles([[0, 0], [10, 0], [10, 10]], false);
    expect(open.mids).toEqual([[5, 0], [10, 5]]);
    const closed = pointHandles([[0, 0], [10, 0], [10, 10]], true);
    expect(closed.mids.length).toBe(3);
  });
});

describe('drawing water, parks and plazas', () => {
  test('each kind of area is written as the schema wants it and bakes', () => {
    let doc = midtown();
    doc = ok(addArea(doc, 'water', [[-180, -185], [-150, -188], [-140, -150]]));
    doc = ok(addArea(doc, 'channel', [[-75, -300], [-60, -100], [-90, 100]], 30));
    doc = ok(addArea(doc, 'grass', [[-200, -200], [-130, -200], [-130, -130]]));
    doc = ok(addArea(doc, 'plaza', [[100, 100], [120, 100], [120, 120]]));
    const added = doc.entities!.slice(-4);
    expect(added[0]).toEqual({ kind: 'water', id: 'water', points: [[-180, -185], [-150, -188], [-140, -150]] });
    expect(added[1]).toEqual({ kind: 'water', id: 'river', line: [[-75, -300], [-60, -100], [-90, 100]], widthM: 30 });
    expect(added[2]).toMatchObject({ kind: 'ground', id: 'park', surface: 'grass' });
    expect(added[3]).toMatchObject({ kind: 'ground', id: 'plaza', surface: 'plaza' });
    const opened = openLevelData(doc, 'x');
    expect(opened.errors).toEqual([]);
    expect(opened.bake!.water.areas.length).toBeGreaterThan(3);
    expect(addArea(midtown(), 'water', [[0, 0], [10, 0]]).ok).toBe(false);
    expect(addArea(midtown(), 'channel', [[0, 0]]).ok).toBe(false);
  });

  test('outline points move, go in and come out; an outline keeps three, a river two', () => {
    let doc = ok(addArea(midtown(), 'water', [[0, 0], [40, 0], [40, 40]]));
    const i = doc.entities!.length - 1;
    const pts = () => (doc.entities![i] as { points: Array<[number, number]> }).points;
    doc = ok(insertOutlinePoint(doc, i, 2, 0, 40));
    expect(pts()).toEqual([[0, 0], [40, 0], [40, 40], [0, 40]]);
    doc = ok(moveOutlinePoint(doc, i, 3, -5.4, 44.6));
    expect(pts()[3]).toEqual([-5, 45]);
    doc = ok(removeOutlinePoint(doc, i, 0));
    expect(removeOutlinePoint(doc, i, 0).ok).toBe(false);
    let river = ok(addArea(midtown(), 'channel', [[0, -100], [0, 100]], 20));
    const j = river.entities!.length - 1;
    river = ok(insertOutlinePoint(river, j, 0, 10, 0));
    expect((river.entities![j] as { line: unknown }).line).toEqual([[0, -100], [10, 0], [0, 100]]);
    river = ok(removeOutlinePoint(river, j, 1));
    expect(removeOutlinePoint(river, j, 0).ok).toBe(false);
  });

  test('a park drawn across a road leaves the road drivable', () => {
    const doc = ok(addArea(midtown(), 'grass', [[-60, -60], [0, -60], [0, 0], [-60, 0]]));
    const bake = bakeLevel(openLevelData(doc, 'x').level as Level, GAME_CONTENT);
    expect(surfaceAt(bake, -30, -45, 0)).toBe('asphalt');
    expect(surfaceAt(bake, -50, -50, 0)).toBe('grass');
  });
});

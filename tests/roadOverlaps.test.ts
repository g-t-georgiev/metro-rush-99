import { describe, expect, test } from 'bun:test';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { levelWarnings } from '../src/editor/levelWarnings';
import { openLevelData } from '../src/editor/levelSource';
import type { LevelDoc } from '../src/editor/levelEdits';
import { findRoadOverlaps, RoadLine, separateRoads } from '../src/editor/roadOverlaps';
import { LatLon, OsmData } from '../src/editor/osm/osmData';
import { osmToLevel } from '../src/editor/osm/osmToLevel';

/* Bug report: roads drawn on top of each other, with the lanes of one on the tarmac of the next. */

const road = (points: RoadLine['points'], widthM: number, oneWay = false): RoadLine => ({ points, widthM, oneWay });
const readLevel = async (id: string): Promise<LevelDoc> => JSON.parse(await Bun.file(new URL(`../content/levels/${id}/level.json`, import.meta.url)).text());

describe('finding roads that overlap', () => {
  test('two carriageways closer than their widths, with how far and how deep', () => {
    const [o, ...rest] = findRoadOverlaps([road([[0, 0], [200, 0]], 12, true), road([[200, 8], [0, 8]], 12, true)]);
    expect(rest).toEqual([]);
    expect([o.a, o.b, o.lengthM]).toEqual([0, 1, 200]);
    expect(o.depthM).toBeCloseTo(4);
    expect(o.z).toBe(0);
  });

  test('a road without a width counts as a full street', () => {
    expect(findRoadOverlaps([{ points: [[0, 0], [200, 0]] }, { points: [[0, 15], [200, 15]] }])).toHaveLength(1);
    expect(findRoadOverlaps([{ points: [[0, 0], [200, 0]] }, { points: [[0, 21], [200, 21]] }])).toEqual([]);
  });

  test('kerbs that touch, crossings and decks over streets are fine', () => {
    const street = road([[0, 0], [200, 0]], 12);
    expect(findRoadOverlaps([street, road([[0, 11.5], [200, 11.5]], 12)])).toEqual([]);
    expect(findRoadOverlaps([street, road([[100, -100], [100, 100]], 12)])).toEqual([]);
    expect(findRoadOverlaps([street, road([[0, 2, 7], [200, 2, 7]], 12)])).toEqual([]);
  });

  test('a slip road leaving at a shallow angle is a fork', () => {
    const main = road([[0, 0], [300, 0]], 6, true);
    expect(findRoadOverlaps([main, road([[0, 0], [150, 9]], 6, true)])).toEqual([]);
    // One that crosses over to the other side parts from it both ways.
    expect(findRoadOverlaps([main, road([[60, -8], [240, 8]], 6, true)])).toEqual([]);
  });

  test('roads that meet and then run on side by side still overlap', () => {
    const twin = road([[0, 0], [40, 2], [300, 2]], 6, true);
    expect(findRoadOverlaps([road([[0, 0], [300, 0]], 6, true), twin])).toHaveLength(1);
  });
});

describe('separating roads', () => {
  test('narrows both until their edges meet and changes nothing else', () => {
    const before = [road([[0, 0], [200, 0]], 12, true), road([[200, 8], [0, 8]], 12, true), road([[0, 100], [200, 100]], 12)];
    const after = separateRoads(before);
    expect(findRoadOverlaps(after)).toEqual([]);
    expect(after.map((p) => p.widthM)).toEqual([8, 8, 12]);
    expect(after.map((p) => p.points)).toEqual(before.map((p) => p.points));
    expect(after[2]).toBe(before[2]);
    expect(before[0].widthM).toBe(12);
  });

  test('never narrower than traffic needs, nor wider than it was', () => {
    expect(separateRoads([road([[0, 0], [200, 0]], 12), road([[0, 2], [200, 2]], 12, true)]).map((p) => p.widthM)).toEqual([8, 6]);
    expect(separateRoads([road([[0, 0], [200, 0]], 5, true), road([[0, 3], [200, 3]], 5, true)]).map((p) => p.widthM)).toEqual([5, 5]);
  });
});

describe('where it is used', () => {
  test('an import from OpenStreetMap comes out without overlaps', () => {
    const at = (x: number, z: number): LatLon => [-z / 110_574, x / 111_320];
    const way = (id: number, coords: LatLon[]) => ({ id, tags: { highway: 'primary', lanes: '3', oneway: 'yes' }, coords });
    const data = {
      bounds: { minLat: -0.003, maxLat: 0.003, minLon: -0.003, maxLon: 0.003 },
      ways: [way(1, [at(-200, 0), at(200, 0)]), way(2, [at(200, 9), at(-200, 9)])],
      relations: [],
    } as unknown as OsmData;
    const { level } = osmToLevel(data, { id: 'twin', name: 'Twin', halfExtent: 300, centerLat: 0, centerLon: 0 });
    expect(level.roads.paths).toHaveLength(2);
    expect(findRoadOverlaps(level.roads.paths!)).toEqual([]);
    expect(level.roads.paths!.every((p) => p.widthM === 9)).toBe(true);
  });

  test('the editor names both roads and the place', async () => {
    const doc = await readLevel('chicago');
    const p = doc.roads.paths![0];
    const twin = { ...doc, roads: { ...doc.roads, paths: [...doc.roads.paths!, p] } } as LevelDoc;
    const opened = openLevelData(twin, 'twin.json');
    const messages = levelWarnings(twin, GAME_CONTENT, opened.bake!).map((w) => w.message).filter((m) => m.includes('overlap by'));
    expect(messages.some((m) => m.startsWith('road 0 from') && m.includes(`and road ${doc.roads.paths!.length} from`) && /near \(-?\d+, -?\d+\)/.test(m))).toBe(true);
  }, 30_000);

  test('neither city has roads that overlap', async () => {
    for (const id of ['midtown', 'chicago']) expect([id, findRoadOverlaps((await readLevel(id)).roads.paths!)]).toEqual([id, []]);
  });
});

import { describe, expect, test } from 'bun:test';
import { clipPolygonOutside, clipPolylineOutside, polygonArea } from '../src/editor/osm/geometry';
import { boundsAroundCenter, fetchOsmTile, OsmMirrorSpec } from '../src/editor/osm/osmClient';
import { OsmData, OsmWay, parseOsm } from '../src/editor/osm/osmData';
import { MAX_RAMP_SLOPE, mergeOsmLevel, osmToLevel } from '../src/editor/osm/osmToLevel';
import { openLevelData } from '../src/editor/levelSource';
import { findRoadOverlaps } from '../src/editor/roadOverlaps';

const LAT0 = 41.88;
const LON0 = -87.63;
const M_PER_LON = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
const ll = (x: number, z: number): [number, number] => [LAT0 - z / 110_574, LON0 + x / M_PER_LON];
const way = (id: number, pts: Array<[number, number]>, tags: Record<string, string>): OsmWay => ({ id, coords: pts.map(([x, z]) => ll(x, z)), nodeIds: pts.map((p) => Math.round((p[0] + 5000) * 10_000 + p[1] + 5000)), tags });
const box = (id: number, x: number, z: number, half: number, tags: Record<string, string>) =>
  way(id, [[x - half, z - half], [x + half, z - half], [x + half, z + half], [x - half, z + half], [x - half, z - half]], tags);
const levelOf = (ways: OsmWay[], halfExtent: number, more: { maxBuildings?: number; mappedHalfExtent?: number } = {}) =>
  osmToLevel({ bounds: null, ways, relations: [] } as OsmData, { id: 'town', name: 'Town', halfExtent, centerLat: LAT0, centerLon: LON0, ...more }).level;

describe('answers from broken map servers', () => {
  const PAGE = '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html><body>Error: runtime error: open64: 2 No such file or directory</body></html>';
  const answer = (id: number, remark?: string) =>
    JSON.stringify({ elements: [{ type: 'way', id, tags: { highway: 'primary' }, geometry: [{ lat: LAT0, lon: LON0 }, { lat: LAT0 + 0.001, lon: LON0 }] }], ...(remark ? { remark } : {}) });

  test('an error page is an error, not an empty area', () => {
    expect(() => parseOsm(PAGE)).toThrow('not OpenStreetMap data');
    expect(parseOsm('<?xml version="1.0"?><osm version="0.6"></osm>').ways).toEqual([]);
  });

  test('the next server is asked after an error page or an answer cut short', async () => {
    const mirrors = ['page', 'partial', 'good'].map((id): OsmMirrorSpec => ({ id, label: id, kind: 'overpass', url: `https://${id}.example/api/interpreter` }));
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('page')) return new Response(PAGE);
      return new Response(url.includes('partial') ? answer(1, 'runtime error: Query timed out in "query" at line 1 after 91 seconds.') : answer(2));
    }) as typeof fetch;
    const res = await fetchOsmTile(boundsAroundCenter(LAT0, LON0, 300), { mirrors, fetchFn, useCache: false, maxRetriesPerMirror: 0 });
    expect(res.mirror).toBe('good');
    expect(res.data.ways.map((w) => w.id)).toEqual([2]);
  });
});

describe('cutting away the mapped square', () => {
  test('a line keeps its parts outside', () => {
    expect(clipPolylineOutside([[-30, 0], [30, 0]], 10)).toEqual([[[-30, 0], [-10, 0]], [[10, 0], [30, 0]]]);
    expect(clipPolylineOutside([[-5, 0], [5, 0]], 10)).toEqual([]);
    expect(clipPolylineOutside([[20, -5], [20, 5], [0, 5]], 10)).toEqual([[[20, -5], [20, 5], [10, 5]]]);
  });

  test('a shape keeps its area outside', () => {
    const area = clipPolygonOutside([[-20, -20], [20, -20], [20, 20], [-20, 20]], 10).reduce((s, p) => s + Math.abs(polygonArea(p)), 0);
    expect(area).toBeCloseTo(1600 - 400);
  });
});

describe('expanding a level', () => {
  const STREET = way(1, [[-600, 0], [600, 0]], { highway: 'primary' });
  const BRIDGE = way(2, [[0, 100], [500, 100]], { highway: 'secondary', bridge: 'yes', layer: '1' });
  const BRIDGE_END = way(3, [[500, 100], [600, 100]], { highway: 'secondary' });
  const LAKE = way(4, [[150, -200], [500, -200], [500, -80], [150, -80], [150, -200]], { natural: 'water' });
  const REMOVED = way(5, [[-200, 60], [200, 60]], { highway: 'residential' });
  const ALL = [STREET, BRIDGE, BRIDGE_END, LAKE, REMOVED];
  const base = levelOf([STREET, BRIDGE, LAKE], 250);

  test('a road cut off at the old edge goes on from there, and is not laid twice', () => {
    const { level } = mergeOsmLevel(base, levelOf(ALL, 550), { keepInside: true });
    expect(findRoadOverlaps(level.roads.paths!)).toEqual([]);
    const along = level.roads.paths!.filter((p) => p.points.every((q) => Math.abs(q[1]) < 1));
    const ends = along.map((p) => p.points.map((q) => q[0])).map((xs) => [Math.min(...xs), Math.max(...xs)]).sort((a, b) => a[0] - b[0]);
    expect(ends).toEqual([[-538, -238], [-238, 238], [238, 538]]);
    expect(openLevelData(level, 'levels/town/level.json').errors).toEqual([]);
  });

  test('what was taken out by hand stays out, unless asked for', () => {
    const at60 = (keepInside: boolean) => mergeOsmLevel(base, levelOf(ALL, 550), { keepInside }).level.roads.paths!.some((p) => p.points.every((q) => Math.abs(q[1] - 60) < 1));
    expect(at60(true)).toBe(false);
    expect(at60(false)).toBe(true);
  });

  test('filling in does not lay the longer road over the old one either', () => {
    const { level } = mergeOsmLevel(base, levelOf(ALL, 550), { keepInside: false });
    expect(findRoadOverlaps(level.roads.paths!)).toEqual([]);
  });

  test('a bridge brought down at the old edge climbs again at a ramp grade', () => {
    const lowered = structuredClone(base);
    const deck = lowered.roads.paths!.find((p) => p.points.some((q) => (q[2] ?? 0) > 5))!;
    const last = deck.points[deck.points.length - 1];
    deck.points[deck.points.length - 1] = [last[0], last[1]];
    const { level } = mergeOsmLevel(lowered, levelOf(ALL, 550), { keepInside: true });
    const added = level.roads.paths!.slice(lowered.roads.paths!.length).filter((p) => p.points.every((q) => Math.abs(q[1] - 100) < 1));
    expect(added.length).toBeGreaterThan(0);
    expect(added.some((p) => p.points.some((q) => Math.hypot(q[0] - last[0], q[1] - last[1]) < 0.5 && !q[2]))).toBe(true);
    for (const p of added) {
      for (let i = 1; i < p.points.length; i++) {
        const [a, b] = [p.points[i - 1], p.points[i]];
        expect(Math.abs((b[2] ?? 0) - (a[2] ?? 0)) / Math.hypot(b[0] - a[0], b[1] - a[1])).toBeLessThanOrEqual(MAX_RAMP_SLOPE);
      }
    }
  });

  test('a lake the old edge cut becomes whole, once', () => {
    const { level } = mergeOsmLevel(base, levelOf(ALL, 550), { keepInside: true });
    const lakes = level.entities!.filter((e) => e.kind === 'water');
    expect(lakes.length).toBe(1);
    expect(Math.max(...(lakes[0] as { points: number[][] }).points.map((p) => p[0]))).toBeCloseTo(500, 0);
  });

  test('the building limit is for the new area', () => {
    const town = [STREET, ...[0, 1, 2, 3].map((i) => box(10 + i, -150 + i * 60, 80, 15, { building: 'yes' })), box(20, 400, 80, 10, { building: 'yes' })];
    const old = levelOf(town, 250);
    const { diff } = mergeOsmLevel(old, levelOf(town, 550, { maxBuildings: 1, mappedHalfExtent: 250 }), { keepInside: true });
    expect(diff.addedBuildings).toBe(1);
  });
});

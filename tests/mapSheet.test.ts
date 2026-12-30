import { describe, expect, test } from 'bun:test';
import type { CityMapLayout } from '@metro/sim/game/cityBake';
import { MapSheet } from '../src/ui/minimap/mapSheet';
import { radarRangeMeters, type RadarView } from '../src/ui/minimap/radarMath';

type Call = [name: string, ...args: number[]];

/** A canvas that only notes what is drawn on it. */
function paper() {
  const calls: Call[] = [];
  const pen = new Proxy({} as Record<string, unknown>, {
    get: (own, key: string) => own[key] ?? ((...args: unknown[]) => void calls.push([key, ...args.filter((a) => typeof a === 'number')])),
    set: (own, key: string, value) => {
      own[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { calls, pen, canvas: { width: 0, height: 0, getContext: () => pen } as unknown as HTMLCanvasElement };
}

/** A street every 100 m, 3.6 km each way. */
const roads: CityMapLayout['pathRoads'] = [];
for (let at = -1800; at <= 1800; at += 100) {
  for (let from = -1800; from < 1800; from += 100) roads.push([at, from, at, from + 100, 12], [from, at, from + 100, at, 12]);
}
const layout: CityMapLayout = {
  halfExtent: 1800,
  avenuesX: [],
  streetsZ: [],
  pathRoads: roads,
  deckRoads: [],
  bridgeRoads: [],
  blocks: [{ x: 0, z: 60, w: 20, d: 30, kind: 'bridge' }] as unknown as CityMapLayout['blocks'],
  areas: [],
  elLoopRect: null,
};

function setUp() {
  const [sheetPaper, screen] = [paper(), paper()];
  const sheet = new MapSheet(layout, 1, () => sheetPaper.canvas);
  const show = (x: number, z: number, headingRad = 0, speedKmh = 0, bridgeUp = false) => {
    const range = radarRangeMeters(speedKmh);
    const view: RadarView = { centerX: x, centerZ: z, headingRad, cx: 90, cy: 90, radiusPx: 83, pxPerMeter: 83 / range };
    sheet.draw(screen.pen, view, bridgeUp);
    return sheet.covers(x, z, range);
  };
  return { sheet, show, ...sheetPaper, screen };
}

describe('the sheet under the small map', () => {
  test('is drawn once for a car that stands and turns', () => {
    const { sheet, show, calls, screen } = setUp();
    for (let i = 0; i < 100; i++) expect(show(10, 20, i / 10)).toBe(true);
    expect(sheet.drawn).toBe(1);
    const drawn = calls.length;
    show(12, 20);
    expect(calls.length).toBe(drawn);
    expect(screen.calls.filter(([name]) => name === 'drawImage')).toHaveLength(101);
  });

  test('always reaches past the rim on a fast drive with turns, and is seldom drawn', () => {
    const { sheet, show } = setUp();
    let [x, z, heading] = [-1500, 1500, 0.4];
    const [ms, sec] = [60, 60];
    for (let i = 0; i < sec * 60; i++) {
      heading += Math.sin(i / 90) * 0.01;
      x += (Math.sin(heading) * ms) / 60;
      z -= (Math.cos(heading) * ms) / 60;
      expect(show(x, z, heading, ms * 3.6)).toBe(true);
    }
    expect(sheet.drawn).toBeLessThan((sec * ms) / 100);
  });

  test('has every road within sight, and few of the others', () => {
    const { show, calls } = setUp();
    show(330, -470, 1, 200);
    const from = new Set(calls.filter(([name]) => name === 'moveTo').map(([, x, z]) => `${x},${z}`));
    const seen = roads.filter(([ax, az, bx, bz]) => Math.hypot((ax + bx) / 2 - 330, (az + bz) / 2 + 470) < 200);
    expect(seen.length).toBeGreaterThan(20);
    for (const [ax, az] of seen) expect(from.has(`${ax},${az}`)).toBe(true);
    // Twice each: the dark edge, then the road.
    expect(calls.filter(([name]) => name === 'stroke').length).toBeLessThan(roads.length / 5);
  });

  test('is drawn again when the bridge goes up', () => {
    const { sheet, show } = setUp();
    show(0, 0);
    show(0, 0, 0, 0, true);
    show(0, 0, 0, 0, true);
    expect(sheet.drawn).toBe(2);
    show(0, 0);
    expect(sheet.drawn).toBe(3);
  });
});

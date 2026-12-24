import { describe, expect, test } from 'bun:test';
import { CANVAS_PX, coordinatesAt, coordinateText, type MapView, mapToWorld, worldToMap } from '../src/ui/menu/mapView';

const HALF = 1800;

describe('coordinates on the big map', () => {
  test('a point of the map is the place drawn there, at every zoom and pan', () => {
    const views: MapView[] = [
      { panX: 0, panZ: 0, zoom: 1, halfExtent: HALF },
      { panX: -420, panZ: 610, zoom: 2.5, halfExtent: HALF },
      { panX: 900, panZ: -1300, zoom: 6, halfExtent: HALF },
    ];
    for (const v of views) {
      for (const [dx, dz] of [[0, 0], [110, -75], [-160, 90]]) {
        const [x, z] = [v.panX + dx, v.panZ + dz];
        const at = worldToMap(v, x, z);
        const back = mapToWorld(v, at.x / CANVAS_PX, at.y / CANVAS_PX);
        expect(back.x).toBeCloseTo(x, 6);
        expect(back.z).toBeCloseTo(z, 6);
      }
    }
  });

  test('known points: the middle is the pan, and zooming in halves the way from it', () => {
    const v = { panX: 200, panZ: -100, zoom: 2, halfExtent: HALF };
    expect(mapToWorld(v, 0.5, 0.5)).toEqual({ x: 200, z: -100 });
    // 536 of the 560 units show the 3600 m at zoom 1.
    const quarter = (0.25 * 560 * 3600) / 536;
    expect(mapToWorld({ ...v, zoom: 1, panX: 0, panZ: 0 }, 0.75, 0.25).x).toBeCloseTo(quarter, 6);
    expect(mapToWorld(v, 0.75, 0.25).x).toBeCloseTo(200 + quarter / 2, 6);
    expect(mapToWorld(v, 0.75, 0.25).z).toBeCloseTo(-100 - quarter / 2, 6);
  });

  test('whole metres, and nothing off the map or outside the city', () => {
    const v = { panX: 0, panZ: 0, zoom: 1, halfExtent: HALF };
    expect(coordinateText(121.2, 379.5)).toBe('121 m, 380 m');
    expect(coordinateText(-0.3, -515.8)).toBe('0 m, -516 m');
    expect(coordinatesAt(v, 0.5, 0.5)).toBe('0 m, 0 m');
    expect(coordinatesAt(v, 0.005, 0.5)).toBeNull();
    expect(coordinatesAt({ ...v, zoom: 3 }, 1.01, 0.5)).toBeNull();
  });
});

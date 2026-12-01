import { describe, expect, test } from 'bun:test';
import {
  angleDelta,
  isInsideRadar,
  northOnRim,
  pinToRim,
  projectToRadar,
  radarRangeMeters,
  RadarView,
} from '../src/ui/minimap/radarMath';

function view(headingRad: number, over: Partial<RadarView> = {}): RadarView {
  return { centerX: 100, centerZ: 50, headingRad, cx: 88, cy: 88, radiusPx: 86, pxPerMeter: 0.5, ...over };
}

/** A point `dist` metres straight ahead of a player at (100, 50) with this heading. */
function ahead(headingRad: number, dist: number): [number, number] {
  return [100 + Math.sin(headingRad) * dist, 50 - Math.cos(headingRad) * dist];
}

describe('heading-up radar projection', () => {
  test('the player sits at the centre whatever the heading', () => {
    for (const h of [0, 1, -2.5, Math.PI]) {
      const p = projectToRadar(view(h), 100, 50);
      expect(p.x).toBeCloseTo(88, 6);
      expect(p.y).toBeCloseTo(88, 6);
    }
  });

  test('whatever is straight ahead is drawn straight up', () => {
    for (const h of [0, 0.7, Math.PI / 2, -2, Math.PI]) {
      const [wx, wz] = ahead(h, 40);
      const p = projectToRadar(view(h), wx, wz);
      expect(p.x).toBeCloseTo(88, 6);
      expect(p.y).toBeCloseTo(88 - 20, 6); // 40 m * 0.5 px/m above centre
    }
  });

  test('facing east (+X), map north is on the left', () => {
    const p = projectToRadar(view(Math.PI / 2), 100, 50 - 40); // 40 m north
    expect(p.x).toBeCloseTo(88 - 20, 6);
    expect(p.y).toBeCloseTo(88, 6);
  });

  test('the player’s right stays on screen right', () => {
    const h = 0.9;
    const right: [number, number] = [100 + Math.cos(h) * 30, 50 + Math.sin(h) * 30];
    const p = projectToRadar(view(h), right[0], right[1]);
    expect(p.x).toBeCloseTo(88 + 15, 6);
    expect(p.y).toBeCloseTo(88, 6);
  });
});

describe('rim helpers', () => {
  test('north badge: top when facing north, left when facing east, bottom when facing south', () => {
    const top = northOnRim(view(0), 9);
    expect([top.x, top.y]).toEqual([88, 88 - 77]);
    const left = northOnRim(view(Math.PI / 2), 9);
    expect(left.x).toBeCloseTo(88 - 77, 6);
    expect(left.y).toBeCloseTo(88, 6);
    const bottom = northOnRim(view(Math.PI), 9);
    expect(bottom.y).toBeCloseTo(88 + 77, 6);
  });

  test('an off-map target is pinned to the rim in its own direction', () => {
    const v = view(0);
    const far = projectToRadar(v, 100 + 1000, 50); // 1 km east, facing north -> far right
    expect(isInsideRadar(v, far)).toBe(false);
    const pin = pinToRim(v, far, 9);
    expect(pin.pinned).toBe(true);
    expect(pin.x).toBeCloseTo(88 + 77, 6);
    expect(pin.y).toBeCloseTo(88, 6);
    expect(pin.angleRad).toBeCloseTo(0, 6);
  });

  test('a target inside the disc is left where it is', () => {
    const v = view(0);
    const near = projectToRadar(v, 110, 40);
    const pin = pinToRim(v, near, 9);
    expect(pin.pinned).toBe(false);
    expect([pin.x, pin.y]).toEqual([near.x, near.y]);
  });
});

describe('smoothing and zoom', () => {
  test('angleDelta takes the short way round', () => {
    expect(angleDelta(3, -3)).toBeCloseTo(2 * Math.PI - 6, 6);
    expect(angleDelta(-3, 3)).toBeCloseTo(6 - 2 * Math.PI, 6);
    expect(angleDelta(0.2, 0.5)).toBeCloseTo(0.3, 6);
  });

  test('range widens with speed and stays bounded', () => {
    expect(radarRangeMeters(0)).toBe(110);
    expect(radarRangeMeters(80)).toBeGreaterThan(110);
    expect(radarRangeMeters(500)).toBe(200);
    expect(radarRangeMeters(-20)).toBe(110);
  });
});

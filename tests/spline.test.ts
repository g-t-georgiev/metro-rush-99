import { describe, expect, test } from 'bun:test';
import { sampleSpline, type SplinePoint } from '@metro/sim/engine/spline';

const at = (x: number, z: number, y = 0, widthM = 7): SplinePoint => ({ x, y, z, widthM });
const turns = (c: readonly SplinePoint[]): number[] =>
  c.slice(1, -1).map((p, i) => {
    const [a, b] = [Math.atan2(p.z - c[i].z, p.x - c[i].x), Math.atan2(c[i + 2].z - p.z, c[i + 2].x - p.x)];
    return Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
  });

describe('the shared curve', () => {
  test('two points make a straight line', () => {
    for (const p of sampleSpline([at(0, 0), at(30, 40)], 5)) expect(p.x * 40 - p.z * 30).toBeCloseTo(0, 6);
  });

  test('it goes through every control point, in order', () => {
    const points = [at(0, 0), at(40, 5), at(60, 50), at(20, 90)];
    const curve = sampleSpline(points, 4);
    const places = points.map((p) => curve.findIndex((c) => Math.hypot(c.x - p.x, c.z - p.z) < 1e-9));
    expect(places[0]).toBe(0);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places[3]).toBe(curve.length - 1);
  });

  test('it has no corner, not even at a control point', () => {
    expect(Math.max(...turns(sampleSpline([at(0, 0), at(50, 0), at(50, 50), at(100, 50)], 1)))).toBeLessThan(0.15);
  });

  test('two points close together make no loop', () => {
    const curve = sampleSpline([at(0, 0), at(50, 0), at(52, 2), at(52, 60)], 1);
    expect(Math.max(...turns(curve))).toBeLessThan(0.7);
    for (let i = 1; i < curve.length; i++) expect(curve[i].z).toBeGreaterThan(curve[i - 1].z - 0.05 - (curve[i].x < 50 ? 1 : 0));
  });

  test('height and width stay between those of the control points', () => {
    const curve = sampleSpline([at(0, 0, 0, 6), at(20, 0, 2, 10), at(40, 10, 2, 8)], 2);
    for (const p of curve) {
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(2);
      expect(p.widthM).toBeGreaterThanOrEqual(6);
      expect(p.widthM).toBeLessThanOrEqual(10);
    }
  });

  test('from the other end it is the same curve', () => {
    const points = [at(0, 0), at(40, 5), at(60, 50)];
    const [there, back] = [sampleSpline(points, 4), sampleSpline([...points].reverse(), 4).reverse()];
    there.forEach((p, i) => expect(Math.hypot(p.x - back[i].x, p.z - back[i].z)).toBeLessThan(1e-6));
  });
});

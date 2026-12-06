import { describe, expect, test } from 'bun:test';
import { mat4, Mat4, Vec3 } from '@metro/sim/engine/math';
import { createShadowFrustum, fitShadowFrustum, shadowFocus } from '../src/engine/shadowMap';

function project(m: Mat4, p: Readonly<Vec3>): [number, number, number] {
  const x = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12];
  const y = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13];
  const z = m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14];
  const w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
  return [x / w, y / w, z / w];
}

const SUN = { x: 0.52, y: 0.76, z: 0.39 };

describe('sun shadow box', () => {
  test('mat4.ortho maps the box corners onto the clip cube', () => {
    const m = mat4.ortho(mat4.create(), -10, 10, -5, 5, 1, 101);
    for (const v of project(m, { x: -10, y: -5, z: -1 })) expect(v).toBeCloseTo(-1, 6);
    const far = project(m, { x: 10, y: 5, z: -101 });
    expect(far[0]).toBeCloseTo(1, 6);
    expect(far[1]).toBeCloseTo(1, 6);
    expect(far[2]).toBeCloseTo(1, 6);
  });

  test('the centre lands mid-map and the box spans the radius', () => {
    const f = fitShadowFrustum(createShadowFrustum(), SUN, { x: 40, y: 0, z: -12 }, 80, 2048, 600);
    const c = project(f.viewProj, { x: 40, y: 0, z: -12 });
    expect(Math.abs(c[0])).toBeLessThan(2 / 2048 + 1e-6);
    expect(Math.abs(c[1])).toBeLessThan(2 / 2048 + 1e-6);
    expect(Math.abs(c[2])).toBeLessThan(0.01);
    expect(f.texelM).toBeCloseTo(160 / 2048, 9);
    // A point straight towards the sun is nearer the light (smaller depth).
    const up = project(f.viewProj, { x: 40 + SUN.x * 50, y: SUN.y * 50, z: -12 + SUN.z * 50 });
    expect(up[2]).toBeLessThan(c[2]);
  });

  test('a moving centre shifts the map by whole texels only (no crawling edges)', () => {
    const a = fitShadowFrustum(createShadowFrustum(), SUN, { x: 0, y: 0, z: 0 }, 80, 1024, 600);
    const fixed = { x: 13.37, y: 2, z: -7.1 };
    const pa = project(a.viewProj, fixed);
    for (const dx of [0.013, 0.31, 1.7, 9.99]) {
      const b = fitShadowFrustum(createShadowFrustum(), SUN, { x: dx, y: 0, z: dx * 0.5 }, 80, 1024, 600);
      const pb = project(b.viewProj, fixed);
      // In texels of the map (clip -1..1 spans the map's width).
      const shiftX = ((pb[0] - pa[0]) / 2) * 1024;
      const shiftY = ((pb[1] - pa[1]) / 2) * 1024;
      expect(Math.abs(shiftX - Math.round(shiftX))).toBeLessThan(1e-3);
      expect(Math.abs(shiftY - Math.round(shiftY))).toBeLessThan(1e-3);
    }
  });

  test('a sun straight overhead still gives a valid box', () => {
    const f = fitShadowFrustum(createShadowFrustum(), { x: 0, y: 1, z: 0 }, { x: 5, y: 0, z: 5 }, 50, 1024, 600);
    const c = project(f.viewProj, { x: 5, y: 0, z: 5 });
    expect(Number.isFinite(c[0]) && Number.isFinite(c[2])).toBe(true);
  });

  test('the box sits ahead of a chase camera and widens for a far orbit camera', () => {
    const out = { x: 0, y: 0, z: 0 };
    // Chase camera 8 m behind the car (looking towards -z).
    const r = shadowFocus(out, { x: 0, y: 3, z: 8 }, { x: 0, y: 1, z: 0 }, 90, 420);
    expect(r).toBe(90);
    expect(out.z).toBeLessThan(-30);
    expect(out.x).toBeCloseTo(0, 6);
    // Editor orbit 300 m out: wider, capped.
    expect(shadowFocus(out, { x: 0, y: 260, z: 150 }, { x: 0, y: 0, z: 0 }, 90, 420)).toBeGreaterThan(300);
    expect(shadowFocus(out, { x: 0, y: 900, z: 10 }, { x: 0, y: 0, z: 0 }, 90, 420)).toBe(420);
  });
});

import { describe, expect, test } from 'bun:test';
import { Camera } from '@metro/sim/engine/scene';
import { EntityOutline, entityOutlines, pickEntity3D } from '../src/editor/entityPick';
import { arrowEnd, dragTarget, gizmoLayout, hitGizmo, ringPoints } from '../src/editor/gizmo';
import { fitOrbit, MAX_PITCH, MIN_PITCH, orbitBy, orbitEye, OrbitView, panOrbit, projectPoint, rayGround, viewRay, zoomOrbit } from '../src/editor/orbit';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import type { LevelDoc } from '../src/editor/levelEdits';

const FOV = 55;
const W = 800;
const H = 600;

function cameraFor(v: OrbitView): Camera {
  const cam = new Camera();
  const eye = orbitEye(v);
  cam.position.x = eye.x;
  cam.position.y = eye.y;
  cam.position.z = eye.z;
  cam.target.x = v.x;
  cam.target.y = 0;
  cam.target.z = v.z;
  cam.fovDeg = FOV;
  cam.aspect = W / H;
  cam.far = 5000;
  cam.updateMatrices();
  return cam;
}

const project = (cam: Camera) => (p: { x: number; y: number; z: number }) => projectPoint(cam.viewProjMatrix, p, W, H);

describe('orbit camera', () => {
  test('fitting looks north at the middle of the level from the south', () => {
    const v = fitOrbit(320, FOV);
    const eye = orbitEye(v);
    expect(eye.z).toBeGreaterThan(0);
    expect(Math.abs(eye.x)).toBeLessThan(1e-9);
    // The level's far corners are on screen.
    const at = project(cameraFor(v));
    for (const [x, z] of [[-320, -320], [320, -320], [-320, 320], [320, 320]]) {
      const p = at({ x, y: 0, z })!;
      expect(p.x).toBeGreaterThanOrEqual(-W * 0.05);
      expect(p.x).toBeLessThanOrEqual(W * 1.05);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(H);
    }
  });

  test('a ray through a pixel lands where that ground point projects (round trip)', () => {
    const v: OrbitView = { x: 40, z: -25, yaw: 0.7, pitch: 0.6, distance: 180 };
    const cam = cameraFor(v);
    for (const [x, z] of [[40, -25], [10, 30], [90, -60]]) {
      const p = projectPoint(cam.viewProjMatrix, { x, y: 0, z }, W, H)!;
      const hit = rayGround(viewRay(v, FOV, W / H, (p.x / W) * 2 - 1, 1 - (p.y / H) * 2))!;
      expect(hit.x).toBeCloseTo(x, 4);
      expect(hit.z).toBeCloseTo(z, 4);
    }
  });

  test('turning, tilting and zooming stay in range; panning follows the pointer', () => {
    const v: OrbitView = { x: 0, z: 0, yaw: 0, pitch: 0.8, distance: 100 };
    expect(orbitBy(v, 0, 10).pitch).toBe(MAX_PITCH);
    expect(orbitBy(v, 0, -10).pitch).toBe(MIN_PITCH);
    expect(Math.abs(orbitBy(v, 7, 0).yaw)).toBeLessThanOrEqual(Math.PI);
    expect(zoomOrbit(v, 0.5).distance).toBe(50);
    expect(zoomOrbit(v, 1e-6).distance).toBeGreaterThan(0);
    // Dragging right slides the view west, so the city moves with the pointer.
    expect(panOrbit(v, 50, 0, H, FOV).x).toBeLessThan(0);
    // Dragging down brings the north closer.
    expect(panOrbit(v, 0, 50, H, FOV).z).toBeLessThan(0);
  });
});

describe('gizmo', () => {
  const v: OrbitView = { x: 0, z: 0, yaw: 0.3, pitch: 0.9, distance: 120 };
  const at = project(cameraFor(v));
  const g = gizmoLayout(5, 5, v.distance, true);

  test('each handle is found under the pointer', () => {
    const c = at(g.center)!;
    expect(hitGizmo(g, at, c.x, c.y)).toBe('free');
    const x = at(arrowEnd(g, 'x'))!;
    expect(hitGizmo(g, at, (c.x + x.x * 3) / 4, (c.y + x.y * 3) / 4)).toBe('x');
    const z = at(arrowEnd(g, 'z'))!;
    expect(hitGizmo(g, at, (c.x + z.x * 3) / 4, (c.y + z.y * 3) / 4)).toBe('z');
    const r = at(ringPoints(g)[18])!;
    expect(hitGizmo(g, at, r.x, r.y)).toBe('rotate');
    expect(hitGizmo(g, at, c.x + 300, c.y + 200)).toBeNull();
    expect(hitGizmo({ ...g, canRotate: false }, at, r.x, r.y)).toBeNull();
  });

  test('arrows keep the drag on their axis', () => {
    const start = { x: 10, z: 20 };
    const grab = { x: 12, z: 18 };
    const ground = { x: 17, z: 30 };
    expect(dragTarget('x', start, grab, ground)).toEqual({ x: 15, z: 20 });
    expect(dragTarget('z', start, grab, ground)).toEqual({ x: 10, z: 32 });
    expect(dragTarget('free', start, grab, ground)).toEqual({ x: 15, z: 32 });
  });

  test('the gizmo grows with the camera distance, so it keeps its size on screen', () => {
    expect(gizmoLayout(0, 0, 400, false).size).toBeGreaterThan(gizmoLayout(0, 0, 100, false).size);
  });
});

describe('3D picking', () => {
  const midtown = CONTENT_FILES.find((f) => f.source.endsWith('midtown/level.json'))!.data as LevelDoc;
  const outlines = entityOutlines(midtown, GAME_CONTENT);
  const scale = () => 100;

  test('structures get their height, markers a pick column, flat things none', () => {
    const tall = outlines.find((o) => o.kind === 'building')!;
    expect(tall.height).toBeGreaterThan(0);
    expect(outlines.find((o) => o.kind === 'marker')!.height).toBeGreaterThan(0);
    expect(outlines.find((o) => o.kind === 'ground')!.height).toBe(0);
  });

  const box = (index: number, x: number, h: number, kind = 'building'): EntityOutline => ({
    index,
    kind,
    layer: kind === 'ground' ? 1 : 5,
    height: h,
    shapes: [{ type: 'box', x, z: 0, w: 10, d: 10, yawRad: 0 }],
  });

  test('a tower in front hides the ground behind it', () => {
    const ray = { origin: { x: -100, y: 10, z: 0 }, dir: { x: 1, y: -0.02, z: 0 } };
    // The ray meets the ground at x = 400; the tower stands at x = 0.
    const hits = [box(0, 0, 30), box(1, 400, 0, 'ground')];
    expect(pickEntity3D(hits, ray, scale)).toBe(0);
    // A low wall the ray passes over is skipped.
    expect(pickEntity3D([box(0, 0, 2), box(1, 400, 0, 'ground')], ray, scale)).toBe(1);
  });

  test('looking straight down, a crate on a plaza beats the plaza', () => {
    const ray = { origin: { x: 1, y: 50, z: 1 }, dir: { x: 0, y: -1, z: 0 } };
    const plaza = { ...box(0, 0, 0, 'ground'), shapes: [{ type: 'box' as const, x: 0, z: 0, w: 60, d: 60, yawRad: 0 }] };
    const crate: EntityOutline = { index: 1, kind: 'prop', layer: 7, height: 0.2, shapes: [{ type: 'box', x: 0, z: 0, w: 2, d: 2, yawRad: 0 }] };
    expect(pickEntity3D([plaza, crate], ray, scale)).toBe(1);
    expect(pickEntity3D([plaza], { ...ray, origin: { x: 500, y: 50, z: 0 } }, scale)).toBeNull();
  });

  test('a turned building is picked by its turned box', () => {
    const turned: EntityOutline = { index: 0, kind: 'building', layer: 5, height: 20, shapes: [{ type: 'box', x: 0, z: 0, w: 40, d: 4, yawRad: Math.PI / 2 }] };
    const down = (x: number, z: number) => ({ origin: { x, y: 50, z }, dir: { x: 0, y: -1, z: 0 } });
    expect(pickEntity3D([turned], down(0, 15), scale)).toBe(0);
    expect(pickEntity3D([turned], down(15, 0), scale)).toBeNull();
  });
});

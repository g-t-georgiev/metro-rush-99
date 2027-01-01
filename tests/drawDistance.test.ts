import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { mat4, quat } from '@metro/sim/engine/math';
import { Camera } from '@metro/sim/engine/scene';
import { type InstanceCell, INSTANCE_FLOATS, sortIntoCells, visibleRuns } from '../src/engine/instanceCells';
import { FRAME_COST_EVERY_MS, FrameMeter } from '../src/game/frameMeter';
import { DRAW_DISTANCE } from '../src/game/content/drawDistance';
import { FrameReadoutPreference } from '../src/game/services/FrameReadoutPreference';
import { frameLines } from '../src/ui/hud/FrameReadout';

const RADIUS = 1.2;

/** Things all over a city, some of them stretched; the tint's first number says which is which. */
function city(count: number): { data: Float32Array; at: Array<{ x: number; y: number; z: number; r: number }> } {
  const rng = createRng(7);
  const data = new Float32Array(count * INSTANCE_FLOATS);
  const at = Array.from({ length: count }, (_, i) => {
    const p = { x: rng() * 3000 - 1500, y: rng() * 8, z: rng() * 3000 - 1500 };
    const size = 1 + rng() * 9;
    const m = mat4.create();
    mat4.fromPositionQuatScale(m, p, quat.identity(), { x: size, y: 1, z: 1 });
    data.set(m, i * INSTANCE_FLOATS);
    data[i * INSTANCE_FLOATS + 16] = i;
    return { ...p, r: RADIUS * size };
  });
  return { data, at };
}

const idsIn = (data: Float32Array, runs: number[], n: number): Set<number> => {
  const ids = new Set<number>();
  for (let i = 0; i < n; i++) for (let k = runs[i * 2]; k < runs[i * 2] + runs[i * 2 + 1]; k++) ids.add(data[k * INSTANCE_FLOATS + 16]);
  return ids;
};

function look(x: number, z: number, yaw: number): Camera {
  const cam = new Camera();
  Object.assign(cam.position, { x, y: 4, z });
  Object.assign(cam.target, { x: x - Math.sin(yaw) * 10, y: 3, z: z - Math.cos(yaw) * 10 });
  cam.far = 1800;
  cam.updateMatrices();
  return cam;
}

describe('street objects by map square', () => {
  const COUNT = 4000;
  const { data, at } = city(COUNT);
  const cells = sortIntoCells(data, COUNT, RADIUS, 160);

  test('every one is kept, each in one square', () => {
    expect(cells.reduce((sum, c) => sum + c.count, 0)).toBe(COUNT);
    expect(idsIn(data, cells.flatMap((c) => [c.from, c.count]), cells.length).size).toBe(COUNT);
    let next = 0;
    for (const c of cells) {
      expect(c.from).toBe(next);
      next += c.count;
    }
  });

  test('a square\'s box holds all that reaches out of it', () => {
    for (const c of cells) {
      for (let k = c.from; k < c.from + c.count; k++) {
        const o = at[data[k * INSTANCE_FLOATS + 16]];
        expect([o.x - o.r >= c.minX - 0.01, o.x + o.r <= c.maxX + 0.01, o.y + o.r <= c.maxY + 0.01, o.z - o.r >= c.minZ - 0.01, o.z + o.r <= c.maxZ + 0.01]).toEqual([true, true, true, true, true]);
      }
    }
  });

  test('nothing in view and in reach is left out, and most of the city is', () => {
    const runs: number[] = [];
    const farM = 395;
    let drawn = 0;
    for (let i = 0; i < 60; i++) {
      const cam = look((i * 397) % 2400 - 1200, (i * 811) % 2400 - 1200, i);
      const ids = idsIn(data, runs, visibleRuns(cells, cam.frustum, cam.position, farM, 0, runs));
      drawn += ids.size;
      at.forEach((o, id) => {
        const inside = cam.frustum.every((p) => p.nx * o.x + p.ny * o.y + p.nz * o.z + p.d >= 0);
        if (inside && Math.hypot(o.x - cam.position.x, o.y - cam.position.y, o.z - cam.position.z) <= farM) expect([i, id, ids.has(id)]).toEqual([i, id, true]);
      });
    }
    expect(drawn / 60).toBeLessThan(COUNT * 0.06);
  });

  test('without an eye only the box counts, as for shadows', () => {
    const cam = look(0, 0, 0.4);
    const runs: number[] = [];
    const near = idsIn(data, runs, visibleRuns(cells, cam.frustum, cam.position, 300, 0, runs)).size;
    expect(idsIn(data, runs, visibleRuns(cells, cam.frustum, null, 300, 0, runs)).size).toBeGreaterThan(near);
  });

  test('a small gap is drawn too rather than costing one more call', () => {
    const box = (from: number, count: number, x: number): InstanceCell => ({ from, count, minX: x, maxX: x + 1, minY: 0, maxY: 1, minZ: 0, maxZ: 1 });
    const row = [box(0, 5, 0), box(5, 3, 500), box(8, 4, 10), box(12, 9, 500), box(21, 2, 20)];
    const eye = { x: 0, y: 0, z: 0 };
    const runs: number[] = [];
    expect(visibleRuns(row, [], eye, 100, 0, runs)).toBe(3);
    expect(runs.slice(0, 6)).toEqual([0, 5, 8, 4, 21, 2]);
    expect(visibleRuns(row, [], eye, 100, 3, runs)).toBe(2);
    expect(runs.slice(0, 4)).toEqual([0, 12, 21, 2]);
  });

  test('high quality draws to the end of the haze', () => {
    expect(DRAW_DISTANCE.farM.high).toBeUndefined();
  });
});

describe('the frame read-out', () => {
  const drawn = { triangles: 496_400, drawCalls: 438, width: 1830, height: 824, quality: 'medium', gpuExact: false };

  test('adds up half a second at a time', () => {
    let clock = 0;
    const meter = new FrameMeter(() => clock);
    /** A step whose systems take these, and 1 ms after them. */
    const step = (...took: number[]) => {
      meter.beginStep();
      took.forEach((ms, i) => ((clock += ms), meter.ran(`Part${i}System`)));
      clock += 1;
      meter.endStep();
    };
    expect(meter.drew(1000, 5, drawn)).toBeNull();
    let cost = null;
    let now = 1000;
    for (let i = 1; !cost; i++) {
      step(0.5, 0.5);
      step(...(i === 3 ? [2, 30, 4] : []));
      now += i === 4 ? 60 : 20;
      cost = meter.drew(now, 6, drawn);
    }
    expect(now - 1000).toBeGreaterThanOrEqual(FRAME_COST_EVERY_MS);
    expect(cost).toMatchObject({ worstMs: 60, drawMs: 6, gpuMs: null, triangles: 496_400, slowest: { ms: 37, part: 'Part1System', partMs: 30 } });
    expect(cost.simMs).toBeGreaterThan(3);
    expect(cost.fps * cost.frameMs).toBeCloseTo(1000, 6);
    meter.onGpu([{ least: 4, most: 8 }, { least: 6, most: 10 }]);
    expect(meter.drew(now + 500, 6, drawn)).toMatchObject({ worstMs: 500, simMs: 0, gpuMs: { least: 5, most: 9 }, slowest: null });
  });

  test('has short lines', () => {
    const lines = frameLines({ ...drawn, fps: 24.4, frameMs: 41, worstMs: 133.3, simMs: 9.4, drawMs: 21.2, gpuMs: { least: 9.8, most: 14.2 }, slowest: { ms: 43, part: 'PoliceHuntSystem', partMs: 31.4 } });
    expect(lines).toEqual(['24 fps, 41 ms, worst 133', 'Sim 9.4, draw 21, other 10', 'GPU done after 9.8 to 14, medium', '496k triangles, 438 calls, 1830x824', 'Longest step 43, PoliceHunt 31']);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(41);
  });

  test('is off until the player or the address asks for it', () => {
    const kept = new Map<string, string>();
    const pref = new FrameReadoutPreference({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    expect([pref.load(), pref.load('?perf=1'), pref.load()]).toEqual([false, true, false]);
    pref.save(true);
    expect(pref.load()).toBe(true);
  });
});

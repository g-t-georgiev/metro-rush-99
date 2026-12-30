import { describe, expect, test } from 'bun:test';
import type { WebGL2Renderer } from '../src/engine/renderer';
import { SmokePuffs } from '../src/engine/smoke';
import { SMOKE_LOOK } from '../src/game/content/smokeLook';

const DT = 1 / 60;
const FAR = { x: 30, y: 2, z: 0 };

function setUp(random: () => number = () => 0.5) {
  let seen: { x: number; y: number; z: number; size: number; alpha: number; shade: number }[] = [];
  let shown: typeof seen = [];
  const renderer = {
    uploadMesh: () => ({}),
    createInstancedBatch: () => ({}),
    setInstanceTransform: (_batch: unknown, _i: number, m: Float32Array, tint: number[]) => seen.push({ x: m[12], y: m[13], z: m[14], size: m[0], alpha: tint[3], shade: tint[0] }),
    uploadInstancedBatch: (_batch: unknown, count: number) => {
      expect(count).toBe(seen.length);
      shown = seen;
      seen = [];
    },
  } as unknown as WebGL2Renderer;
  const smoke = new SmokePuffs(renderer, {} as WebGLTexture, SMOKE_LOOK, random);
  return {
    smoke,
    step: (dt = DT, eye = FAR) => {
      smoke.step(dt, eye);
      return shown;
    },
  };
}

describe('smoke', () => {
  test('is drawn see-through, opens up and thins out to nothing', () => {
    const { smoke, step } = setUp();
    expect([smoke.batch.seeThrough, smoke.batch.castShadow]).toEqual([true, false]);
    smoke.damage(0, 0, 0, 0);
    const life = [];
    for (let [puff] = step(); puff; [puff] = step()) life.push(puff);
    expect(Math.abs(life.length - SMOKE_LOOK.damage.lifeSec * 60)).toBeLessThanOrEqual(1);
    expect(life[0].alpha).toBeLessThanOrEqual(SMOKE_LOOK.damage.opacity);
    expect(life.at(-1)!.alpha).toBeLessThan(0.05);
    for (let i = 1; i < life.length; i++) {
      expect(life[i].alpha).toBeLessThan(life[i - 1].alpha);
      expect(life[i].size).toBeGreaterThan(life[i - 1].size);
      expect(life[i].y).toBeGreaterThan(life[i - 1].y);
    }
  });

  test('never stands before the camera, and comes in without a jump', () => {
    const alphaAt = (m: number) => {
      const { smoke, step } = setUp();
      smoke.tire(0, 0, 0);
      const [puff] = step(DT, { x: m, y: 0.15, z: 0 });
      return puff?.alpha ?? 0;
    };
    expect(alphaAt(SMOKE_LOOK.goneAtM * 0.9)).toBe(0);
    const full = alphaAt(SMOKE_LOOK.fullAtM + 1);
    expect(full).toBeCloseTo(alphaAt(60), 5);
    for (let m = 0; m < SMOKE_LOOK.fullAtM + 1; m += 0.1) {
      const step = alphaAt(m + 0.1) - alphaAt(m);
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThan(full * 0.05);
    }
  });

  test('keeps its colors: darker the worse the car is', () => {
    const { smoke, step } = setUp();
    for (const health of [0.1, 0.4, 0.7]) smoke.damage(0, 0, 0, health);
    smoke.tire(0, 0, 0);
    expect(step().map((p) => p.shade)).toEqual([0.16, 0.35, 0.68, 0.85]);
  });

  test('time that runs back leads each puff the way it came', () => {
    let n = 0;
    const { smoke, step } = setUp(() => (n = (n * 7 + 3) % 11) / 11);
    smoke.damage(1, 2, 3, 0.1);
    smoke.tire(1, 0, 3);
    const there = Array.from({ length: 20 }, () => step());
    for (let i = 18; i >= 0; i--) {
      const back = step(-DT);
      for (const [j, p] of back.entries()) for (const key of ['x', 'y', 'z', 'size', 'alpha'] as const) expect(p[key]).toBeCloseTo(there[i][j][key], 5);
    }
    expect(step(-DT)).toEqual([]);
  });

  test('has no more puffs than its share, the oldest go first', () => {
    const { smoke, step } = setUp();
    for (let i = 0; i < SMOKE_LOOK.most + 10; i++) smoke.tire(i, 0, 0);
    const xs = step(DT, { x: 0, y: 500, z: 0 }).map((p) => Math.round(p.x));
    expect([xs.length, Math.min(...xs)]).toEqual([SMOKE_LOOK.most, 10]);
  });
});

import { describe, expect, test } from 'bun:test';
import { Haptics } from '../src/engine/haptics';
import { VIBRATION } from '../src/game/content/vibration';

const DT = 1 / 60;
const { crash, nitroMs, pauseSec } = VIBRATION;
const calm = { crashMs: 0, nitroLit: false };

function phone() {
  const felt: number[] = [];
  const haptics = new Haptics(VIBRATION, (ms) => void felt.push(ms));
  const step = (what: Partial<typeof calm> = {}, on = true) => haptics.step(DT, on, { ...calm, ...what });
  const wait = (sec: number, what = {}) => { for (let t = 0; t < sec; t += DT) step(what); };
  return { felt, step, wait };
}

describe('vibration', () => {
  test('a crash is felt by how hard it was, a touch is not', () => {
    const { felt, step, wait } = phone();
    for (const crashMs of [crash.fromMs - 0.1, crash.fromMs, (crash.fromMs + crash.fullMs) / 2, crash.fullMs, 90]) {
      step({ crashMs });
      wait(pauseSec + 0.1);
    }
    expect(felt).toEqual([crash.shortestMs, Math.round((crash.shortestMs + crash.longestMs) / 2), crash.longestMs, crash.longestMs]);
  });

  test('scraping along a wall does not buzz, and a much harder crash still comes through', () => {
    const { felt, step, wait } = phone();
    wait(2, { crashMs: 5 });
    expect(felt.length).toBeLessThanOrEqual(Math.ceil(2 / pauseSec));
    const before = felt.length;
    step({ crashMs: 16 });
    expect(felt.length).toBe(before + 1);
    expect(felt.at(-1)).toBeGreaterThan(crash.shortestMs);
  });

  test('nitro ticks once as it lights', () => {
    const { felt, wait } = phone();
    wait(3, { nitroLit: true });
    expect(felt).toEqual([nitroMs]);
    wait(1);
    wait(1, { nitroLit: true });
    expect(felt).toEqual([nitroMs, nitroMs]);
  });

  test('nothing while it is off, nor afterwards for what began meanwhile', () => {
    const { felt, step } = phone();
    step({ crashMs: 20, nitroLit: true }, false);
    step({ nitroLit: true });
    expect(felt).toEqual([]);
  });

  test('a device without a motor plays on', () => {
    const none = new Haptics(VIBRATION, null);
    expect(none.available).toBe(false);
    expect(() => none.step(DT, true, { crashMs: 20, nitroLit: true })).not.toThrow();
  });
});

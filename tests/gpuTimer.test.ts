import { describe, expect, test } from 'bun:test';
import { GpuTimer } from '../src/engine/gpuTimer';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A browser that has no timer: its fences are done once `card.done` says so. */
function fakeGl() {
  const card = { done: false, fences: 0, live: 0 };
  const gl = {
    TIMEOUT_EXPIRED: 1,
    WAIT_FAILED: 2,
    CONDITION_SATISFIED: 3,
    SYNC_FLUSH_COMMANDS_BIT: 1,
    SYNC_GPU_COMMANDS_COMPLETE: 9,
    getExtension: () => null,
    fenceSync: () => (card.fences++, card.live++, {}),
    clientWaitSync: (_: object, __: number, timeout: number) => (expect(timeout).toBe(0), card.done ? 3 : 1),
    deleteSync: () => void card.live--,
  };
  return { card, timer: new GpuTimer(gl as unknown as WebGL2RenderingContext) };
}

describe('GpuTimer without the browser telling', () => {
  test('gives the time until the card was done, one frame at a time', async () => {
    const { card, timer } = fakeGl();
    expect(timer.exact).toBe(false);
    for (let i = 0; i < 2; i++) {
      timer.begin();
      timer.end();
    }
    expect(card.fences).toBe(1);
    await wait(20);
    expect(timer.take()).toEqual([]);
    card.done = true;
    await wait(40);
    const [time, ...more] = timer.take();
    expect(more).toEqual([]);
    // Last seen busy, then first seen done.
    expect(time.least).toBeGreaterThan(8);
    expect(time.most).toBeGreaterThan(time.least);
    expect(card.live).toBe(0);
    timer.end();
    expect(card.fences).toBe(2);
    timer.dispose();
  });

  test('leaves nothing behind when switched off', async () => {
    const { card, timer } = fakeGl();
    timer.end();
    timer.dispose();
    card.done = true;
    await wait(20);
    expect([timer.take(), card.live]).toEqual([[], 0]);
  });
});

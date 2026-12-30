import { afterEach, describe, expect, test } from 'bun:test';
import { CATCH_UP_MS, FixedTimestepLoop } from '../src/engine/time';

const real = { now: performance.now, raf: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };

/** The loop on a clock of our own: a step takes `stepMs(n)`, drawing `drawMs`, and a frame begins every 1/60 s at the soonest. */
function play(frames: number, stepMs: (n: number) => number, drawMs: number) {
  let clock = 0;
  let steps = 0;
  let next: FrameRequestCallback | null = null;
  performance.now = () => clock;
  globalThis.requestAnimationFrame = (f) => {
    next = f;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {};
  const alphas: number[] = [];
  const perFrame: number[] = [];
  const lengths: number[] = [];
  const loop = new FixedTimestepLoop(
    () => {
      clock += stepMs(steps++);
    },
    (alpha) => {
      alphas.push(alpha);
      clock += drawMs;
    },
  );
  loop.start();
  let at = 0;
  for (let i = 0; i < frames; i++) {
    at = Math.max(at + 1000 / 60, clock);
    clock = at;
    const before = steps;
    next!(clock);
    perFrame.push(steps - before);
    lengths.push(clock - at);
  }
  loop.stop();
  return { steps, seconds: clock / 1000, perFrame, lengths, alphas };
}

describe('the frame loop', () => {
  afterEach(() => {
    performance.now = real.now;
    globalThis.requestAnimationFrame = real.raf;
    globalThis.cancelAnimationFrame = real.cancel;
  });

  test('keeps the time on a slow phone that can keep up', () => {
    // 8 ms a step and 37 ms a picture: some four steps a frame.
    const { steps, seconds } = play(200, () => 8, 37);
    expect(steps / 60 / seconds).toBeGreaterThan(0.97);
  });

  test('does not answer one slow moment with a frame of slow steps', () => {
    // Thirty steps run code that is cold and takes 30 ms a step.
    const { lengths, perFrame } = play(200, (n) => (n >= 60 && n < 90 ? 30 : 5), 30);
    expect(Math.max(...lengths)).toBeLessThan(CATCH_UP_MS + 30 + 30 + 1);
    expect(Math.min(...perFrame.slice(1))).toBeGreaterThanOrEqual(1);
  });

  test('never shows a place beyond the last step', () => {
    const { alphas } = play(200, (n) => (n % 7 === 0 ? 60 : 4), 20);
    expect(Math.max(...alphas)).toBeLessThan(1);
    expect(Math.min(...alphas)).toBeGreaterThanOrEqual(0);
  });
});

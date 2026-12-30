import { afterEach, describe, expect, test } from 'bun:test';
import { FixedTimestepLoop } from '../src/engine/time';
import { CATCH_UP } from '../src/game/content/catchUp';

const real = { now: performance.now, raf: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };

/** The loop on a clock of our own: a step takes `stepMs(n)`, drawing `drawMs`, and a frame begins every 1/60 s at the soonest. */
function play(frames: number, stepMs: (n: number) => number, drawMs: number, alone = true) {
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
    CATCH_UP,
    () => alone,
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

  test('keeps full speed on a slow phone: 90 ms frames with 10 ms steps', () => {
    // Some five and a half steps a frame, and 36 ms a picture.
    const { steps, seconds, lengths } = play(300, () => 10, 36);
    expect(lengths.reduce((a, b) => a + b) / lengths.length).toBeGreaterThan(88);
    expect(steps / 60 / seconds).toBeGreaterThan(0.98);
  });

  test('keeps full speed on a phone whose steps vary from 5 to 15 ms', () => {
    const { steps, seconds } = play(300, (n) => 5 + ((n * 7) % 11), 36);
    expect(steps / 60 / seconds).toBeGreaterThan(0.98);
  });

  test('cuts one 180 ms spike short, and the frame after it is an ordinary one', () => {
    // The first step of a frame well under way takes 180 ms.
    const spike = (ms: number) => (n: number) => (n === 300 ? ms : 10);
    const { lengths, perFrame } = play(120, spike(180), 36);
    const at = lengths.findIndex((ms) => ms > 180);
    expect(perFrame[at]).toBeLessThan(6);
    expect(lengths[at + 1]).toBeLessThan(100);
    const shared = play(120, spike(180), 36, false);
    expect(lengths[at]).toBeLessThanOrEqual(shared.lengths[at]);
  });

  test('does not answer a slow moment with frames full of slow steps', () => {
    // Thirty steps run code that is cold and takes four times as long.
    const slow = (n: number) => (n >= 300 && n < 330 ? 40 : 10);
    const longest = (alone: boolean) => Math.max(...play(120, slow, 36, alone).lengths);
    expect(longest(false)).toBeGreaterThan(270);
    expect(longest(true)).toBeLessThan(180);
  });

  test('never runs slower than the others in the room', () => {
    // 45 ms a step cannot be kept up with, but all six steps are done.
    const { perFrame } = play(60, (n) => (n >= 100 ? 45 : 10), 20, false);
    expect(perFrame[40]).toBe(6);
  });

  test('never shows a place beyond the last step', () => {
    const { alphas } = play(200, (n) => (n % 7 === 0 ? 60 : 4), 20);
    expect(Math.max(...alphas)).toBeLessThan(1);
    expect(Math.min(...alphas)).toBeGreaterThanOrEqual(0);
  });
});

import { describe, expect, test } from 'bun:test';
import { AutoSharpness } from '../src/engine/autoSharpness';
import { SHARPNESS } from '../src/game/content/sharpness';
import { DrawnSizePreference } from '../src/game/services/DrawnSizePreference';

/** A device: its own calculations, the chip's work at full size (it grows with the area) and waiting that no size changes, ms. */
interface Device {
  work: number;
  chip: number;
  other?: number;
}

/** Plays for so long and gives every change as [second, share]. */
function play(auto: AutoSharpness, sec: number, device: (t: number) => Device, noise = 0): Array<[number, number]> {
  const changes: Array<[number, number]> = [];
  for (let t = 0, n = 0; t < sec; n++) {
    const { work, chip, other = 0 } = device(t);
    const took = Math.max(1000 / 60, work + chip * auto.share ** 2 + other) + Math.sin(n * 1.7) * noise;
    t += took / 1000;
    if (auto.frame(took, work)) changes.push([t, auto.share]);
  }
  return changes;
}
const least = SHARPNESS.shares[SHARPNESS.shares.length - 1];

describe('automatic sharpness', () => {
  test('a fast device keeps the full picture', () => {
    expect(play(new AutoSharpness(SHARPNESS), 300, () => ({ work: 5, chip: 6 }), 2)).toEqual([]);
  });

  test('never reacts when the calculations are what takes long', () => {
    expect(play(new AutoSharpness(SHARPNESS), 300, () => ({ work: 60, chip: 10 }), 8)).toEqual([]);
  });

  test('a slow chip gets a smaller picture, step by step and never under the least', () => {
    const auto = new AutoSharpness(SHARPNESS);
    const changes = play(auto, 120, () => ({ work: 15, chip: 60 }), 4);
    expect(changes.map(([, share]) => share)).toEqual(SHARPNESS.shares.slice(1));
    changes.forEach(([t], i) => i > 0 && expect(t - changes[i - 1][0]).toBeGreaterThanOrEqual(SHARPNESS.lookSec));
    expect(auto.share).toBe(least);
  });

  test('stops where the picture is quick enough', () => {
    const auto = new AutoSharpness(SHARPNESS);
    play(auto, 300, () => ({ work: 5, chip: 20 }));
    expect(auto.share).toBeLessThan(1);
    expect(auto.share).toBeGreaterThan(least);
  });

  test('waiting that a smaller picture does not cut gives the full one back, and is tried ever less often', () => {
    const auto = new AutoSharpness(SHARPNESS);
    const changes = play(auto, 1800, () => ({ work: 20, chip: 1, other: 30 }), 4);
    const tries = changes.filter(([, share]) => share < 1).map(([t]) => t);
    expect(auto.share).toBe(1);
    expect(tries.length).toBeGreaterThan(1);
    expect(tries.length).toBeLessThan(8);
    tries.slice(1).forEach((t, i) => expect(t - tries[i]).toBeGreaterThan(SHARPNESS.againSec * 0.9));
  });

  test('gets sharp again once there is room, and also when the calculations hold it up instead', () => {
    for (const later of [{ work: 5, chip: 5 }, { work: 60, chip: 6 }]) {
      const auto = new AutoSharpness(SHARPNESS);
      play(auto, 60, () => ({ work: 15, chip: 60 }));
      expect(auto.share).toBe(least);
      const changes = play(auto, 100, () => later);
      expect(auto.share).toBe(1);
      expect(changes[0][0]).toBeGreaterThanOrEqual(SHARPNESS.calmSec - SHARPNESS.lookSec);
    }
  });

  test('is not put off for long when the picture gets heavier right after the start', () => {
    // As on a phone in Dec 2026: the first trial seemed to fail, and the next one came a minute later.
    for (let calm = 0; calm <= 20; calm++) {
      const auto = new AutoSharpness(SHARPNESS);
      play(auto, calm + 25, (t) => ({ work: 33, chip: t < calm ? 30 : 50 }), 4);
      expect([calm, auto.share]).toEqual([calm, least]);
    }
  });

  test('begins with the size that held up the last time, each quality with its own', () => {
    const kept = new Map<string, string>();
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const first = new AutoSharpness(SHARPNESS);
    play(first, 60, () => ({ work: 15, chip: 60 }));
    new DrawnSizePreference(store).save('medium', first.provenShare);
    const again = new DrawnSizePreference(store);
    expect([again.load('low'), again.load('medium')]).toEqual([null, least]);
    const next = new AutoSharpness(SHARPNESS);
    next.startAt(again.load('medium')!);
    expect(next.share).toBe(least);
    expect(play(next, 60, () => ({ work: 15, chip: 60 }))).toEqual([]);
    // A share that is no step any more, or no number, changes nothing.
    next.startAt(0.5);
    expect(next.share).toBe(least);
    kept.set('metro_rush_99_drawn_size_v1', '{"medium":"x"}');
    expect(again.load('medium')).toBeNull();
  });

  test('a size on trial is not the one to keep', () => {
    const auto = new AutoSharpness(SHARPNESS);
    const seen = new Set<number>();
    for (let t = 0; t < 60; t += 0.05) {
      auto.frame(50, 20);
      seen.add(auto.provenShare);
    }
    expect([...seen]).toEqual([1]);
  });

  test('does not go up and down on a device between two steps', () => {
    for (let chip = 14; chip <= 40; chip += 2) {
      const changes = play(new AutoSharpness(SHARPNESS), 1800, () => ({ work: 6, chip }), 3);
      expect([chip, changes.length < 20]).toEqual([chip, true]);
    }
  });
});

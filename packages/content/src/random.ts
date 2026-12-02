/** Small, fast seeded PRNG (mulberry32): the same seed gives the same sequence everywhere. */
export type Rng = () => number;

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fixed number, or a uniform sample from `[min, max]`. */
export function sampleRange(rng: Rng, range: number | readonly [number, number]): number {
  return typeof range === 'number' ? range : range[0] + (range[1] - range[0]) * rng();
}

/** One entry, chosen with probability proportional to its weight. */
export function pickWeighted<T extends { weight: number }>(rng: Rng, entries: readonly T[]): T {
  let total = 0;
  for (const e of entries) total += e.weight;
  let r = rng() * total;
  for (const e of entries) {
    r -= e.weight;
    if (r < 0) return e;
  }
  return entries[entries.length - 1];
}

/** One element of a list, or the value itself when it isn't a list. */
export function pickOne<T>(rng: Rng, value: T | readonly T[]): T {
  if (!Array.isArray(value)) return value as T;
  return value[Math.floor(rng() * value.length)];
}

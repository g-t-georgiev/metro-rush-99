import type { SmokeKind, SmokeLook } from '@metro/content';
import { clamp, type Vec3 } from '@metro/sim/engine/math';

/** Per puff: middle (x, y, z), width; opacity, seed, share of its life gone, height of the road; color. */
export const SMOKE_FLOATS = 11;
/** How fast warm air gathers speed upward, m/s². */
const LIFT = 0.5;
/** A puff starts within half of this to either side of where it came from, m. */
const SCATTER_M = 0.4;
/** What rounding leaves of a puff that is back where it began, s. */
const NO_TIME_SEC = 1e-6;
const TIRE_SHADE: Shade = [0.85, 0.87, 0.9];
/** Over a bonnet there is no road for a puff to touch. */
const NO_ROAD = -1e4;
const STILL = { x: 0, z: 0 };

type Shade = readonly [number, number, number];
/** How fast what it came from was going, m/s. */
export type SmokeWake = Readonly<{ x: number; z: number }>;

interface Puff {
  kind: SmokeKind | null;
  /** Where it came from, and how fast it left. */
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  seed: number;
  road: number;
  shade: Shade;
}

/** The color of smoke from a car this whole, 0..1. */
function damageShade(health: number): Shade {
  const shade = health < 0.25 ? 0.16 : health < 0.5 ? 0.35 : 0.68;
  return [shade, shade, shade];
}

/**
 * Puffs of smoke that open up and thin out (drawn by `SmokePass`). Where one
 * is follows from its age alone, so time can run either way.
 */
export class SmokePuffs {
  public readonly data: Float32Array;
  public count = 0;
  private readonly puffs: Puff[];
  private next = 0;

  constructor(
    private readonly look: SmokeLook,
    private readonly random: () => number = Math.random,
  ) {
    this.data = new Float32Array(look.most * SMOKE_FLOATS);
    this.puffs = Array.from({ length: look.most }, () => ({ kind: null, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, seed: 0, road: 0, shade: TIRE_SHADE }));
  }

  /** From a tire that slides, at the road. */
  public tire(x: number, y: number, z: number, wake: SmokeWake = STILL): void {
    this.add(this.look.tires, x, y + 0.15, z, wake, TIRE_SHADE, 0, y);
  }

  /** From a bonnet: darker the worse the car is. `ending`: at the end of its life, for time that runs back. */
  public damage(x: number, y: number, z: number, health: number, wake: SmokeWake = STILL, ending = false): void {
    this.add(this.look.damage, x, y + 0.45, z, wake, damageShade(health), ending ? this.look.damage.lifeSec : 0, NO_ROAD);
  }

  /** Moves all of them on by `dt` (back if below 0) and writes what `eye` sees of them. */
  public step(dt: number, eye: Readonly<Vec3>): void {
    const { data } = this;
    const { goneAtM, fullAtM } = this.look;
    this.count = 0;
    for (const p of this.puffs) {
      if (!p.kind) continue;
      const { lifeSec, sizeM, opacity } = p.kind;
      p.age += dt;
      if (p.age <= NO_TIME_SEC || p.age >= lifeSec) {
        p.kind = null;
        continue;
      }
      const k = p.age / lifeSec;
      const x = p.x + p.vx * p.age;
      const y = p.y + (p.vy + (LIFT * p.age) / 2) * p.age;
      const z = p.z + p.vz * p.age;
      const seen = clamp((Math.hypot(x - eye.x, y - eye.y, z - eye.z) - goneAtM) / (fullAtM - goneAtM), 0, 1);
      if (seen === 0) continue;
      const o = this.count++ * SMOKE_FLOATS;
      data[o] = x;
      data[o + 1] = y;
      data[o + 2] = z;
      data[o + 3] = sizeM[0] + (sizeM[1] - sizeM[0]) * k;
      data[o + 4] = opacity * (1 - k) * seen;
      data[o + 5] = p.seed;
      data[o + 6] = k;
      data[o + 7] = p.road;
      data[o + 8] = p.shade[0];
      data[o + 9] = p.shade[1];
      data[o + 10] = p.shade[2];
    }
  }

  private add(kind: SmokeKind, x: number, y: number, z: number, wake: SmokeWake, shade: Shade, age: number, road: number): void {
    const { random } = this;
    const [slow, fast] = kind.riseMs;
    const p = this.puffs[this.next];
    this.next = (this.next + 1) % this.puffs.length;
    p.kind = kind;
    p.x = x + (random() - 0.5) * SCATTER_M;
    p.y = y;
    p.z = z + (random() - 0.5) * SCATTER_M;
    p.vx = wake.x * kind.drawnAlong + (random() * 2 - 1) * kind.spreadMs;
    p.vy = slow + (fast - slow) * random();
    p.vz = wake.z * kind.drawnAlong + (random() * 2 - 1) * kind.spreadMs;
    p.age = age;
    p.seed = random();
    p.road = road;
    p.shade = shade;
  }
}

import type { SmokeKind, SmokeLook } from '@metro/content';
import { clamp, mat4, quat, type Vec3 } from '@metro/sim/engine/math';
import { createBoxMesh } from './mesh';
import type { InstancedMeshBatch, WebGL2Renderer } from './renderer';

/** How fast warm air gathers speed upward, m/s². */
const LIFT = 0.5;
/** A puff starts within half of this to either side of where it came from, m. */
const SCATTER_M = 0.4;
/** What rounding leaves of a puff that is back where it began, s. */
const NO_TIME_SEC = 1e-6;
const TIRE_SHADE: Shade = [0.85, 0.87, 0.9];

type Shade = readonly [number, number, number];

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
  shade: Shade;
}

/** The color of smoke from a car this whole, 0..1. */
function damageShade(health: number): Shade {
  const shade = health < 0.25 ? 0.16 : health < 0.5 ? 0.35 : 0.68;
  return [shade, shade, shade];
}

/**
 * Puffs of smoke that open up and thin out, seen through and drawn after
 * everything solid. Where one is follows from its age alone, so time can run
 * either way.
 */
export class SmokePuffs {
  public readonly batch: InstancedMeshBatch;
  private readonly puffs: Puff[];
  private readonly matrix = mat4.create();
  private readonly upright = quat.identity();
  private next = 0;

  constructor(
    private readonly renderer: WebGL2Renderer,
    white: WebGLTexture,
    private readonly look: SmokeLook,
    private readonly random: () => number = Math.random,
  ) {
    this.batch = renderer.createInstancedBatch(renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1], 1)), white, look.most);
    this.batch.castShadow = false;
    this.batch.seeThrough = true;
    this.puffs = Array.from({ length: look.most }, () => ({ kind: null, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, shade: TIRE_SHADE }));
  }

  /** From a tire that slides, at the road. */
  public tire(x: number, y: number, z: number): void {
    this.add(this.look.tires, x, y + 0.15, z, TIRE_SHADE, 0);
  }

  /** From a bonnet: darker the worse the car is. `ending`: at the end of its life, for time that runs back. */
  public damage(x: number, y: number, z: number, health: number, ending = false): void {
    this.add(this.look.damage, x, y + 0.45, z, damageShade(health), ending ? this.look.damage.lifeSec : 0);
  }

  /** Moves all of them on by `dt` (back if below 0) and hands over what `eye` sees of them. */
  public step(dt: number, eye: Readonly<Vec3>): void {
    const { goneAtM, fullAtM } = this.look;
    let count = 0;
    for (const p of this.puffs) {
      if (!p.kind) continue;
      const { lifeSec, sizeM, opacity } = p.kind;
      p.age += dt;
      if (p.age <= NO_TIME_SEC || p.age >= lifeSec) {
        p.kind = null;
        continue;
      }
      const k = p.age / lifeSec;
      const at = { x: p.x + p.vx * p.age, y: p.y + (p.vy + (LIFT * p.age) / 2) * p.age, z: p.z + p.vz * p.age };
      const seen = clamp((Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z) - goneAtM) / (fullAtM - goneAtM), 0, 1);
      if (seen === 0) continue;
      const size = sizeM[0] + (sizeM[1] - sizeM[0]) * k;
      mat4.fromPositionQuatScale(this.matrix, at, this.upright, { x: size, y: size, z: size });
      this.renderer.setInstanceTransform(this.batch, count++, this.matrix, [p.shade[0], p.shade[1], p.shade[2], opacity * (1 - k) * seen]);
    }
    this.renderer.uploadInstancedBatch(this.batch, count);
  }

  private add(kind: SmokeKind, x: number, y: number, z: number, shade: Shade, age: number): void {
    const { random } = this;
    const [slow, fast] = kind.riseMs;
    const p = this.puffs[this.next];
    this.next = (this.next + 1) % this.puffs.length;
    p.kind = kind;
    p.x = x + (random() - 0.5) * SCATTER_M;
    p.y = y;
    p.z = z + (random() - 0.5) * SCATTER_M;
    p.vx = (random() * 2 - 1) * kind.spreadMs;
    p.vy = slow + (fast - slow) * random();
    p.vz = (random() * 2 - 1) * kind.spreadMs;
    p.age = age;
    p.shade = shade;
  }
}

import type { BoostLook } from '@metro/content';
import type { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, SlipstreamComponent } from '@metro/sim/ecs/components';
import { type Quat, quat, type Vec3, vec3 } from '@metro/sim/engine/math';
import { restRideHeight, type VehicleConfig } from '@metro/sim/engine/physics';
import { STREAK_FLOATS } from '../engine/streaks';

type Tuning = BoostLook['slipstream']['streaks'];

/** From here down a car's pull is too weak to show. */
const FAINT = 0.05;

interface Streak {
  car: number;
  age: number;
  /** Where it passes the car: to its right and up from the road, m. */
  right: number;
  up: number;
  strength: number;
}

/** The air that streams past every car in a slipstream near the camera: thin lines from ahead of its nose to behind its tail. */
export class SlipstreamWind {
  public readonly data: Float32Array;
  public count = 0;
  private readonly streaks: Streak[] = [];
  private readonly owed = new Map<number, number>();
  private readonly fwd = vec3.create();
  private readonly side = vec3.create();

  constructor(
    private readonly tuning: Tuning,
    private readonly random: () => number = Math.random,
  ) {
    this.data = new Float32Array(tuning.most * STREAK_FLOATS);
  }

  public clear(): void {
    this.streaks.length = 0;
    this.owed.clear();
    this.count = 0;
  }

  public step(world: ECSWorld, dt: number, eye: Readonly<Vec3>): void {
    const t = this.tuning;
    this.count = 0;
    for (const s of this.streaks) s.age += dt;
    for (const id of world.query(SlipstreamComponent)) {
      const { tow } = world.requireComponent(id, SlipstreamComponent);
      const car = world.getComponent(id, PlayerVehicleComponent)?.vehicle ?? world.getComponent(id, KinematicBodyComponent)?.vehicle;
      const near = car && world.getComponent(id, ActiveComponent)?.active !== false && vec3.distance(car.position, eye) < t.rangeM;
      if (!near) {
        this.owed.delete(id);
        continue;
      }
      if (tow > FAINT) {
        let owed = (this.owed.get(id) ?? 0) + t.perSec * tow * dt;
        for (; owed >= 1; owed--) if (this.streaks.length < t.most) this.streaks.push(this.begin(id, tow, car.config));
        this.owed.set(id, owed);
      }
      this.write(id, car.position, car.rotation, car.config);
    }
    for (let i = this.streaks.length - 1; i >= 0; i--) {
      if (this.streaks[i].age < t.lifeSec && this.owed.has(this.streaks[i].car)) continue;
      this.streaks[i] = this.streaks[this.streaks.length - 1];
      this.streaks.pop();
    }
  }

  /** Over the roof or along one side, just clear of the body. */
  private begin(car: number, tow: number, { halfWidth, halfHeight }: Readonly<VehicleConfig>): Streak {
    const { clearM } = this.tuning;
    const angle = this.random() * Math.PI;
    const out = clearM * this.random();
    return {
      car,
      age: 0,
      right: Math.cos(angle) * (halfWidth + out) * 1.05,
      up: 0.35 + Math.sin(angle) * (halfHeight * 2 + 0.25 + out),
      strength: tow * (0.5 + 0.5 * this.random()),
    };
  }

  private write(id: number, at: Readonly<Vec3>, turn: Readonly<Quat>, config: Readonly<VehicleConfig>): void {
    const t = this.tuning;
    quat.getForward(this.fwd, turn);
    quat.getRight(this.side, turn);
    const { fwd, side } = this;
    const road = at.y - restRideHeight(config);
    const from = config.halfLength + t.aheadM;
    const way = from + config.halfLength + t.behindM;
    for (const s of this.streaks) {
      if (s.car !== id || s.age >= t.lifeSec) continue;
      const k = s.age / t.lifeSec;
      const head = from - way * k;
      const o = this.count++ * STREAK_FLOATS;
      for (const [i, along] of [head + t.lengthM, head].entries()) {
        this.data[o + i * 3] = at.x + fwd.x * along + side.x * s.right;
        this.data[o + i * 3 + 1] = road + fwd.y * along + s.up;
        this.data[o + i * 3 + 2] = at.z + fwd.z * along + side.z * s.right;
      }
      this.data[o + 6] = t.widthM;
      this.data[o + 7] = t.opacity * s.strength * Math.sin(Math.PI * k);
    }
  }
}

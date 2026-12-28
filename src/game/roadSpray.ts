import type { RoadSpray as SprayTuning } from '@metro/content';
import type { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, TransformComponent } from '@metro/sim/ecs/components';
import type { SurfaceType } from '@metro/sim/engine/physics';
import { restRideHeight } from '@metro/sim/engine/physics';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import { RemoteVehicleComponent } from '../ecs/presentationComponents';
import { MistPuffs } from '../engine/mist';

/** A car that got further than this in a second was put there, not driven, m/s. */
const DRIVEN_MS = 130;
/** The rear wheels, as shares of half the car's length and width. */
const AXLE = 0.62;
const WHEEL = 0.78;
/** Used for a car whose own sizes are not known, m. */
const HALF_LENGTH_M = 2.2;
const HALF_WIDTH_M = 0.95;
const RIDE_HEIGHT_M = 0.6;

interface Trail {
  x: number;
  z: number;
  /** Part of a puff still owed. */
  owed: number;
  left: boolean;
  seen: number;
}

export interface SprayPlace {
  eye: Readonly<{ x: number; z: number }>;
  raining: boolean;
  surfaceAt: (x: number, z: number, y?: number) => SurfaceType;
}

/** Mist behind every car near the camera that drives on a wet road or through water, also in a replay and while time runs back. */
export class RoadSpray {
  public readonly puffs: MistPuffs;
  private readonly trails = new Map<number, Trail>();
  private steps = 0;

  constructor(
    private readonly tuning: SprayTuning,
    private readonly random: () => number = Math.random,
  ) {
    this.puffs = new MistPuffs(tuning, tuning.most);
  }

  /** `dt` is the time played: below 0 while it runs back, 0 while it stands still. */
  public step(world: ECSWorld, dt: number, place: SprayPlace): void {
    if (dt === 0) return;
    this.steps++;
    for (const id of world.query(PlayerVehicleComponent)) {
      const { position, config, groundedCount } = world.requireComponent(id, PlayerVehicleComponent).vehicle;
      this.car(id, position.x, position.y - restRideHeight(config), position.z, config.halfLength, config.halfWidth, groundedCount > 0, dt, place);
    }
    for (const id of world.query(KinematicBodyComponent)) {
      if (world.getComponent(id, ActiveComponent)?.active === false) continue;
      const { body, vehicle } = world.requireComponent(id, KinematicBodyComponent);
      if (!vehicle && body.halfLength === undefined) continue; // on foot
      const { x, y, z } = body.position;
      this.car(id, x, y - (body.rideHeight ?? 0), z, body.halfLength ?? HALF_LENGTH_M, body.halfWidth ?? HALF_WIDTH_M, !vehicle || vehicle.groundedCount > 0, dt, place);
    }
    for (const id of world.query(RemoteVehicleComponent, TransformComponent)) {
      const { ghost, outOfBubble, vehicleId } = world.requireComponent(id, RemoteVehicleComponent);
      if (ghost || outOfBubble) continue;
      const { x, y, z } = world.requireComponent(id, TransformComponent).position;
      const spec = findVehicleSpec(vehicleId ?? '');
      this.car(id, x, y - (spec ? restRideHeight(spec) : RIDE_HEIGHT_M), z, spec?.halfLength ?? HALF_LENGTH_M, spec?.halfWidth ?? HALF_WIDTH_M, true, dt, place);
    }
    for (const [id, trail] of this.trails) if (trail.seen !== this.steps) this.trails.delete(id);
    this.puffs.step(dt);
  }

  private car(id: number, x: number, y: number, z: number, halfLength: number, halfWidth: number, onGround: boolean, dt: number, place: SprayPlace): void {
    const t = this.tuning;
    const dx = x - place.eye.x;
    const dz = z - place.eye.z;
    if (dx * dx + dz * dz > t.rangeM * t.rangeM) return;
    const trail = this.trails.get(id);
    if (!trail) {
      this.trails.set(id, { x, z, owed: 0, left: false, seen: this.steps });
      return;
    }
    // How it moved, forward in time whichever way time runs.
    const vx = (x - trail.x) / dt;
    const vz = (z - trail.z) / dt;
    trail.x = x;
    trail.z = z;
    trail.seen = this.steps;
    const speed = Math.hypot(vx, vz);
    if (!onGround || speed <= t.fromMs || speed > DRIVEN_MS) return;
    const surface = place.surfaceAt(x, z, y + RIDE_HEIGHT_M);
    if (surface !== 'water' && (!place.raining || surface === 'grass')) return;

    const strength = Math.min(1, (speed - t.fromMs) / (t.fullMs - t.fromMs));
    trail.owed += t.perSec * (0.35 + 0.65 * strength) * Math.abs(dt);
    const back = dt < 0;
    // One that comes up while time runs back was thrown up a lifetime ago, that much further back.
    const ago = back ? t.lifeSec : 0;
    const fx = vx / speed;
    const fz = vz / speed;
    for (; trail.owed >= 1; trail.owed--) {
      trail.left = !trail.left;
      const side = (trail.left ? -WHEEL : WHEEL) * halfWidth;
      // Spread over the way it came in this step, or fast cars would leave a row of dots.
      const along = -halfLength * AXLE - this.random() * speed * Math.abs(dt);
      this.puffs.add(
        x - vx * ago + fx * along - fz * side,
        y,
        z - vz * ago + fz * along + fx * side,
        vx * t.drawnAlong + (this.random() * 2 - 1) * t.spreadMs,
        t.riseMs * (0.6 + 0.8 * this.random()),
        vz * t.drawnAlong + (this.random() * 2 - 1) * t.spreadMs,
        0.3 + 0.7 * strength,
        this.random(),
        ago,
      );
    }
  }
}

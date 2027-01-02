import { clamp, flatLength } from '../../engine/math';
import type { RaycastVehicle } from '../../engine/physics';
import { angleDiff, circleYaw, fullLockYaw, turnInSpeed, vehicleHeading, yawToward } from '../../sim/aiDriver';

/**
 * How a car on the player's physics answers its driver: how quickly the wheel comes round, the car turns in and it goes
 * where it points, 1/s, and how hard it brakes and speeds up, m/s². Fitted to the three police cars, which at 8 to
 * 28 m/s then are within 0.3 m of it on average over 1.5 s (`tests/driveInHead.test.ts`).
 */
const TO_GOAL = { wheel: 4.5, turnsIn: 3.5, slidesIn: 4.4, brakesMs2: 17.4, speedsUpMs2: 11.7 };
/** The same along a racing line: fitted to rivals and street racers, mostly at 15 to 45 m/s. */
const ON_LINE = { wheel: 24, turnsIn: 15, slidesIn: 2.35, brakesMs2: 26, speedsUpMs2: 14 };

/** A car as far as its driver has to know it to drive it in the head: what `RaycastVehicle` is, and a body without a car of its own can be made to look like. */
export interface DrivenCar extends Pick<RaycastVehicle, 'position' | 'velocity' | 'rotation' | 'angularVelocity' | 'forwardSpeedMs'> {
  readonly config: Pick<RaycastVehicle['config'], 'halfWidth' | 'halfLength' | 'topSpeedMs'>;
}

/**
 * A car driven on in its driver's head, as it really answers the wheel: it
 * turns in late and slides a little. (x, z) is from where the car is now.
 */
export class DriveInHead {
  public x = 0;
  public z = 0;
  public headingRad = 0;
  public speedMs = 0;
  /** How far it came, m. */
  public drivenM = 0;
  /** The yaw rate the wheel asks for, and the one the car has, rad/s. */
  private wheel = 0;
  private yaw = 0;
  private going = 0;

  /** From where and how `v` drives now. */
  public start(v: Readonly<DrivenCar>): void {
    [this.x, this.z, this.drivenM] = [0, 0, 0];
    this.headingRad = vehicleHeading(v);
    this.speedMs = v.forwardSpeedMs;
    this.wheel = this.yaw = v.angularVelocity.y;
    this.going = Math.atan2(-v.velocity.x, -v.velocity.z);
  }

  /** `dt` seconds on toward (toX, toZ), no faster than `mostMs`; `onLine` as along a racing line, whose speed allows for its bends (see `driveToward`). */
  public step(toX: number, toZ: number, mostMs: number, cornerAccel: number, topSpeedMs: number, dt: number, onLine = false): void {
    const car = onLine ? ON_LINE : TO_GOAL;
    const [tx, tz] = [toX - this.x, toZ - this.z];
    const err = angleDiff(this.headingRad, Math.atan2(-tx, -tz));
    const lock = fullLockYaw(this.speedMs, topSpeedMs);
    this.wheel += (clamp(onLine ? clamp(circleYaw(-Math.sin(this.going) * this.speedMs, -Math.cos(this.going) * this.speedMs, tx, tz), -2.6, 2.6) : yawToward(err), -lock, lock) - this.wheel) * (1 - Math.exp(-car.wheel * dt));
    this.yaw += (this.wheel - this.yaw) * (1 - Math.exp(-car.turnsIn * dt));
    const want = onLine ? mostMs : Math.min(mostMs, turnInSpeed(err, flatLength(tx, tz), cornerAccel));
    this.speedMs = want < this.speedMs ? Math.max(want, this.speedMs - car.brakesMs2 * dt) : Math.min(want, this.speedMs + car.speedsUpMs2 * dt);
    this.headingRad += this.yaw * dt;
    this.going += angleDiff(this.going, this.headingRad) * (1 - Math.exp(-car.slidesIn * dt));
    this.x -= Math.sin(this.going) * this.speedMs * dt;
    this.z -= Math.cos(this.going) * this.speedMs * dt;
    this.drivenM += this.speedMs * dt;
  }
}

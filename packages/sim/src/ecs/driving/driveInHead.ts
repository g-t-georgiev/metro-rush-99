import { clamp, flatLength } from '../../engine/math';
import type { RaycastVehicle } from '../../engine/physics';
import { angleDiff, fullLockYaw, turnInSpeed, vehicleHeading, yawToward } from '../../sim/aiDriver';

/**
 * How a car on the player's physics answers its driver: how quickly the wheel comes round, the car turns in and it goes
 * where it points, 1/s, and how hard it brakes and speeds up, m/s². Fitted to the three police cars, which at 8 to
 * 28 m/s then are within 0.3 m of it on average over 1.5 s (`tests/driveInHead.test.ts`).
 */
const WHEEL = 4.5;
const TURNS_IN = 3.5;
const SLIDES_IN = 4.4;
const BRAKES_MS2 = 17.4;
const SPEEDS_UP_MS2 = 11.7;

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
  public start(v: Readonly<RaycastVehicle>): void {
    [this.x, this.z, this.drivenM] = [0, 0, 0];
    this.headingRad = vehicleHeading(v);
    this.speedMs = v.forwardSpeedMs;
    this.wheel = this.yaw = v.angularVelocity.y;
    this.going = Math.atan2(-v.velocity.x, -v.velocity.z);
  }

  /** `dt` seconds on toward (toX, toZ), no faster than `mostMs`. */
  public step(toX: number, toZ: number, mostMs: number, cornerAccel: number, topSpeedMs: number, dt: number): void {
    const [tx, tz] = [toX - this.x, toZ - this.z];
    const err = angleDiff(this.headingRad, Math.atan2(-tx, -tz));
    const lock = fullLockYaw(this.speedMs, topSpeedMs);
    this.wheel += (clamp(yawToward(err), -lock, lock) - this.wheel) * (1 - Math.exp(-WHEEL * dt));
    this.yaw += (this.wheel - this.yaw) * (1 - Math.exp(-TURNS_IN * dt));
    const want = Math.min(mostMs, turnInSpeed(err, flatLength(tx, tz), cornerAccel));
    this.speedMs = want < this.speedMs ? Math.max(want, this.speedMs - BRAKES_MS2 * dt) : Math.min(want, this.speedMs + SPEEDS_UP_MS2 * dt);
    this.headingRad += this.yaw * dt;
    this.going += angleDiff(this.going, this.headingRad) * (1 - Math.exp(-SLIDES_IN * dt));
    this.x -= Math.sin(this.going) * this.speedMs * dt;
    this.z -= Math.cos(this.going) * this.speedMs * dt;
    this.drivenM += this.speedMs * dt;
  }
}

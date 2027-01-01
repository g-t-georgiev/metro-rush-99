import type { PoliceTuning } from '@metro/content';
import { clamp, flatLength } from '../../engine/math';
import type { RaycastVehicle } from '../../engine/physics';
import type { Post } from '../../engine/posts';
import type { CitySim } from '../../game/citySim';
import { angleDiff, fullLockYaw, turnInSpeed, vehicleHeading, yawToward } from '../../sim/aiDriver';
import type { KinematicBodyComponent, SteeringComponent } from '../components';
import { addPostsNear } from '../driving/surroundings';

/** One step of the drive in its head, s. */
const STEP_SEC = 0.06;
/** How a chasing car answers its driver, measured on them: how quickly it takes up a turn and goes where it points, 1/s, and how hard it brakes and speeds up, m/s². */
const TURN_IN = 4;
const SLIDES_IN = 6;
const BRAKES_MS2 = 13;
const SPEEDS_UP_MS2 = 5;
/** Slower than this, m/s, a post does no harm. */
const HARMLESS_MS = 3;
/** Aiming to the side, it steers for a point at least this far off, m, or the turn would be a jerk. */
const AIM_M = 12;

/**
 * Keeps chasing cops off lamp posts and traffic lights. Passing looks along
 * the straight line to where a cop wants to go; a cop that still turns drives
 * a bend, and posts stand just where the bends lead. So it drives that bend
 * in its head, and with a post on it steers a little to the side, or brakes.
 */
export class PostWatch {
  private readonly nearby: Post[] = [];
  private readonly posts: { x: number; z: number; half: number }[] = [];

  public keepClear(city: CitySim, { vehicle: v, reverseSec, body }: Readonly<KinematicBodyComponent>, steer: SteeringComponent, rules: Readonly<PoliceTuning['posts']>): void {
    if (!v || rules.lookSec === 0 || !steer.hasTarget || reverseSec > 0 || body.stunTimer > 0) return;
    const speed = v.forwardSpeedMs;
    if (speed < HARMLESS_MS) return;
    this.findPosts(city, v, speed * rules.lookSec, rules.roomM);
    if (this.posts.length === 0) return;
    const { x, z } = v.position;
    const dx = steer.targetX - x;
    const dz = steer.targetZ - z;
    const straight = this.freeFor(v, dx, dz, steer, rules);
    steer.postsClear = straight === Infinity;
    if (steer.postsClear) return;
    const dist = Math.max(AIM_M, flatLength(dx, dz));
    const aim = Math.atan2(-dx, -dz);
    let [best, bestAt] = [straight, aim];
    for (const deg of rules.turnDeg) {
      for (const side of [1, -1]) {
        const at = aim + (side * deg * Math.PI) / 180;
        const free = this.freeFor(v, -Math.sin(at) * dist, -Math.cos(at) * dist, steer, rules);
        if (free > best) [best, bestAt] = [free, at];
        if (free === Infinity) break;
      }
      if (best === Infinity) break;
    }
    if (bestAt !== aim) {
      steer.targetX = x - Math.sin(bestAt) * dist;
      steer.targetZ = z - Math.cos(bestAt) * dist;
    }
    steer.postsClear = best === Infinity;
    // No way by: as slow as it takes to do no harm there.
    if (best !== Infinity) steer.targetSpeed = Math.min(steer.targetSpeed, Math.sqrt(HARMLESS_MS ** 2 + 2 * rules.brakeMs2 * best));
  }

  /** The posts a car could reach within `reachM`. */
  private findPosts(city: CitySim, v: RaycastVehicle, reachM: number, roomM: number): void {
    const { x, y, z } = v.position;
    const heading = vehicleHeading(v);
    this.posts.length = 0;
    const reach = reachM + v.config.halfLength + 1;
    this.nearby.length = 0;
    addPostsNear(city, x, y, z, reach, this.nearby);
    for (const { x: postX, z: postZ, halfWidth, halfLength } of this.nearby) {
      const half = Math.max(halfWidth, halfLength);
      const post = { x: postX, z: postZ, half };
      // One it is beside already is none it can still steer clear of.
      if (!nearCar(v, post.x - x, post.z - z, -Math.sin(heading), -Math.cos(heading), half + roomM)) this.posts.push(post);
    }
  }

  /** How far the car gets, m, steering for the point (dx, dz) from it, before it touches a post; Infinity when it touches none. */
  private freeFor(v: RaycastVehicle, dx: number, dz: number, steer: Readonly<SteeringComponent>, { lookSec, roomM }: Readonly<PoliceTuning['posts']>): number {
    const { topSpeedMs } = v.config;
    let [x, z, heading, speed, yaw, driven] = [0, 0, vehicleHeading(v), v.forwardSpeedMs, v.angularVelocity.y, 0];
    let going = Math.atan2(-v.velocity.x, -v.velocity.z);
    for (let t = 0; t < lookSec; t += STEP_SEC) {
      const [tx, tz] = [dx - x, dz - z];
      const err = angleDiff(heading, Math.atan2(-tx, -tz));
      const lock = fullLockYaw(speed, topSpeedMs);
      yaw += (clamp(yawToward(err), -lock, lock) - yaw) * Math.min(1, TURN_IN * STEP_SEC);
      const want = Math.min(steer.targetSpeed, turnInSpeed(err, flatLength(tx, tz), steer.cornerAccel));
      speed = want < speed ? Math.max(want, speed - BRAKES_MS2 * STEP_SEC) : Math.min(want, speed + SPEEDS_UP_MS2 * STEP_SEC);
      heading += yaw * STEP_SEC;
      going += angleDiff(going, heading) * SLIDES_IN * STEP_SEC;
      const [fx, fz] = [-Math.sin(heading), -Math.cos(heading)];
      x -= Math.sin(going) * speed * STEP_SEC;
      z -= Math.cos(going) * speed * STEP_SEC;
      driven += speed * STEP_SEC;
      for (const p of this.posts) {
        if (nearCar(v, p.x - v.position.x - x, p.z - v.position.z - z, fx, fz, p.half + roomM)) return driven;
      }
    }
    return Infinity;
  }
}

/** Whether a point (dx, dz) from the middle of a car that faces (fx, fz) is in it, or nearer to it than `roomM`. */
function nearCar({ config }: Readonly<RaycastVehicle>, dx: number, dz: number, fx: number, fz: number, roomM: number): boolean {
  return Math.abs(dx * fx + dz * fz) < config.halfLength + roomM && Math.abs(dx * fz - dz * fx) < config.halfWidth + roomM;
}

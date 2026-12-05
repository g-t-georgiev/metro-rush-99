import { clamp } from '../engine/math';
import type { RaycastVehicle } from '../engine/physics';

/*
 * The driver of an AI car. Brains say where to go and how fast (a steering
 * target, and the corner after it when they know it); this turns that into
 * the same throttle, brake and steering inputs a player gives, and the car's
 * own physics (`RaycastVehicle`) does the rest. So AI cars accelerate, brake,
 * corner, slide and reverse exactly like the player's car: no instant turns,
 * no speed out of nowhere.
 */

export interface AiDriveTarget {
  x: number;
  z: number;
  /** m/s; 0 means stop and wait. */
  speed: number;
  /** The point after the target (the road past the next corner), so the car slows for the turn in time. */
  next: { x: number; z: number } | null;
  /** Sideways grip the driver is willing to use in corners, m/s² (careful traffic ~6, a cop in pursuit ~10). */
  cornerAccel: number;
}

export interface AiDriveInputs {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
}

/** How hard a driver brakes ahead of a corner, m/s² (well inside what the brakes can do). */
const PLAN_DECEL = 4.5;
/** Radius of a 90° street corner as a driver takes it, metres. */
const CORNER_RADIUS_90 = 8;
/** The slowest a driver takes any corner, m/s. */
const MIN_CORNER_SPEED = 5;

export function angleDiff(from: number, to: number): number {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Heading (yaw) of a vehicle: 0 faces -z, increasing turns left (as `RaycastVehicle.reset` takes it). */
export function vehicleHeading(v: Pick<RaycastVehicle, 'rotation'>): number {
  const q = v.rotation;
  // Forward is (0,0,-1) rotated by q.
  const fx = -2 * (q.x * q.z + q.w * q.y);
  const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
  return Math.atan2(-fx, -fz);
}

/** The fastest a car can take a turn of `angle` radians and stay on its line. */
export function cornerSpeed(angle: number, cornerAccel: number): number {
  const a = Math.abs(angle);
  if (a < 0.08) return Infinity;
  const radius = CORNER_RADIUS_90 * (Math.PI / 2 / Math.min(a, Math.PI * 0.95));
  return Math.max(MIN_CORNER_SPEED, Math.sqrt(cornerAccel * radius));
}

/**
 * Inputs that drive `v` toward `t`. Steering turns the heading error into the
 * yaw rate the car's physics would give for that input; speed is held to what
 * the turn into the target, and the corner after it, allow at this distance.
 */
export function driveToward(v: RaycastVehicle, t: AiDriveTarget, out: AiDriveInputs): AiDriveInputs {
  const px = v.position.x;
  const pz = v.position.z;
  const dx = t.x - px;
  const dz = t.z - pz;
  const dist = Math.hypot(dx, dz);
  const heading = vehicleHeading(v);
  const err = dist > 0.5 ? angleDiff(heading, Math.atan2(-dx, -dz)) : 0;
  const fwd = v.forwardSpeedMs;
  out.handbrake = false;

  // Speed: what the turn into the target allows, then what braking for the next corner allows.
  let desired = t.speed;
  if (dist > 0.5) {
    // A circle tangent to the heading through the target: radius dist / (2 sin err).
    const s = Math.abs(Math.sin(Math.min(Math.abs(err), Math.PI / 2)));
    if (s > 0.05) desired = Math.min(desired, Math.max(MIN_CORNER_SPEED, Math.sqrt(t.cornerAccel * (dist / (2 * s)))));
    // Pointing well off the target: slow right down and turn tight, as a driver does at a
    // junction, instead of sweeping a wide arc across the corner.
    const off = Math.abs(err);
    if (off > 0.2) desired = Math.min(desired, MIN_CORNER_SPEED + 25 * Math.max(0, 1 - off / 1.4) ** 2);
  }
  if (t.next && dist > 0.5) {
    const nx = t.next.x - t.x;
    const nz = t.next.z - t.z;
    if (Math.hypot(nx, nz) > 1) {
      const turn = angleDiff(Math.atan2(-dx, -dz), Math.atan2(-nx, -nz));
      const vc = cornerSpeed(turn, t.cornerAccel);
      if (Number.isFinite(vc)) desired = Math.min(desired, Math.sqrt(vc * vc + 2 * PLAN_DECEL * Math.max(0, dist - 9)));
    }
  }

  // Steering: the yaw rate that would close the heading error in about half a second,
  // divided by what full lock gives at this speed (RaycastVehicle's steering model).
  const speedAbs = Math.max(Math.abs(fwd), 0.1);
  const speedNorm = clamp(speedAbs / v.config.topSpeedMs, 0, 1);
  const lockYaw = 2.95 * clamp(speedAbs / 7.5, 0.25, 1) * (1 - 0.35 * speedNorm);
  const reversing = fwd < -0.5;
  const wantYaw = clamp(err * 2.2, -2.6, 2.6);
  out.steer = clamp((reversing ? -wantYaw : wantYaw) / lockYaw, -1, 1);

  if (desired < 0.5) {
    // Stop and wait: brake down, then let the car's stop-hold keep it still (holding
    // the brake at a standstill would put it in reverse).
    out.throttle = 0;
    out.brake = fwd > 1.8 ? clamp(fwd * 0.12, 0.3, 1) : 0;
    return out;
  }
  const gap = desired - fwd;
  if (gap > 0) {
    out.throttle = clamp(gap * 0.35, 0.15, 1);
    out.brake = 0;
  } else if (gap < -0.8) {
    out.throttle = 0;
    out.brake = fwd > 1.8 ? clamp(-gap * 0.3, 0.2, 1) : 0;
  } else {
    out.throttle = 0;
    out.brake = 0;
  }
  return out;
}

/**
 * Backing out after getting pinned (nose in a wall, wedged between cars):
 * hold the brake, which stops the car and then engages reverse just as it
 * does for the player, steering so the nose swings toward the target.
 */
export function backOutInputs(v: RaycastVehicle, targetX: number, targetZ: number, out: AiDriveInputs): AiDriveInputs {
  const err = angleDiff(vehicleHeading(v), Math.atan2(-(targetX - v.position.x), -(targetZ - v.position.z)));
  out.throttle = 0;
  // Back out at walking pace or so, not flat out.
  out.brake = v.forwardSpeedMs < -5 ? 0 : 1;
  out.handbrake = false;
  // Rolling backwards, steering left swings the nose right: steer against the error.
  // Target dead ahead behind the obstacle: swing one way, to have an angle to drive round it.
  const swing = Math.abs(err) < 0.2 ? 1 : Math.sign(err);
  out.steer = v.forwardSpeedMs < -0.5 ? -swing : 0;
  return out;
}

/**
 * Something solid dead ahead (a lamp post, a wall, a parked car): steer round
 * it and come off the gas, braking when it is close. `cross` says which way
 * the surface faces relative to the nose; `side` is the way to the target.
 */
export function avoidObstacle(out: AiDriveInputs, distance: number, speed: number, cross: number, side: number): void {
  const away = cross > 0.05 ? -1 : cross < -0.05 ? 1 : side >= 0 ? 1 : -1;
  out.steer = clamp(out.steer + away * 0.7, -1, 1);
  out.throttle = Math.min(out.throttle, 0.3);
  // Stopping distance at a firm 8 m/s², plus a little room.
  if (distance < (speed * speed) / 16 + 2 && speed > 2) {
    out.throttle = 0;
    out.brake = Math.max(out.brake, 0.7);
  }
}

/** No one at the wheel (knocked loose, or nothing to do): let the car roll and settle. */
export function coastInputs(out: AiDriveInputs): AiDriveInputs {
  out.throttle = 0;
  out.brake = 0;
  out.steer = 0;
  out.handbrake = false;
  return out;
}

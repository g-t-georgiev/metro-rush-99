import { clamp, vec3, Vec3 } from '../engine/math';
import { isPost } from '../engine/posts';
import { raycastWorld, RaycastVehicle, type SpatialHashGrid, StaticCollider } from '../engine/physics';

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
  /** (x, z) is on a racing line and `speed` already allows for its bends: the driver only has to follow it. */
  onLine?: boolean;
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

/** Turned further than this off its racing line, rad, a car has lost it and is driven like any other. */
const LOST_LINE_RAD = 0.5;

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

/** The yaw rate of the circle through a target (dx, dz) away, from the way the car is moving: it slides a little in a bend. */
function lineYaw(v: RaycastVehicle, dx: number, dz: number, dist: number): number {
  const { x: vx, z: vz } = v.velocity;
  const speed = Math.hypot(vx, vz);
  if (speed < 1) return 0;
  return (2 * (vz * dx - vx * dz)) / (dist * dist);
}

/** The same for a car driven in the head, going (vx, vz). */
export function circleYaw(vx: number, vz: number, dx: number, dz: number): number {
  return vx * vx + vz * vz < 1 ? 0 : (2 * (vz * dx - vx * dz)) / (dx * dx + dz * dz);
}

/** The fastest a driver goes who is `err` radians off a target `dist` metres away. */
export function turnInSpeed(err: number, dist: number, cornerAccel: number): number {
  let ms = Infinity;
  // A circle tangent to the heading through the target: radius dist / (2 sin err).
  const s = Math.abs(Math.sin(Math.min(Math.abs(err), Math.PI / 2)));
  if (s > 0.05) ms = Math.max(MIN_CORNER_SPEED, Math.sqrt(cornerAccel * (dist / (2 * s))));
  // Pointing well off the target: slow right down and turn tight, as a driver does at a
  // junction, instead of sweeping a wide arc across the corner.
  const off = Math.abs(err);
  if (off > 0.2) ms = Math.min(ms, MIN_CORNER_SPEED + 25 * Math.max(0, 1 - off / 1.4) ** 2);
  return ms;
}

/** The yaw rate, rad/s, a driver wants who is `err` radians off the target. */
export function yawToward(err: number): number {
  return clamp(err * 2.2, -2.6, 2.6);
}

/** The yaw rate, rad/s, that full lock gives at this speed (RaycastVehicle's steering model). */
export function fullLockYaw(speedMs: number, topSpeedMs: number): number {
  const speedAbs = Math.max(Math.abs(speedMs), 0.1);
  return 2.95 * clamp(speedAbs / 7.5, 0.25, 1) * (1 - 0.35 * clamp(speedAbs / topSpeedMs, 0, 1));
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
  const onLine = t.onLine === true && Math.abs(err) < LOST_LINE_RAD && fwd > 1;

  // Speed: what the turn into the target allows, then what braking for the next corner allows.
  let desired = t.speed;
  if (dist > 0.5 && !onLine) {
    desired = Math.min(desired, turnInSpeed(err, dist, t.cornerAccel));
  }
  if (t.next && dist > 0.5 && !onLine) {
    const nx = t.next.x - t.x;
    const nz = t.next.z - t.z;
    if (Math.hypot(nx, nz) > 1) {
      const turn = angleDiff(Math.atan2(-dx, -dz), Math.atan2(-nx, -nz));
      const vc = cornerSpeed(turn, t.cornerAccel);
      if (Number.isFinite(vc)) desired = Math.min(desired, Math.sqrt(vc * vc + 2 * PLAN_DECEL * Math.max(0, dist - 9)));
    }
  }

  // Steering: the yaw rate that would close the heading error in about half a second, or on a line
  // the one that takes the car round to the target on a circle from the way it is going now,
  // divided by what full lock gives at this speed (RaycastVehicle's steering model).
  const lockYaw = fullLockYaw(fwd, v.config.topSpeedMs);
  const reversing = fwd < -0.5;
  const wantYaw = onLine ? clamp(lineYaw(v, dx, dz, dist), -2.6, 2.6) : yawToward(err);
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
export function backOutInputs(v: RaycastVehicle, targetX: number, targetZ: number, out: AiDriveInputs, tailFirstMs = 0): AiDriveInputs {
  const err = angleDiff(vehicleHeading(v), Math.atan2(-(targetX - v.position.x), -(targetZ - v.position.z)));
  out.throttle = 0;
  if (tailFirstMs > 0) {
    // Tail to the target, at no more than this speed.
    const off = angleDiff(vehicleHeading(v), Math.atan2(targetX - v.position.x, targetZ - v.position.z));
    out.brake = v.forwardSpeedMs < -tailFirstMs ? 0 : 1;
    out.handbrake = false;
    out.steer = clamp(-off * 2, -1, 1);
    return out;
  }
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

/** On a way known to be free the eyes still see this far at least, m. */
const CLOSE_M = 1.5;

/** Probes across the nose: corners, mid-quarters, and center so narrow poles cannot slip between rays. */
const PROBE_SIDES = [-1, -0.5, 0, 0.5, 1] as const;

/**
 * The driver's eyes: three probes ahead (the middle of the nose and both
 * corners), longer the faster the car goes, and a swerve and brake for what
 * they hit. A thin lamp post between the probes is narrower than the car, so
 * a corner probe is what catches it. Shared by AI cars and dev:mp bots.
 */
export class AiLookAhead {
  private readonly nearby: StaticCollider[] = [];
  private readonly origin: Vec3 = vec3.create();
  private readonly dir: Vec3 = vec3.create();
  private readonly bestNormal: Vec3 = vec3.create();

  public apply(
    v: RaycastVehicle,
    grid: Pick<SpatialHashGrid, 'near'>,
    targetX: number,
    targetZ: number,
    out: AiDriveInputs,
    postsClear = false,
    withinSec = Infinity,
  ): void {
    const speed = Math.max(0, v.forwardSpeedMs);
    const reach = withinSec === Infinity ? 5 + speed * 0.9 : Math.min(5 + speed * 0.9, CLOSE_M + speed * withinSec);
    const heading = vehicleHeading(v);
    const fx = -Math.sin(heading);
    const fz = -Math.cos(heading);
    const { x, y, z } = v.position;
    const toTarget = Math.hypot(targetX - x, targetZ - z);
    this.nearby.length = 0;
    let cols = grid.near(x + fx * reach * 0.5, z + fz * reach * 0.5, reach * 0.5 + 4, this.nearby);
    if (postsClear) cols = cols.filter((c) => !isPost(c));
    const half = v.config.halfWidth + 0.25;
    let best = Infinity;
    let onLeft = false;
    let onRight = false;
    for (const side of PROBE_SIDES) {
      // Right of the nose is (-fz, fx).
      vec3.set(this.origin, x - fz * half * side, y + 0.1, z + fx * half * side);
      vec3.set(this.dir, fx, 0, fz);
      const hit = raycastWorld(this.origin, this.dir, reach, cols);
      // Nothing, a ramp to drive up, or something past the target (the target is the way round it).
      if (!hit || Math.abs(hit.normal.y) > 0.5 || hit.distance > toTarget) continue;
      if (side <= 0) onLeft = true;
      if (side >= 0) onRight = true;
      if (hit.distance >= best) continue;
      best = hit.distance;
      vec3.copy(this.bestNormal, hit.normal);
    }
    if (!Number.isFinite(best)) return;
    // In the way of one half of the nose only (the end of a rail): past it on the other side, whichever way it faces.
    const cross = onLeft && onRight ? fx * this.bestNormal.z - fz * this.bestNormal.x : onLeft ? 1 : -1;
    const side = angleDiff(heading, Math.atan2(-(targetX - x), -(targetZ - z)));
    avoidObstacle(out, best, speed, cross, side);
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

/**
 * Assisted Steering / Lateral Stabilization (PDF 06 Part 1.2):
 * For lower difficulties or distant LODs, gently damps excessive lateral slide and
 * off-road excursions after bumps while keeping chassis momentum smooth.
 */
export function applyAssistedStabilization(
  v: RaycastVehicle,
  targetX: number,
  targetZ: number,
  dt: number,
  assistStrength = 0.45,
): void {
  if (assistStrength <= 0 || v.groundedCount === 0) return;
  const speed = Math.hypot(v.velocity.x, v.velocity.z);
  if (speed < 3) return;
  const offRoad = v.currentSurface !== 'asphalt';
  const weight = clamp(assistStrength * (offRoad ? 1.45 : 1.0), 0, 0.85);
  const h = vehicleHeading(v);
  const fx = -Math.sin(h);
  const fz = -Math.cos(h);
  const rx = -fz;
  const rz = fx;
  const latVel = v.velocity.x * rx + v.velocity.z * rz;
  if (Math.abs(latVel) > 1.8) {
    const damp = 1 - Math.exp(-3.2 * weight * dt);
    v.velocity.x -= rx * latVel * damp;
    v.velocity.z -= rz * latVel * damp;
  }
  // Only damp excessive post-collision spinouts, never normal steering yaw.
  if (Math.abs(v.angularVelocity.y) > 2.4) {
    v.angularVelocity.y *= 1 - Math.exp(-5.0 * weight * dt);
  }

  if (offRoad) {
    const dx = targetX - v.position.x;
    const dz = targetZ - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 3) {
      const err = angleDiff(h, Math.atan2(-dx, -dz));
      if (Math.abs(err) > 0.35) {
        const pull = clamp(err * 1.1 * weight * dt, -0.06, 0.06);
        v.angularVelocity.y += pull * 8;
      }
    }
  }
}

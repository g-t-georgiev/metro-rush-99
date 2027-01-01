import type { TrafficProfile } from '@metro/content';
import { clamp, flatLength } from '../../engine/math';
import type { CarFootprint, TrafficObstacle } from '../../game/trafficRules';

/*
 * How an ordinary driver gets past a car that stands in the road: in its own
 * half on the right where there is room, else out on the left. Before it sets
 * off it drives the way in its head, on the circle its car really turns, so it
 * never starts one that would end in the other car's side.
 */

/** A car on its road: the road's direction, how far right of its middle the car is and its lane, and how far off the edge is. */
export interface DriverOnRoad {
  self: Readonly<CarFootprint>;
  dirX: number;
  dirZ: number;
  from: number;
  lane: number;
  halfRoad: number;
  /** The tightest circle it can drive, m. */
  circleM: number;
}

/** Going round, it steers for a point this far ahead: near enough to be clear of the other car's corner in time. */
export const PASS_AIM_M = 5;
/** Sideways grip a driver uses to swing out, m/s². */
const SWING_GRIP_MS2 = 6;
/** One step of the drive in its head, and how far that goes past a car right in front, m. */
const STEP_M = 0.4;
const DRIVE_M = 26;
/** Steering for further out than it takes, m, gets a car there sooner. */
const WIDER_M = [0, 1, 2];
/** It tries backing by steps of this, m. */
const BACK_STEP_M = 1;
/** Room a driver wants in its own lane past the car it goes round, m, and the time it takes to get back there. */
export const BACK_ROOM_M = 8;
/** Who may end in the junction, where there is no lane to be back in yet, is past the other car by this far after its middle at the latest, m. */
export const PAST_MIDDLE_M = 2;
const RETURN_SEC = 1.3;
/** How fast it takes somebody coming the other way to be, m/s, and how long before they are there it lets those behind go first. */
const ONCOMING_MS = 14;
const BEHIND_SEC = 2.5;
/** Turned against the road by more than this (the cosine), a car comes the other way; else it only crosses. */
const COMES = -0.5;
/** Two cars whose middles are this far apart sideways are in lanes of their own, m. */
const LANE_ROOM_M = 2.6;
/** ...but one that comes up from behind may still drift over: a driver leaves it this much, m. */
const BEHIND_ROOM_M = 3.2;
/** Slower than this is standing, m/s. */
const STANDS_MS = 1.5;
/** Slower than this, m/s, a car that rolls on beside the other one would still be there when the driver comes. */
const CREEPS_MS = 6;
/** Going past behind another driver, it keeps this far from their tail, m. */
const FOLLOW_M = 1.5;
/** ...and reckons that they may brake this many times as hard as it does, for a car that stands. */
const HARDER = 2;
/** Never nearer than this to a standing car, m. */
const TOUCH_M = 0.15;
/** ...and planned with some more, as nobody drives quite the line they had in mind. */
const PLAN_ROOM_M = 0.35;
/** Cars further apart in height than this are not on the same road, m. */
const LEVEL_M = 1.5;

/** One step on, turned toward the heading `wish` as far as its circle lets it. */
function turnTo(at: CarFootprint, wish: number, circleM: number): void {
  const turn = Math.atan2(Math.sin(wish - at.headingRad), Math.cos(wish - at.headingRad));
  at.headingRad += clamp(turn, -STEP_M / circleM, STEP_M / circleM);
  at.x -= Math.sin(at.headingRad) * STEP_M;
  at.z -= Math.cos(at.headingRad) * STEP_M;
}

/** Whether the two cars' outlines come nearer to each other than `roomM`. */
export function carsTouch(a: Readonly<CarFootprint>, b: Readonly<CarFootprint>, roomM: number): boolean {
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const reach = a.halfLength + a.halfWidth + b.halfLength + b.halfWidth + roomM;
  if (dx * dx + dz * dz > reach * reach || Math.abs(a.y - b.y) > LEVEL_M) return false;
  const turn = Math.abs(Math.cos(b.headingRad - a.headingRad));
  const cross = Math.abs(Math.sin(b.headingRad - a.headingRad));
  const apart = (one: Readonly<CarFootprint>, two: Readonly<CarFootprint>): boolean => {
    const [fx, fz] = [-Math.sin(one.headingRad), -Math.cos(one.headingRad)];
    return (
      Math.abs(dx * fx + dz * fz) > one.halfLength + turn * two.halfLength + cross * two.halfWidth + roomM ||
      Math.abs(dx * fz - dz * fx) > one.halfWidth + cross * two.halfLength + turn * two.halfWidth + roomM
    );
  };
  return !apart(a, b) && !apart(b, a);
}

/** Where a standing car is on a driver's road: how far ahead, how far right of the road's middle, and half of what it takes up along and across. */
function placeOf(me: Readonly<DriverOnRoad>, o: Readonly<CarFootprint>): { ahead: number; right: number; along: number; across: number } {
  const [dx, dz] = [o.x - me.self.x, o.z - me.self.z];
  const c = Math.abs(Math.sin(o.headingRad) * me.dirX + Math.cos(o.headingRad) * me.dirZ);
  const s = Math.sqrt(Math.max(0, 1 - c * c));
  return { ahead: dx * me.dirX + dz * me.dirZ, right: me.from + dz * me.dirX - dx * me.dirZ, along: c * o.halfLength + s * o.halfWidth, across: s * o.halfLength + c * o.halfWidth };
}

/** How fast it can swing out on its tightest circle, m/s. */
export function swingSpeed(circleM: number): number {
  return Math.sqrt(SWING_GRIP_MS2 * circleM);
}

/** How far right of the road's middle to pass `car` on its right, the nearest to the driver's own lane first; none where the road is too narrow. */
export function rightsOf(me: Readonly<DriverOnRoad>, car: Readonly<CarFootprint>, { sideM, curbM }: Readonly<TrafficProfile['swerve']>): number[] {
  const { right, across } = placeOf(me, car);
  const need = Math.max(me.lane, right + across + me.self.halfWidth + sideM);
  return WIDER_M.map((more) => need + more).filter((to) => to <= me.halfRoad - me.self.halfWidth - curbM);
}

/** The same on its left, the easiest first: out to `outM` left of its lane, or only as far as it takes. */
export function leftsOf(me: Readonly<DriverOnRoad>, car: Readonly<CarFootprint>, outM: number, { sideM, curbM }: Readonly<TrafficProfile['swerve']>): number[] {
  const { right, across } = placeOf(me, car);
  const least = right - across - me.self.halfWidth - sideM;
  const edge = curbM + me.self.halfWidth - me.halfRoad;
  const wide = Math.min(least, me.lane - outM);
  return [...(wide < least ? [wide] : []), ...WIDER_M.map((more) => least - more)].filter((to) => to >= edge && to < me.lane);
}

/**
 * Whether the road is free of cars for going past `car` at `lateral` metres right of its middle: nobody coming there
 * meanwhile, from ahead or from behind, room to be back in the lane past it, and all that within `roomM`. Cars that
 * stand on the way out are `getsBy`'s to look at, not taken for ones that arrive.
 */
export function roadFree(me: Readonly<DriverOnRoad>, car: Readonly<CarFootprint>, lateral: number, roomM: number, others: readonly Readonly<TrafficObstacle>[], { durationSec }: Readonly<TrafficProfile['swerve']>): boolean {
  const { ahead, along } = placeOf(me, car);
  const beside = ahead + along + me.self.halfLength;
  const backM = beside + BACK_ROOM_M;
  if (backM > roomM) return false;
  for (const o of others) {
    if (o.parked || Math.abs((o.y ?? me.self.y) - me.self.y) > LEVEL_M) continue;
    const [dx, dz] = [o.x - me.self.x, o.z - me.self.z];
    const on = dx * me.dirX + dz * me.dirZ;
    const right = me.from + dz * me.dirX - dx * me.dirZ;
    const speed = o.speedMs ?? 0;
    const facing = -Math.sin(o.headingRad) * me.dirX - Math.cos(o.headingRad) * me.dirZ;
    const same = facing > 0;
    const comes = facing < COMES && Math.abs(right) < me.halfRoad;
    // Whoever comes the other way keeps their whole half while somebody is over the middle.
    const inTheWay = Math.abs(right - lateral) < (same && on < 0 ? BEHIND_ROOM_M : LANE_ROOM_M) || (comes && right < lateral && lateral < me.self.halfWidth);
    if (speed >= STANDS_MS && inTheWay) {
      if (same && on >= 0 && on < backM && speed < CREEPS_MS) return false;
      if (same ? on < 0 && on > -speed * BEHIND_SEC && Math.abs(right - me.from) > LANE_ROOM_M / 2 : on > -me.self.halfLength * 2 && on < backM + (comes ? ONCOMING_MS * (durationSec + RETURN_SEC) : BACK_ROOM_M)) return false;
    }
    if (on > ahead + 1 && on < backM + me.self.halfLength && Math.abs(right - me.lane) < LANE_ROOM_M) return false;
  }
  return true;
}

/** How fast a driver on its way past at `lateral` may go at most, so as not to run into whoever goes past there before it, m/s. */
export function passBehindMs(me: Readonly<DriverOnRoad>, lateral: number, others: readonly Readonly<TrafficObstacle>[], { brakeAccel }: Readonly<TrafficProfile['turning']>): number {
  let limit = Infinity;
  for (const o of others) {
    const [dx, dz] = [o.x - me.self.x, o.z - me.self.z];
    const on = dx * me.dirX + dz * me.dirZ;
    if (o.parked || on <= 0 || on > DRIVE_M || Math.abs((o.y ?? me.self.y) - me.self.y) > LEVEL_M) continue;
    if (Math.abs(me.from + dz * me.dirX - dx * me.dirZ - lateral) > LANE_ROOM_M || -Math.sin(o.headingRad) * me.dirX - Math.cos(o.headingRad) * me.dirZ < -COMES) continue;
    const freeM = Math.max(0, on - me.self.halfLength - (o.halfLength ?? 2.2) - FOLLOW_M);
    limit = Math.min(limit, Math.sqrt((o.speedMs ?? 0) ** 2 / HARDER + 2 * brakeAccel * freeM));
  }
  return limit;
}

/** The first of `ways` that gets by all of `standing` for `driveM` on, from where the car is or from up to `backM` behind it; null where there is none. */
export function planPass(me: Readonly<DriverOnRoad>, ways: readonly number[], standing: readonly Readonly<CarFootprint>[], backM: number, driveM = DRIVE_M): { lateral: number; backM: number } | null {
  const [fx, fz] = [-Math.sin(me.self.headingRad), -Math.cos(me.self.headingRad)];
  for (let back = 0; back <= backM; back += BACK_STEP_M) {
    const from = me.from - (fz * me.dirX - fx * me.dirZ) * back;
    const there = back === 0 ? me : { ...me, from, self: { ...me.self, x: me.self.x - fx * back, z: me.self.z - fz * back } };
    for (const lateral of ways) if (getsBy(there, lateral, standing, driveM)) return { lateral, backM: back };
  }
  return null;
}

/** Whether a driver is not past `car` yet, with its own tail. */
export function notPast(me: Readonly<DriverOnRoad>, car: Readonly<CarFootprint>): boolean {
  const { ahead, along } = placeOf(me, car);
  return ahead > -(along + me.self.halfLength) && ahead < PASS_AIM_M * 2;
}

/** Whether a driver is past `car`, with its own tail too. */
export function isPast(me: Readonly<DriverOnRoad>, car: Readonly<CarFootprint>): boolean {
  const { ahead, along } = placeOf(me, car);
  return ahead <= -(along + me.self.halfLength);
}

/**
 * Drives on in its head, over to `lateral` metres right of the road's middle,
 * until past them all: whether it gets by without touching any of `standing`.
 */
export function getsBy(me: Readonly<DriverOnRoad>, lateral: number, standing: readonly Readonly<CarFootprint>[], driveM = DRIVE_M): boolean {
  const { dirX, dirZ, circleM } = me;
  const at = { ...me.self };
  let from = me.from;
  if (standing.some((o) => carsTouch(at, o, PLAN_ROOM_M))) return false;
  for (let driven = 0; driven < driveM; driven += STEP_M) {
    const over = lateral - from;
    const wish = Math.atan2(-(dirX * PASS_AIM_M - dirZ * over), -(dirZ * PASS_AIM_M + dirX * over));
    turnTo(at, wish, circleM);
    from = me.from + (at.z - me.self.z) * dirX - (at.x - me.self.x) * dirZ;
    if (standing.some((o) => carsTouch(at, o, PLAN_ROOM_M))) return false;
  }
  return true;
}

/** Whether a car on its way to (x, z) runs into `car` within the next `driveM` metres. One that touches it already may drive off it. */
export function drivesInto(self: Readonly<CarFootprint>, x: number, z: number, circleM: number, car: Readonly<CarFootprint>, driveM: number): boolean {
  if (flatLength(car.x - self.x, car.z - self.z) > self.halfLength + car.halfLength + driveM + 2) return false;
  const at = { ...self };
  const before = flatLength(car.x - at.x, car.z - at.z);
  const touches = carsTouch(at, car, TOUCH_M);
  for (let driven = 0; driven < driveM; driven += STEP_M) {
    turnTo(at, Math.atan2(-(x - at.x), -(z - at.z)), circleM);
    if (touches ? flatLength(car.x - at.x, car.z - at.z) < before - 0.1 : carsTouch(at, car, TOUCH_M)) return true;
  }
  return false;
}

/** Whether nothing stands in the `backM` metres behind a car. */
export function freeBehind(self: Readonly<CarFootprint>, backM: number, cars: readonly Readonly<CarFootprint>[]): boolean {
  const [bx, bz] = [Math.sin(self.headingRad), Math.cos(self.headingRad)];
  const swept = { ...self, x: self.x + (bx * backM) / 2, z: self.z + (bz * backM) / 2, halfLength: self.halfLength + backM / 2 };
  return !cars.some((o) => carsTouch(swept, o, TOUCH_M) && (o.x - self.x) * bx + (o.z - self.z) * bz > 0);
}

import { clamp, flatLength } from '../engine/math';
import type { CarFootprint } from '../game/trafficRules';
import { carsTouch } from './traffic/wayPast';

/*
 * How far a driver's way is free. It is driven in the head, on the circle the
 * car really turns, with the full outlines of the cars about and to where they
 * will be by then: beside and behind as much as ahead. It decides nothing; who
 * drives tries one way after the other and takes one that is free.
 */

/** One step of the drive in the head, m. */
export const STEP_M = 0.8;
/** One along a line, m. */
const LINE_STEP_M = 1.5;
/** Who comes to a stop in the head is still taken to go this fast, m/s, or the others would be anywhere. */
const LEAST_MS = 3;

/** Writes the point a driver steers for once it has driven so many metres on; false where it goes straight on. */
export type AimAt = (drivenM: number, out: { x: number; z: number }) => boolean;

/** A car about, and how it moves, m/s. */
export interface CarAbout extends CarFootprint {
  vx: number;
  vz: number;
}

/** How a driver goes along a way: no tighter than on circles of `circleM`, and steering only after `lateM`. */
export interface Drive {
  speedMs: number;
  lookM: number;
  circleM: number;
  lateM: number;
  /** Room it keeps on all sides, m. */
  roomM: number;
  /** How far apart the points are at which it is held against the cars, m. */
  stepM?: number;
}

const aim = { x: 0, z: 0 };

/** Steering for one point, and straight on past it. */
export function aimAtPoint({ position: { x, z } }: Readonly<{ position: Readonly<{ x: number; z: number }> }>, to: Readonly<{ x: number; z: number }>): AimAt {
  const farM = flatLength(to.x - x, to.z - z);
  return (drivenM, out) => {
    out.x = to.x;
    out.z = to.z;
    return drivenM < farM - STEP_M * 2;
  };
}

/** Drives `at` one step on along the way. */
export function driveStep(at: CarFootprint, drivenM: number, aimAt: AimAt, circleM: number, lateM: number, stepM = STEP_M): void {
  if (drivenM >= lateM && aimAt(drivenM, aim)) {
    const wish = Math.atan2(at.x - aim.x, at.z - aim.z);
    at.headingRad += clamp(Math.atan2(Math.sin(wish - at.headingRad), Math.cos(wish - at.headingRad)), -stepM / circleM, stepM / circleM);
  }
  at.x -= Math.sin(at.headingRad) * stepM;
  at.z -= Math.cos(at.headingRad) * stepM;
}

/**
 * How far a car at `self` gets on a way before it comes too near one of `cars`, m; Infinity where it does not within
 * `lookM`. One that is too near already only counts if the way does not lead away from it.
 */
export function freeFor(self: Readonly<CarFootprint>, aimAt: AimAt, { speedMs, lookM, circleM, lateM, roomM, stepM = STEP_M }: Readonly<Drive>, cars: readonly Readonly<CarAbout>[]): number {
  const at = { ...self };
  const ms = Math.max(speedMs, LEAST_MS);
  const selfM = self.halfLength + self.halfWidth + roomM;
  const near = cars.map((car) => ({ car, there: { ...car }, reachSq: (selfM + car.halfLength + car.halfWidth) ** 2, wasM: carsTouch(self, car, roomM) ? flatLength(car.x - self.x, car.z - self.z) : -1 }));
  for (let drivenM = 0; drivenM < lookM; drivenM += stepM) {
    driveStep(at, drivenM, aimAt, circleM, lateM, stepM);
    const sec = (drivenM + stepM) / ms;
    for (const n of near) {
      const { car, there } = n;
      there.x = car.x + car.vx * sec;
      there.z = car.z + car.vz * sec;
      // Most are nowhere near: that is seen without their outlines.
      const touches = (there.x - at.x) ** 2 + (there.z - at.z) ** 2 <= n.reachSq && carsTouch(at, there, roomM);
      if (n.wasM >= 0) {
        const farM = flatLength(there.x - at.x, there.z - at.z);
        if (touches && farM < n.wasM) return 0;
        n.wasM = touches ? farM : -1;
      } else if (touches) return drivenM;
    }
  }
  return Infinity;
}

/**
 * How far a line is free for a car that would follow it exactly, m; Infinity where it is within `lookM`. A driver cuts
 * the bends of a line at speed and follows it closer the slower they get, so both have to be free. Whoever is behind by
 * then is passed, and where the line goes after that is not asked yet.
 */
export function lineFreeFor(self: Readonly<CarFootprint>, pointAt: (alongM: number, out: { x: number; z: number }) => unknown, lookM: number, roomM: number, cars: readonly Readonly<CarFootprint>[]): number {
  const at = { ...self };
  pointAt(0, aim);
  for (let alongM = LINE_STEP_M; alongM < lookM; alongM += LINE_STEP_M) {
    const [x, z] = [aim.x, aim.z];
    pointAt(alongM, aim);
    const [dx, dz] = [aim.x - x, aim.z - z];
    if (dx === 0 && dz === 0) break;
    [at.x, at.z, at.headingRad] = [aim.x, aim.z, Math.atan2(-dx, -dz)];
    if (cars.some((car) => (car.x - at.x) * dx + (car.z - at.z) * dz > 0 && carsTouch(at, car, roomM))) return alongM;
  }
  return Infinity;
}

/**
 * The places to try beside `wantedM`, those first that are the least way from `atM`, where the car is, and from there back
 * to where it wants to be: every `everyM` up to `mostM` to either side, as far as the road goes (`fromM` to `toM`, both edges included).
 */
export function placesBeside(wantedM: number, atM: number, { fromM, toM }: Readonly<{ fromM: number; toM: number }>, { everyM, mostM }: Readonly<{ everyM: number; mostM: number }>): number[] {
  const places: number[] = [];
  for (const [side, edgeM] of [[-1, wantedM - fromM], [1, toM - wantedM]]) {
    for (let m = everyM; m < edgeM && m <= mostM + 1e-6; m += everyM) places.push(wantedM + side * m);
    if (edgeM > 0 && edgeM <= mostM) places.push(wantedM + side * edgeM);
  }
  const cost = (m: number): number => Math.abs(m - atM) + Math.abs(m - wantedM);
  return places.sort((a, b) => cost(a) - cost(b));
}

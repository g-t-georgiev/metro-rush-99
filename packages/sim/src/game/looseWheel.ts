import type { DamageHandling } from '@metro/content';
import { clamp } from '../engine/math';
import { raycastWorld, type StaticCollider } from '../engine/physics';
import type { CitySim } from './citySim';

type Dents = readonly [number, number, number, number];
type LostWheel = DamageHandling['lostWheel'];
type Ground = Pick<CitySim, 'groundHeightAt' | 'spatialGrid'>;

/** Which wheel breaks off a wreck with these dents (front, rear, left, right): 0 front left, 1 front right, 2 rear left, 3 rear right. */
export function lostWheelOf(dents: Dents): 0 | 1 | 2 | 3 {
  const [front, rear, left, right] = dents;
  return ((front >= rear ? 0 : 2) + (left >= right ? 0 : 1)) as 0 | 1 | 2 | 3;
}

export interface WheelLaunch {
  x: number;
  y: number;
  z: number;
  /** Which way the car faces, and how it moves. */
  headingRad: number;
  vx: number;
  vz: number;
  /** -1 for a wheel on the left, 1 on the right. */
  side: number;
  radiusM: number;
  widthM: number;
}

export interface WheelPose {
  x: number;
  y: number;
  z: number;
  headingRad: number;
  spinRad: number;
  /** 0 upright, a quarter turn when it lies flat. */
  tiltRad: number;
}

const FIELDS = 6;
const RATE = 30;
const GRAVITY = 9.81;
const FALL_SEC = 0.55;
/** Falling over, it keeps this share of its speed from step to step. */
const FALLING_KEEPS = 0.85;
const FLAT = Math.PI / 2;

/**
 * The way a broken-off wheel goes: it hops, bounces and rolls on, turns off
 * walls and falls over. Worked out at once, so it can be shown at any age,
 * backward too.
 */
export class LooseWheelTrack {
  private readonly poses: number[] = [];

  constructor(from: Readonly<WheelLaunch>, tuning: Readonly<LostWheel>, city: Ground) {
    const { radiusM: r, side } = from;
    const [rx, rz] = [Math.cos(from.headingRad) * side, -Math.sin(from.headingRad) * side];
    let vx = from.vx * tuning.keepShare + rx * tuning.outMs;
    let vz = from.vz * tuning.keepShare + rz * tuning.outMs;
    let vy = tuning.upMs;
    let { x, y, z } = from;
    let heading = Math.atan2(-vx, -vz);
    let spin = 0;
    let fallen = 0;
    const near: StaticCollider[] = [];
    const reach = Math.hypot(vx, vz) * 0.5 + 4;
    const steps = tuning.rollSec * RATE;
    // One still rolling down a ramp near the end falls over all the same.
    const latest = steps - 4 * FALL_SEC * RATE;
    for (let i = 0; i < steps && fallen < 1; i++) {
      this.poses.push(x, y, z, heading, spin, fallen * FLAT * side);
      if (i % (RATE / 2) === 0) {
        near.length = 0;
        city.spatialGrid.queryRadius(x, z, reach, near);
      }
      let speed = Math.hypot(vx, vz);
      const step = speed / RATE;
      const hit = speed > 0.1 ? raycastWorld({ x, y, z }, { x: vx / speed, y: 0, z: vz / speed }, r + step, near) : null;
      if (hit && Math.abs(hit.normal.y) < 0.5) {
        const into = Math.min(0, vx * hit.normal.x + vz * hit.normal.z);
        vx -= (1 + tuning.bounce) * into * hit.normal.x;
        vz -= (1 + tuning.bounce) * into * hit.normal.z;
        speed = Math.hypot(vx, vz);
      } else {
        x += vx / RATE;
        z += vz / RATE;
      }
      vy -= GRAVITY / RATE;
      y += vy / RATE;
      const lying = r + (from.widthM / 2 - r) * fallen;
      const floor = city.groundHeightAt(x, z, y, r) + lying;
      if (y <= floor) {
        y = floor;
        vy = vy < -1 ? -vy * tuning.bounce : 0;
        const slower = Math.max(0, speed - tuning.slowMs2 / RATE) / Math.max(speed, 0.001);
        vx *= slower;
        vz *= slower;
        speed *= slower;
        if (speed < tuning.fallMs || i > latest) {
          fallen = Math.min(1, fallen + 1 / (FALL_SEC * RATE));
          vx *= FALLING_KEEPS;
          vz *= FALLING_KEEPS;
        }
      }
      if (speed > 0.3) heading = Math.atan2(-vx, -vz);
      spin -= speed / r / RATE;
    }
    this.poses.push(x, y, z, heading, spin, fallen * FLAT * side);
  }

  /** Where it is this long after it broke off. */
  public at(ageSec: number, out: WheelPose): WheelPose {
    const last = this.poses.length / FIELDS - 1;
    const f = clamp(ageSec * RATE, 0, last);
    const i = Math.min(Math.floor(f), Math.max(0, last - 1));
    const t = last === 0 ? 0 : f - i;
    const p = (k: number) => this.poses[i * FIELDS + k] + ((this.poses[(i + 1) * FIELDS + k] ?? this.poses[i * FIELDS + k]) - this.poses[i * FIELDS + k]) * t;
    out.x = p(0);
    out.y = p(1);
    out.z = p(2);
    // The nearer one: a heading may jump from one side of a half turn to the other.
    out.headingRad = this.poses[(t < 0.5 ? i : Math.min(i + 1, last)) * FIELDS + 3];
    out.spinRad = p(4);
    out.tiltRad = p(5);
    return out;
  }
}

/** How far a car without that wheel leans onto the corner, for `dropM` there: nose up and right side up are positive. */
export function leanOnCorner(wheel: number, dropM: number, wheelX: number, wheelZ: number): { pitch: number; roll: number } {
  return { pitch: ((wheel < 2 ? -1 : 1) * dropM) / 2 / wheelZ, roll: ((wheel % 2 === 0 ? 1 : -1) * dropM) / 2 / wheelX };
}


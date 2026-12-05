import { clamp } from '../engine/math';
import type { CityRoadNode } from './cityBake';
import { toJunctionFrame } from './roadNetwork';

/*
 * Traffic signals and right-of-way for civilian cars. Pure functions of the
 * road graph and the clock, so the AI, the signal lamps and tests all agree.
 */

export type SignalAxis = 'ns' | 'ew';
export type SignalLight = 'green' | 'amber' | 'red';

export const SIGNAL_GREEN_SEC = 9;
export const SIGNAL_AMBER_SEC = 2.5;
export const SIGNAL_ALL_RED_SEC = 1.5;
const HALF_CYCLE = SIGNAL_GREEN_SEC + SIGNAL_AMBER_SEC + SIGNAL_ALL_RED_SEC;
export const SIGNAL_CYCLE_SEC = HALF_CYCLE * 2;

/**
 * Cars stop this far before an intersection's centre (roads are 20 m wide).
 * Far enough that a stopped car's nose stays behind the crosswalk (crosswalks.ts).
 */
export const STOP_LINE_M = 18;
/** On amber, a car closer than this past the stop line keeps going rather than slam the brakes. */
const AMBER_COMMIT_M = 9;
/** Distance over which a car brakes from cruise to a stop. */
const BRAKE_RAMP_M = 26;

/** Only real junctions get lights; a corner with two roads is just a bend. */
export function isSignalized(node: Readonly<CityRoadNode>): boolean {
  return node.neighbors.length >= 3 && !node.noSignal;
}

/** Each junction runs its cycle from its own offset so the city doesn't flip all at once. */
export function signalOffsetSec(node: Readonly<CityRoadNode>): number {
  return (node.id * 5.3) % SIGNAL_CYCLE_SEC;
}

/** The light that traffic travelling along `axis` sees at `node` at time `t` (seconds). */
export function signalLight(node: Readonly<CityRoadNode>, axis: SignalAxis, t: number): SignalLight {
  if (!isSignalized(node)) return 'green';
  const phase = (((t + signalOffsetSec(node)) % SIGNAL_CYCLE_SEC) + SIGNAL_CYCLE_SEC) % SIGNAL_CYCLE_SEC;
  const local = axis === 'ns' ? phase : (phase + HALF_CYCLE) % SIGNAL_CYCLE_SEC;
  if (local < SIGNAL_GREEN_SEC) return 'green';
  if (local < SIGNAL_GREEN_SEC + SIGNAL_AMBER_SEC) return 'amber';
  return 'red';
}

/** Which way a road segment runs, in the frame of the junction it meets (`axisRad`, 0 for the grid). */
export function travelAxis(dx: number, dz: number, axisRad = 0): SignalAxis {
  if (axisRad !== 0) ({ x: dx, z: dz } = toJunctionFrame(axisRad, dx, dz));
  return Math.abs(dz) >= Math.abs(dx) ? 'ns' : 'ew';
}

/**
 * Highest speed allowed for a car `distToCentre` metres (along its road) short
 * of a junction showing `light`. Green, or a car already past the stop line,
 * drives on; amber stops only when there is room; red brakes to the stop line.
 */
export function signalSpeedLimit(light: SignalLight, distToCentre: number, cruise: number): number {
  if (light === 'green') return cruise;
  const toStopLine = distToCentre - STOP_LINE_M;
  if (toStopLine < -1) return cruise; // already in the box: clear it
  if (light === 'amber' && toStopLine < AMBER_COMMIT_M) return cruise;
  return cruise * clamp(toStopLine / BRAKE_RAMP_M, 0, 1);
}

/**
 * Highest speed allowed `distToBarrier` metres short of a closed barrier (the
 * raised drawbridge): brake to a stop a few metres before it. A car already
 * past it keeps going.
 */
export function barrierSpeedLimit(distToBarrier: number, cruise: number): number {
  if (distToBarrier < -1) return cruise;
  return cruise * clamp((distToBarrier - BARRIER_GAP_M) / BRAKE_RAMP_M, 0, 1);
}
/** Cars stop this far short of a closed barrier. */
const BARRIER_GAP_M = 4;

export interface TrafficObstacle {
  x: number;
  z: number;
  headingRad: number;
  /** Height (a car up on a freeway deck); missing is the street. */
  y?: number;
}

/** How far ahead a car looks for other vehicles. */
const LOOK_AHEAD_M = 22;
/** Centre-to-centre gap kept to the car in front (fits a bus behind a car). */
const MIN_GAP_M = 9;
/** Half-width of the lane a car checks: wider than a car, narrower than the gap to the oncoming lane. */
const LANE_HALF_WIDTH_M = 2.8;
/** Never fully stop for crossing traffic, so two cars nosing into a junction can't block each other forever. */
const CROSSING_MIN_FRACTION = 0.25;

/**
 * Highest speed allowed by the vehicles ahead. A car queues behind traffic
 * going its way and slows (but never stops dead) for traffic crossing its path.
 */
export function followSpeedLimit(
  self: Readonly<TrafficObstacle>,
  others: readonly Readonly<TrafficObstacle>[],
  cruise: number,
): number {
  const fx = -Math.sin(self.headingRad);
  const fz = -Math.cos(self.headingRad);
  let limit = cruise;
  for (const o of others) {
    if (o === self) continue;
    // A car on the deck above, or the street below, is not in the way.
    if (Math.abs((o.y ?? 0) - (self.y ?? 0)) > 2.5) continue;
    const dx = o.x - self.x;
    const dz = o.z - self.z;
    const along = dx * fx + dz * fz;
    if (along <= 0 || along > LOOK_AHEAD_M) continue;
    if (Math.abs(dx * fz - dz * fx) > LANE_HALF_WIDTH_M) continue;

    const sameWay = -Math.sin(o.headingRad) * fx + -Math.cos(o.headingRad) * fz > 0.7;
    const ramp = clamp((along - MIN_GAP_M) / (LOOK_AHEAD_M - MIN_GAP_M), 0, 1);
    const floor = sameWay ? 0 : CROSSING_MIN_FRACTION;
    limit = Math.min(limit, cruise * Math.max(floor, ramp));
  }
  return limit;
}

/** How far left of its own lane a car pulls out to get around something parked in it (one lane over). */
export const SWERVE_OFFSET_M = 8.4;
/** Held up this long by something that isn't moving before pulling out: the player quickly, a stuck car later. */
export const SWERVE_AFTER_SEC = { player: 1.5, traffic: 5 } as const;
/** A pull-out lasts this long, then the car drifts back into its lane. */
export const SWERVE_DURATION_SEC = 3.2;
/** Pulling out happens at this fraction of cruise. */
export const SWERVE_SPEED_FRACTION = 0.5;

/**
 * Is the lane `offsetLeft` metres to the left of a car at (x, z) heading
 * along (fx, fz) free of `others` from just behind it to `lookAhead` ahead?
 * Used before pulling out into the oncoming lane.
 */
export function laneClear(
  x: number,
  z: number,
  fx: number,
  fz: number,
  offsetLeft: number,
  others: readonly Readonly<{ x: number; z: number }>[],
  lookAhead = 32,
): boolean {
  const len = Math.hypot(fx, fz) || 1;
  const ux = fx / len;
  const uz = fz / len;
  for (const o of others) {
    const dx = o.x - x;
    const dz = o.z - z;
    const along = dx * ux + dz * uz;
    if (along < -4 || along > lookAhead) continue;
    // Right is (-uz, ux); left offset is the negative of that.
    const left = -(dx * -uz + dz * ux);
    if (Math.abs(left - offsetLeft) < LANE_HALF_WIDTH_M) return false;
  }
  return true;
}

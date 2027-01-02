import { advanceRibbonIndex, type TrackRibbon } from '../sim/racingLine';
import { CAR_LAMPS } from './content/carLamps';
import { STREET_RULES } from './content/streetRules';
import { clamp, flatLength } from '../engine/math';
import type { TrafficProfile } from '@metro/content';
import type { CityRoadNode } from './cityBake';
import { DEFAULT_TRAFFIC_PROFILE } from './content/trafficProfiles';
import { toJunctionFrame } from './roadNetwork';

/*
 * Traffic signals and right-of-way for civilian cars. Pure functions of the
 * road graph and the clock, so the AI, the signal lamps and tests all agree.
 */

export type SignalAxis = 'ns' | 'ew';
export type SignalLight = 'green' | 'amber' | 'red';

export const SIGNAL_GREEN_SEC = STREET_RULES.signals.greenSec;
export const SIGNAL_AMBER_SEC = STREET_RULES.signals.amberSec;
export const SIGNAL_ALL_RED_SEC = STREET_RULES.signals.allRedSec;
const HALF_CYCLE = SIGNAL_GREEN_SEC + SIGNAL_AMBER_SEC + SIGNAL_ALL_RED_SEC;
export const SIGNAL_CYCLE_SEC = HALF_CYCLE * 2;

/**
 * Cars stop this far before the centre of an intersection of 20 m roads; where
 * a city's own roads meet, `junctions.ts` works it out from their widths.
 * Far enough that a stopped car's nose stays behind the crosswalk (crosswalks.ts).
 */
export const STOP_LINE_M = 18;
/** On amber, a car closer than this past the stop line keeps going rather than slam the brakes. */
const AMBER_COMMIT_M = 4.5;
/** Distance over which a car brakes from cruise to a stop. */
const BRAKE_RAMP_M = 26;
/** A car that rolls slower than this, no further than this over the line, was stopping there and stays: it has not driven in. */
const ROLLED_OVER_MS = 3;
const ROLLED_OVER_M = 4;

/** Only real junctions get lights; a corner with two roads is just a bend. */
export function isSignalized(node: Readonly<CityRoadNode>): boolean {
  return node.neighbors.length >= 3 && !node.noSignal;
}

/**
 * Green-wave avenue timing: offsets scale smoothly with spatial coordinates at
 * ~15 m/s (~54 km/h) so cars cruising along an avenue catch successive greens.
 */
export function signalOffsetSec(node: Readonly<CityRoadNode>): number {
  const wave = (node.x + node.z) / 15;
  return ((wave % SIGNAL_CYCLE_SEC) + SIGNAL_CYCLE_SEC) % SIGNAL_CYCLE_SEC;
}

/** The road from `from` to `to`, as a number. */
export const approachKey = (from: number, to: number): number => from * 1_000_003 + to;

/** One turn in a plan: this phase gets green at `at`, then amber. */
export interface SignalSlot {
  phase: number;
  at: number;
  greenSec: number;
  /** A level says how long this turn lasts: cars that wait elsewhere never cut it shorter. */
  leastSec?: number;
}

/** What a crossing does instead of its plan between two times on the game's clock (`withGreenNow`). */
export interface SignalCall {
  fromSec: number;
  untilSec: number;
  /** The last turn of every phase before it, and at the end the one called for. */
  runs: SignalSlot[];
  /** For somebody on a call, not for a car that waits. */
  urgent?: boolean;
  /** The call before this one: a rewind goes back to it. */
  before?: SignalCall;
}

/** All the lights of one crossing, or of a few close together that work as one (`signalPlans.ts`). A pure function of the clock. */
export interface SignalPlan {
  cycleSec: number;
  offsetSec: number;
  slots: SignalSlot[];
  /** The phase each road in belongs to, by `approachKey`. */
  phaseOf: Record<number, number>;
  /** `[a][b]`: how long everything stays red from phase a's amber to phase b's green, s. */
  clearSec: number[][];
  /** A level's own plan: its turns always come in the order it gives them, except for somebody on a call. */
  own?: true;
  /** The last call for green, if there was one. */
  call?: SignalCall;
}

/** Who asks: the junction's neighbour the road comes from, or on a bare graph without plans the way the road runs. */
export type RoadIn = number | SignalAxis;

/** The light at `node` for those who come in by this road, at time `t` (seconds). A road without one is free. */
export function signalLight(node: Readonly<CityRoadNode>, road: RoadIn, t: number): SignalLight {
  if (!isSignalized(node)) return 'green';
  if (node.signals) {
    if (typeof road !== 'number') throw new Error(`junction ${node.id} has a plan: ask for the light of a road, not of "${road}"`);
    return plannedLight(node.signals, approachKey(road, node.id), t);
  }
  const local = sinceStart(node, road, t);
  return lightAt(local, SIGNAL_GREEN_SEC);
}

const lightAt = (sinceGreen: number, greenSec: number): SignalLight => (sinceGreen < 0 ? 'red' : sinceGreen < greenSec ? 'green' : sinceGreen < greenSec + SIGNAL_AMBER_SEC ? 'amber' : 'red');
const wrap = (t: number, cycle: number): number => ((t % cycle) + cycle) % cycle;
/** On a bare graph: how long ago this way last turned green. */
const sinceStart = (node: Readonly<CityRoadNode>, axis: RoadIn, t: number): number => wrap(t + signalOffsetSec(node) + (axis === 'ns' ? 0 : HALF_CYCLE), SIGNAL_CYCLE_SEC);

/** The last call made by this time, whether it still runs or not. */
export function lastCallAt(plan: Readonly<SignalPlan>, t: number): SignalCall | undefined {
  let call = plan.call;
  while (call && t < call.fromSec) call = call.before;
  return call;
}

/** The call that a crossing follows at this time, if any. */
export function callAt(plan: Readonly<SignalPlan>, t: number): SignalCall | undefined {
  const call = lastCallAt(plan, t);
  return call && t < call.untilSec ? call : undefined;
}

export function plannedLight(plan: Readonly<SignalPlan>, key: number, t: number): SignalLight {
  const phase = plan.phaseOf[key];
  if (phase === undefined) return 'green';
  const call = callAt(plan, t);
  const local = call ? t : wrap(t + plan.offsetSec, plan.cycleSec);
  for (const s of call ? call.runs : plan.slots) {
    if (s.phase !== phase) continue;
    const light = lightAt(local - s.at, s.greenSec);
    if (light !== 'red') return light;
  }
  return 'red';
}

/** Seconds of red left for a road in, 0 unless it is red now. */
export function redSecondsLeft(node: Readonly<CityRoadNode>, road: RoadIn, t: number): number {
  if (!isSignalized(node) || signalLight(node, road, t) !== 'red') return 0;
  return node.signals && typeof road === 'number' ? plannedRedLeft(node.signals, approachKey(road, node.id), t) : SIGNAL_CYCLE_SEC - sinceStart(node, road, t);
}

/** The same for a road by its key: also one that comes into another crossing of the group. */
export function plannedRedLeft(plan: Readonly<SignalPlan>, key: number, t: number): number {
  if (plannedLight(plan, key, t) !== 'red') return 0;
  const call = callAt(plan, t);
  const phase = plan.phaseOf[key];
  const from = call ? call.untilSec : t;
  let next = Infinity;
  if (call) for (const s of call.runs) if (s.phase === phase && s.at > t) next = Math.min(next, s.at - t);
  const local = wrap(from + plan.offsetSec, plan.cycleSec);
  for (const s of plan.slots) if (s.phase === phase) next = Math.min(next, from - t + wrap(s.at - local, plan.cycleSec));
  return next;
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
 * One that came to its stop a little over the line (`speedMs`) still waits.
 */
export function signalSpeedLimit(light: SignalLight, distToCentre: number, cruise: number, stopM = STOP_LINE_M, speedMs = Infinity): number {
  if (light === 'green') return cruise;
  const toStopLine = distToCentre - stopM;
  if (light === 'red' && speedMs < ROLLED_OVER_MS && toStopLine <= 0 && toStopLine > -ROLLED_OVER_M) return 0;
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
  /** Current ground speed (m/s) if known; used by intersection clearance checks. */
  speedMs?: number;
  /** Half its length, if known: a car stopped in its turn still has its tail in the lane it left. */
  halfLength?: number;
  halfWidth?: number;
  /** Parked at the curb, where it leaves the lane beside it free: only who leaves the lane has to mind it. */
  parked?: boolean;
}

/** A car as the box it fills, for telling whether it is in another's way. */
export interface CarFootprint {
  x: number;
  y: number;
  z: number;
  headingRad: number;
  halfWidth: number;
  halfLength: number;
}

/** Room a driver wants between the two cars' sides to drive past. */
const PASS_CLEAR_M = 0.9;
/** Height difference at which a car is on the same road, right in front of the bumper. */
const SAME_ROAD_M = 0.9;
/** The road ahead may climb this much per metre (the steepest ramps). */
const MAX_CLIMB = 0.12;

/**
 * How far ahead `other` is when it stands in the way of `self` driving on,
 * or null when it does not: to the side with room to pass, behind, or on a
 * road above or below. Measured by the two cars' own sizes, so on a narrow
 * ramp a car beside or underneath it holds nobody up.
 */
export function blockedAhead(self: Readonly<CarFootprint>, other: Readonly<CarFootprint>, lookAheadM: number): number | null {
  const fx = -Math.sin(self.headingRad);
  const fz = -Math.cos(self.headingRad);
  const dx = other.x - self.x;
  const dz = other.z - self.z;
  const along = dx * fx + dz * fz;
  if (along <= 0 || along >= lookAheadM) return null;
  if (Math.abs(other.y - self.y) > SAME_ROAD_M + along * MAX_CLIMB) return null;
  const turn = other.headingRad - self.headingRad;
  const reach = Math.abs(Math.cos(turn)) * other.halfWidth + Math.abs(Math.sin(turn)) * other.halfLength;
  return Math.abs(dz * fx - dx * fz) < self.halfWidth + reach + PASS_CLEAR_M ? along : null;
}

/** Half-width of the lane a car checks: wider than a car, narrower than the gap to the oncoming lane. */
const LANE_HALF_WIDTH_M = 2.6;
/** Below this speed (m/s) a car across the lane is standing there, not driving through. */
const STANDING_MS = 2;
/** How hard a car brakes for it (m/s²). */
const TAIL_BRAKE = 4;
/** Never fully stop for crossing traffic in followSpeedLimit so two mid-junction cars can clear. */
const CROSSING_MIN_FRACTION = 0.25;

/** Whether `other`, `along` ahead of `self` and going its way, has `self` ahead of it just the same and is the one to wait. */
function goesFirst(self: Readonly<TrafficObstacle>, other: Readonly<TrafficObstacle>, along: number): boolean {
  const fx = -Math.sin(other.headingRad);
  const fz = -Math.cos(other.headingRad);
  const dx = self.x - other.x;
  const dz = self.z - other.z;
  const back = dx * fx + dz * fz;
  if (back <= 0 || Math.abs(dx * fz - dz * fx) > LANE_HALF_WIDTH_M) return false;
  return along !== back ? along < back : dx !== 0 ? dx > 0 : dz > 0;
}

/**
 * Highest speed allowed by the vehicles ahead. A car queues behind traffic
 * going its way and slows (but never stops dead) for traffic crossing its path.
 * `gap` is how much room its type of driver keeps.
 */
export function followSpeedLimit(
  self: Readonly<TrafficObstacle>,
  others: readonly Readonly<TrafficObstacle>[],
  cruise: number,
  gap: Readonly<TrafficProfile['gap']> = DEFAULT_TRAFFIC_PROFILE.gap,
): number {
  const { lookAheadM, queueM, tailM } = gap;
  // Everything that far down the lane is inside a square this far each way.
  const box = lookAheadM + LANE_HALF_WIDTH_M;
  const fx = -Math.sin(self.headingRad);
  const fz = -Math.cos(self.headingRad);
  let limit = cruise;
  for (let i = 0; i < others.length; i++) {
    const o = others[i];
    if (o.parked) continue;
    const dx = o.x - self.x;
    const dz = o.z - self.z;
    // Most cars are nowhere near.
    if (dx > box || dx < -box || dz > box || dz < -box || o === self) continue;
    // A car on the deck above, or the street below, is not in the way.
    if (Math.abs((o.y ?? 0) - (self.y ?? 0)) > 2.5) continue;
    if (o.halfLength !== undefined && o.speedMs !== undefined && o.speedMs < STANDING_MS) {
      const tx = dx + Math.sin(o.headingRad) * o.halfLength;
      const tz = dz + Math.cos(o.headingRad) * o.halfLength;
      const toTail = tx * fx + tz * fz;
      if (toTail > 0 && toTail < lookAheadM && Math.abs(tx * fz - tz * fx) < LANE_HALF_WIDTH_M && Math.sin(o.headingRad - self.headingRad) ** 2 > 0.1) {
        limit = Math.min(limit, Math.sqrt(2 * TAIL_BRAKE * Math.max(0, toTail - (self.halfLength ?? 2.2) - tailM)));
      }
    }
    const along = dx * fx + dz * fz;
    if (along <= 0 || along > lookAheadM) continue;
    if (Math.abs(dx * fz - dz * fx) > LANE_HALF_WIDTH_M) continue;

    const headingDot = -Math.sin(o.headingRad) * fx + -Math.cos(o.headingRad) * fz;
    // Oncoming lane traffic moving straight opposite isn't our lane follower queue unless practically colliding.
    if (headingDot < -0.7 && Math.abs(dx * fz - dz * fx) > 1.8) continue;
    const sameWay = headingDot > 0.7;
    // Two who turn into one lane side by side each have the other ahead: whoever is further on goes first.
    if (sameWay && goesFirst(self, o, along)) continue;
    const ramp = clamp((along - queueM) / (lookAheadM - queueM), 0, 1);
    const floor = sameWay ? 0 : CROSSING_MIN_FRACTION;
    limit = Math.min(limit, cruise * Math.max(floor, ramp));
  }
  return limit;
}

/** Whether anyone is on the road within `aheadM` ahead of a car, on either side of it. */
export function someoneCrossing(self: Readonly<{ x: number; z: number }>, ux: number, uz: number, aheadM: number, besideM: number, people: readonly Readonly<PersonOnRoad>[]): boolean {
  return people.some(({ x, z }) => {
    const along = (x - self.x) * ux + (z - self.z) * uz;
    return along > 0 && along < aheadM && Math.abs((x - self.x) * uz - (z - self.z) * ux) < besideM;
  });
}

/** Someone on foot in the road, and how they move (m/s). */
export interface PersonOnRoad {
  x: number;
  z: number;
  vx: number;
  vz: number;
}

/** Drivers look this far down their path for people in the road. */
const PEOPLE_AHEAD_M = 32;
/** They stop this far short of them. */
const PEOPLE_GAP_M = 3;
/** A car does not set off with someone this close to its nose. */
const PEOPLE_NOSE_M = 0.5;
/** They leave this much room beside the car. */
const PEOPLE_SIDE_M = 1.1;
/** Where the person will be this much later counts too. */
const PEOPLE_AHEAD_SEC = [0, 0.7, 1.4];
/** How hard a driver brakes for people (m/s²). */
const PEOPLE_BRAKE = 4;

/**
 * Highest speed that still stops short of the people in the car's way. Its
 * path runs from the car through `via` (where it steers) and on along (dirX, dirZ).
 */
export function peopleSpeedLimit(
  self: Readonly<TrafficObstacle>,
  via: { x: number; z: number },
  dirX: number,
  dirZ: number,
  people: readonly Readonly<PersonOnRoad>[],
  cruise: number,
  halfWidth: number,
  halfLength: number,
): number {
  const viaLen = flatLength(via.x - self.x, via.z - self.z);
  const inX = viaLen > 0.1 ? (via.x - self.x) / viaLen : -Math.sin(self.headingRad);
  const inZ = viaLen > 0.1 ? (via.z - self.z) / viaLen : -Math.cos(self.headingRad);
  const room = halfWidth + PEOPLE_SIDE_M;
  const fx = -Math.sin(self.headingRad);
  const fz = -Math.cos(self.headingRad);
  let limit = cruise;
  for (const p of people) {
    if (Math.abs(p.x - self.x) > PEOPLE_AHEAD_M || Math.abs(p.z - self.z) > PEOPLE_AHEAD_M) continue;
    // Right at the nose: the car's front sweeps over them before it has turned onto its path.
    const nose = (p.x - self.x) * fx + (p.z - self.z) * fz;
    if (nose > 0 && nose < halfLength + PEOPLE_NOSE_M && Math.abs((p.x - self.x) * fz - (p.z - self.z) * fx) < halfWidth + PEOPLE_NOSE_M) return 0;
    for (const t of PEOPLE_AHEAD_SEC) {
      const x = p.x + p.vx * t;
      const z = p.z + p.vz * t;
      const near = (x - self.x) * inX + (z - self.z) * inZ;
      const past = (x - via.x) * dirX + (z - via.z) * dirZ;
      let along = Infinity;
      if (near > 0 && near <= viaLen && Math.abs((x - self.x) * inZ - (z - self.z) * inX) < room) along = near;
      else if (past > 0 && Math.abs((x - via.x) * dirZ - (z - via.z) * dirX) < room) along = viaLen + past;
      if (along > PEOPLE_AHEAD_M) continue;
      limit = Math.min(limit, Math.sqrt(2 * PEOPLE_BRAKE * Math.max(0, along - halfLength - PEOPLE_GAP_M)));
    }
  }
  return limit;
}

/**
 * Prevents "blocking the box" at dense signalized crossroads: even on a green
 * light, hold behind the stop line if cross-traffic is still clearing the box
 * or if slow/stopped traffic backs up the exit lane right beyond the junction.
 */
export function intersectionClearanceSpeedLimit(
  self: Readonly<TrafficObstacle>,
  targetNode: Readonly<CityRoadNode>,
  segDx: number,
  segDz: number,
  distToCentre: number,
  others: readonly Readonly<TrafficObstacle>[],
  cruise: number,
  laneOffset = 4.2,
  stopM = STOP_LINE_M,
): number {
  if (!isSignalized(targetNode)) return cruise;
  const toStopLine = distToCentre - stopM;
  if (toStopLine < -1 || toStopLine > 26) return cruise;

  const sLen = flatLength(segDx, segDz);
  if (sLen < 1e-4) return cruise;
  const ux = segDx / sLen;
  const uz = segDz / sLen;
  const rx = -uz;
  const rz = ux;
  const boxRadius = Math.max(6.0, stopM - 4.0);
  const boxRadiusSq = boxRadius * boxRadius;
  const exitCenterX = targetNode.x + rx * laneOffset;
  const exitCenterZ = targetNode.z + rz * laneOffset;

  // Nothing further from the junction than this is in its box or its exit lane (21 m past the lane's middle).
  const reach = Math.max(boxRadius, 24 + Math.abs(laneOffset) + LANE_HALF_WIDTH_M);
  for (let i = 0; i < others.length; i++) {
    const o = others[i];
    if (o.parked) continue;
    if (Math.abs(o.x - targetNode.x) > reach || Math.abs(o.z - targetNode.z) > reach || o === self) continue;
    if (Math.abs((o.y ?? 0) - (self.y ?? 0)) > 2.5) continue;

    const ofx = -Math.sin(o.headingRad);
    const ofz = -Math.cos(o.headingRad);
    const headingDot = ofx * ux + ofz * uz;

    // 1. Cross-traffic still physically inside the inner junction box (and not already clearing fast).
    const cx = o.x - targetNode.x;
    const cz = o.z - targetNode.z;
    if (cx * cx + cz * cz < boxRadiusSq && Math.abs(headingDot) < 0.6 && (o.speedMs ?? 0) <= 10.5) {
      return cruise * clamp(toStopLine / BRAKE_RAMP_M, 0, 1);
    }

    // 2. Downstream exit lane backed up right inside/beyond the junction mouth (never stall for moving cars far past).
    const ex = o.x - exitCenterX;
    const ez = o.z - exitCenterZ;
    const pastAlong = ex * ux + ez * uz;
    const pastLat = Math.abs(ex * rx + ez * rz);
    const backedUpNear = pastAlong >= -4 && pastAlong <= 11 && (o.speedMs ?? 0) < 1.6;
    const backedUpStopped = pastAlong > 11 && pastAlong <= 21 && (o.speedMs ?? 0) < 1.0;
    if (headingDot > 0.65 && pastLat <= LANE_HALF_WIDTH_M + 0.3 && (backedUpNear || backedUpStopped)) {
      return cruise * clamp(toStopLine / BRAKE_RAMP_M, 0, 1);
    }
  }
  return cruise;
}

/** Counts how many same-direction vehicles are queued ahead of `self` up to `STOP_LINE_M + 38` m. */
export function countQueueAhead(
  self: Readonly<TrafficObstacle>,
  others: readonly Readonly<TrafficObstacle>[],
): number {
  const fx = -Math.sin(self.headingRad);
  const fz = -Math.cos(self.headingRad);
  let count = 0;
  for (let i = 0; i < others.length; i++) {
    const o = others[i];
    if (o.parked) continue;
    if (o === self) continue;
    if (Math.abs((o.y ?? 0) - (self.y ?? 0)) > 2.5) continue;
    const dx = o.x - self.x;
    const dz = o.z - self.z;
    const along = dx * fx + dz * fz;
    if (along <= 1 || along > 56) continue;
    if (Math.abs(dx * fz - dz * fx) > LANE_HALF_WIDTH_M + 0.6) continue;
    const headingDot = -Math.sin(o.headingRad) * fx + -Math.cos(o.headingRad) * fz;
    if (headingDot > 0.65 && (o.speedMs ?? 0) < 4.0) count++;
  }
  return count;
}

/**
 * True when the player car is barrelling directly toward an oncoming AI car in
 * its lane corridor (triggers an immediate startled real-life warning honk).
 */
export function detectOncomingThreat(
  self: Readonly<TrafficObstacle>,
  playerPos: { x: number; y: number; z: number },
  playerVel: { x: number; z: number },
  playerFwd: { x: number; z: number },
): boolean {
  if (Math.abs(playerPos.y - (self.y ?? 0)) > 2.5) return false;
  const pSpeed = flatLength(playerVel.x, playerVel.z);
  if (pSpeed < 6.5) return false;

  const fx = -Math.sin(self.headingRad);
  const fz = -Math.cos(self.headingRad);
  const dx = playerPos.x - self.x;
  const dz = playerPos.z - self.z;
  const along = dx * fx + dz * fz;
  if (along < 4 || along > 42) return false;

  const lateral = Math.abs(dx * fz - dz * fx);
  if (lateral > 3.8) return false;

  // Player velocity & forward pointing directly toward this AI car (opposite to self heading).
  const dist = flatLength(dx, dz) || 1;
  const towardAiDot = (playerVel.x / pSpeed) * (-dx / dist) + (playerVel.z / pSpeed) * (-dz / dist);
  const headOnDot = playerFwd.x * fx + playerFwd.z * fz;
  return towardAiDot > 0.78 && headOnDot < -0.55;
}

/**
 * Is the lane `offsetLeft` metres to the left of a car at (x, z) heading
 * along (fx, fz) free of `others` from just behind it to `lookAhead` ahead?
 * Used before pulling out into the oncoming lane. One that stands there only counts up to `standingAhead`.
 */
export function laneClear(
  x: number,
  z: number,
  fx: number,
  fz: number,
  offsetLeft: number,
  others: readonly Readonly<{ x: number; z: number; speedMs?: number }>[],
  lookAhead = 32,
  standingAhead = lookAhead,
): boolean {
  const len = flatLength(fx, fz) || 1;
  const ux = fx / len;
  const uz = fz / len;
  for (const o of others) {
    const dx = o.x - x;
    const dz = o.z - z;
    const along = dx * ux + dz * uz;
    if (along < -4 || along > (o.speedMs !== undefined && o.speedMs < STANDING_MS ? standingAhead : lookAhead)) continue;
    // Right is (-uz, ux); left offset is the negative of that.
    const left = -(dx * -uz + dz * ux);
    if (Math.abs(left - offsetLeft) < LANE_HALF_WIDTH_M) return false;
  }
  return true;
}

/** A car standing this near the stop line, or this near behind another that stands there, is in the queue (m, nose to line and middle to middle). */
const QUEUE_LINE_M = 12;
const QUEUE_NEXT_M = 12;
/** Room a driver wants in its own lane past the car it goes round, and how fast it takes someone coming the other way to be. */
const PASS_BACK_M = 8;
const PASS_ONCOMING_MS = 14;
/** Getting back into its lane takes this long on top of the pull-out itself. */
const PASS_RETURN_SEC = 1.3;

type RoadUser = Readonly<Pick<TrafficObstacle, 'x' | 'z' | 'y' | 'speedMs'> & Partial<Pick<TrafficObstacle, 'headingRad'>>>;

/** The nearest of `others` ahead in the lane of (x, z), driving along the unit direction (ux, uz), at most `reach` on; null if there is none. */
function nextInLane(x: number, z: number, y: number, ux: number, uz: number, reach: number, others: readonly RoadUser[]): { along: number; o: RoadUser } | null {
  let best: { along: number; o: RoadUser } | null = null;
  for (const o of others) {
    const dx = o.x - x;
    const dz = o.z - z;
    const along = dx * ux + dz * uz;
    if (along <= 1 || along > (best?.along ?? reach) || Math.abs(dx * uz - dz * ux) > LANE_HALF_WIDTH_M || Math.abs((o.y ?? 0) - y) > 2.5) continue;
    best = { along, o };
  }
  return best;
}

/** Turned against the road by more than this (the cosine), a car faces those who come along it. */
const FACES_US = -0.5;

/**
 * Whether a car standing at (x, z) only waits its turn: at a light that is not
 * green with nothing but standing cars up to the line, or behind another
 * standing car. One that faces the other way is no queue: it may well stand
 * there for this very car. `toStopM` is how far its middle is from the stop line.
 */
export function waitsItsTurn(x: number, z: number, y: number, ux: number, uz: number, toStopM: number, light: SignalLight, others: readonly RoadUser[]): boolean {
  if (light !== 'green' && toStopM > -QUEUE_LINE_M && toStopM < QUEUE_LINE_M) return true;
  const next = nextInLane(x, z, y, ux, uz, QUEUE_NEXT_M, others);
  if (next === null || (next.o.speedMs ?? 0) >= STANDING_MS) return false;
  const { headingRad } = next.o;
  return headingRad === undefined || -Math.sin(headingRad) * ux - Math.cos(headingRad) * uz > FACES_US;
}

/**
 * Whether a car at (x, z) can go round the one `blockerM` ahead of it and be
 * back in its own lane before the stop line: nobody in the lane to its left, or
 * who could get there meanwhile, and a free place past the car it goes round.
 */
export function canPass(
  self: Readonly<{ x: number; z: number; halfLength: number }>,
  ux: number,
  uz: number,
  blockerM: number,
  blockerHalfLengthM: number,
  toStopM: number,
  swerve: Readonly<TrafficProfile['swerve']>,
  others: readonly Readonly<{ x: number; z: number; speedMs?: number }>[],
): boolean {
  const backM = blockerM + blockerHalfLengthM + self.halfLength + PASS_BACK_M;
  if (backM > toStopM) return false;
  if (!laneClear(self.x, self.z, ux, uz, swerve.offsetM, others, backM + PASS_ONCOMING_MS * (swerve.durationSec + PASS_RETURN_SEC), backM + self.halfLength)) return false;
  for (const o of others) {
    const dx = o.x - self.x;
    const dz = o.z - self.z;
    const along = dx * ux + dz * uz;
    if (along > blockerM + 1 && along < backM + self.halfLength && Math.abs(dx * uz - dz * ux) < LANE_HALF_WIDTH_M) return false;
  }
  return true;
}

/** The nearest standing car ahead in a driver's lane, as metres ahead (middle to middle), or null. */
export function standingAhead(self: Readonly<TrafficObstacle>, ux: number, uz: number, reach: number, others: readonly Readonly<TrafficObstacle>[]): { along: number; halfLength: number } | null {
  const next = nextInLane(self.x, self.z, self.y ?? 0, ux, uz, reach, others);
  return next && (next.o.speedMs ?? 0) < STANDING_MS ? { along: next.along, halfLength: (next.o as TrafficObstacle).halfLength ?? 2.2 } : null;
}

/** Caps cruise speed to the road edge's posted spline speed limit when authored. */
export function edgeSpeedLimit(
  edge: { speedLimitMs?: number } | undefined,
  cruise: number,
  fastRoadFactor = DEFAULT_TRAFFIC_PROFILE.speed.fastRoadFactor,
): number {
  if (!edge?.speedLimitMs) return cruise;
  // Freeway edges allow brisker cruising while local side streets stay calmer.
  if (edge.speedLimitMs > cruise) return Math.min(edge.speedLimitMs, cruise * fastRoadFactor);
  return Math.min(cruise, edge.speedLimitMs);
}

/** This far past the middle of a junction, a crossing car is out of the way. */
const PASSED_JUNCTION_M = 9;
/** Whoever comes along this near to the junction goes first, m. */
const GIVE_WAY_LOOK_M = 32;
/** The same for a driver who has run out of patience (`wearOutPatience`): a smaller gap will do. */
export const IMPATIENT_LOOK_M = STREET_RULES.jam.gapM;

/**
 * Enforces intersection right-of-way (local side streets yielding to unsignalized
 * arterials) and freeway merge yields when fast cross-traffic approaches the junction.
 */
export function rightOfWaySpeedLimit(
  self: Readonly<TrafficObstacle>,
  targetNode: Readonly<CityRoadNode>,
  edge: { yieldsToArterial?: boolean; isMerge?: boolean } | undefined,
  distToCentre: number,
  others: readonly Readonly<TrafficObstacle>[],
  cruise: number,
  stopM = STOP_LINE_M,
  lookM = GIVE_WAY_LOOK_M,
): number {
  if (!edge || (!edge.yieldsToArterial && !edge.isMerge)) return cruise;
  const toYieldLine = distToCentre - stopM;
  if (toYieldLine < -1 || toYieldLine > 28) return cruise;
  const fx = -Math.sin(self.headingRad);
  const fz = -Math.cos(self.headingRad);
  const checkRadiusSq = lookM * lookM;
  for (let i = 0; i < others.length; i++) {
    const o = others[i];
    if (o.parked) continue;
    if (o === self) continue;
    if (Math.abs((o.y ?? 0) - (self.y ?? 0)) > 2.5) continue;
    const dx = o.x - targetNode.x;
    const dz = o.z - targetNode.z;
    if (dx * dx + dz * dz > checkRadiusSq) continue;
    const ofx = -Math.sin(o.headingRad);
    const ofz = -Math.cos(o.headingRad);
    const headingDot = ofx * fx + ofz * fz;
    // Another vehicle heading through the junction on a crossing/merging path (never yield to stopped cars ahead in the same lane).
    const lateralFromSelf = Math.abs((o.x - self.x) * fz - (o.z - self.z) * fx);
    const isMovingEnough = o.speedMs === undefined || o.speedMs > 2.5;
    // One that waits, or has driven through and away, holds nobody up.
    if (!isMovingEnough || (dx * ofx + dz * ofz > 0 && dx * dx + dz * dz > PASSED_JUNCTION_M * PASSED_JUNCTION_M)) continue;
    const isConflictingMerge =
      headingDot > 0.1 && (headingDot < 0.92 || lateralFromSelf > 2.0);
    if (edge.isMerge ? isConflictingMerge : Math.abs(headingDot) < 0.55) {
      return cruise * clamp(toYieldLine / BRAKE_RAMP_M, 0, 0.55);
    }
  }
  return cruise;
}

/** Yield/pull-aside & anti-gridlock tuning constants. */
export const YIELD_CURB_EXTRA_M = STREET_RULES.makeWay.curbM;
export const YIELD_MAX_SHIFT_M = STREET_RULES.makeWay.maxShiftM;
export const GRIDLOCK_TIMEOUT_SEC = STREET_RULES.jam.afterSec;
const GRIDLOCK_CLEAR_SEC = STREET_RULES.jam.clearSec;
/** Slower than this a driver stands at a junction, m/s. */
export const STUCK_MS = 0.8;

/** How long a driver has stood with nothing telling them to, s, and for how long they now drive on without waiting for the junction to clear. */
export interface Patience {
  gridlockSec: number;
  gridlockClearTimer: number;
}

/** Counts that: after a while a driver goes on anyway, or two could wait for each other for good. */
export function wearOutPatience(driver: Patience, stands: boolean, dt: number): void {
  driver.gridlockSec = stands ? driver.gridlockSec + dt : 0;
  if (driver.gridlockSec < GRIDLOCK_TIMEOUT_SEC) return;
  driver.gridlockSec = 0;
  driver.gridlockClearTimer = GRIDLOCK_CLEAR_SEC;
}

/** Turning by more than about 140° is turning round (the cosine of it). */
const TURN_ROUND_DOT = -0.77;
/** The curve of a turn begins this far before the corner at most, m, and a driver looks for it this share of their aim earlier. */
export const TURN_LEAD_MOST_M = 18;
export const TURN_LOOK_SHARE = 0.6;

/**
 * Computes a smooth cubic Bézier lane-center point around a junction turn from
 * the incoming right-hand lane (`cur -> tgt`) to the outgoing right-hand lane
 * (`tgt -> nxt`). Returns null when straight ahead (< ~22°) or outside lead range.
 * A long vehicle starts early enough for the tightest circle it drives (`radiusM`).
 * The road it turns into can have its lane elsewhere (`outOffset`).
 */
export function sampleTurnSpline(
  cur: { x: number; z: number },
  tgt: { x: number; z: number },
  nxt: { x: number; z: number },
  laneOffset: number,
  halfWidth: number,
  distAlongIncoming: number,
  lookAheadM: number,
  radiusM = 0,
  outOffset = laneOffset,
): { x: number; z: number } | null {
  const inDx = tgt.x - cur.x;
  const inDz = tgt.z - cur.z;
  const inLen = flatLength(inDx, inDz);
  const outDx = nxt.x - tgt.x;
  const outDz = nxt.z - tgt.z;
  const outLen = flatLength(outDx, outDz);
  if (inLen < 12 || outLen < 10) return null;

  const uix = inDx / inLen;
  const uiz = inDz / inLen;
  const uox = outDx / outLen;
  const uoz = outDz / outLen;
  const dot = uix * uox + uiz * uoz;
  // Straight / gentle bend (< ~22 deg): ordinary pure-pursuit lane tracking is cleaner.
  if (dot > 0.927) return null;

  // A circle touching both lanes meets them this far from the corner. Not for turning back: that is done at the end of the road, not before it.
  const round = dot > TURN_ROUND_DOT ? Math.min(18, radiusM * Math.sqrt((1 - dot) / (1 + dot))) : 0;
  const lead = Math.min(TURN_LEAD_MOST_M, inLen * 0.45, Math.max(8.5, halfWidth * 1.15, round));
  const exit = Math.min(18, outLen * 0.45, Math.max(8.5, halfWidth * 1.15, round));
  const remToJunc = inLen - distAlongIncoming;
  if (remToJunc > lead + lookAheadM * TURN_LOOK_SHARE) return null;

  // Incoming & outgoing right-hand perpendicular vectors.
  const rix = -uiz;
  const riz = uix;
  const rox = -uoz;
  const roz = uox;

  const p0x = tgt.x - uix * lead + rix * laneOffset;
  const p0z = tgt.z - uiz * lead + riz * laneOffset;
  const p3x = tgt.x + uox * exit + rox * outOffset;
  const p3z = tgt.z + uoz * exit + roz * outOffset;

  const handle = Math.min(lead, exit) * 0.62;
  const p1x = p0x + uix * handle;
  const p1z = p0z + uiz * handle;
  const p2x = p3x - uox * handle;
  const p2z = p3z - uoz * handle;

  // Progress t along the curve based on remaining distance to junction + carrot lookahead.
  const span = lead + exit;
  const s = clamp(lead - remToJunc + lookAheadM * 0.55, 0, span);
  const t = clamp(s / Math.max(1, span), 0, 1);
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x: u2 * u * p0x + 3 * u2 * t * p1x + 3 * u * t2 * p2x + t2 * t * p3x,
    z: u2 * u * p0z + 3 * u2 * t * p1z + 3 * u * t2 * p2z + t2 * t * p3z,
  };
}

/** A driver sees a head-on crash coming this long before it, and no further off than `HEAD_ON_RANGE_M`. */
const HEAD_ON_SEC = 4.5;
const HEAD_ON_RANGE_M = 100;
/** The two cars' lines this close together means a crash; cars that keep to their lanes pass wider than that. */
const HEAD_ON_LATERAL_M = 2.8;
/** Once out of the way, a driver stays there until the other car is past, this much wider. */
const HEAD_ON_HOLD_M = 3.6;

/**
 * Is `other` coming head on at this car? Gives how far to this car's right the
 * other one is (negative is left), or null when there is nothing to dodge.
 */
export function headOnThreat(
  self: Readonly<TrafficObstacle>,
  otherPos: { x: number; y: number; z: number },
  otherVel: { x: number; z: number },
  otherFwd: { x: number; z: number },
  dodging = false,
): { rightM: number } | null {
  if (Math.abs(otherPos.y - (self.y ?? 0)) > 2.5) return null;
  const speed = flatLength(otherVel.x, otherVel.z);
  if (speed < 6.5) return null;
  const fx = -Math.sin(self.headingRad);
  const fz = -Math.cos(self.headingRad);
  const ux = otherVel.x / speed;
  const uz = otherVel.z / speed;
  // Nose to nose, and driving that way rather than sliding or reversing.
  if (otherFwd.x * fx + otherFwd.z * fz > -0.55 || ux * otherFwd.x + uz * otherFwd.z < 0.7) return null;
  const dx = otherPos.x - self.x;
  const dz = otherPos.z - self.z;
  const along = dx * fx + dz * fz;
  if (along < (dodging ? -2 : 1) || along > Math.min(HEAD_ON_RANGE_M, (speed + (self.speedMs ?? 0)) * HEAD_ON_SEC)) return null;
  const rightM = -dx * fz + dz * fx;
  // Where its line passes this car. Only that counts once dodging: the car has turned, so what comes at it is no longer straight ahead.
  const passes = Math.abs(dx * uz - dz * ux);
  if (dodging) return passes <= HEAD_ON_LATERAL_M + HEAD_ON_HOLD_M ? { rightM } : null;
  return Math.abs(rightM) <= HEAD_ON_LATERAL_M && passes <= HEAD_ON_LATERAL_M ? { rightM } : null;
}

/**
 * When the player charges fast into an upcoming junction, crossing AI cars
 * either brake short behind the stop line or accelerate cleanly through if
 * already past the point of no return.
 */
export function detectCrossroadYield(
  self: Readonly<TrafficObstacle>,
  targetNode: Readonly<CityRoadNode>,
  distToCentre: number,
  playerPos: { x: number; y: number; z: number },
  playerVel: { x: number; z: number },
  stopM = STOP_LINE_M,
): 'brake' | 'clear' | null {
  if (Math.abs(playerPos.y - (self.y ?? 0)) > 2.8) return null;
  if (distToCentre < 0 || distToCentre > 36) return null;
  const pSpeed = flatLength(playerVel.x, playerVel.z);
  if (pSpeed < 10.5) return null;

  const pdx = targetNode.x - playerPos.x;
  const pdz = targetNode.z - playerPos.z;
  const pDist = flatLength(pdx, pdz);
  if (pDist < 3 || pDist > 42) return null;
  // Player heading toward the same junction.
  const towardJunc = (playerVel.x * pdx + playerVel.z * pdz) / (pSpeed * pDist);
  if (towardJunc < 0.82) return null;

  // Must actually be crossing paths (not travelling the same road).
  const sfx = -Math.sin(self.headingRad);
  const sfz = -Math.cos(self.headingRad);
  const align = Math.abs((playerVel.x * sfx + playerVel.z * sfz) / pSpeed);
  if (align > 0.65) return null;

  return distToCentre > stopM - 1 ? 'brake' : 'clear';
}

/** Default reservation TTL (s) before a stale junction ticket expires to prevent deadlocks. */
export const RESERVATION_TTL_SEC = 2.5;

export interface LaneReservation {
  ownerId: number;
  /** The way it runs, or its phase where the junction has a plan: others with the same may go in with it. */
  axis: SignalAxis | number;
  laneKey: number;
  expiresAt: number;
}

/**
 * Pure per-lane intersection occupancy reservation table. Vehicles entering or
 * about to cross a junction hold a short-lived ticket keyed to their travel axis
 * and lane so conflicting perpendicular approaches wait behind the stop line.
 * Tickets expire automatically after `RESERVATION_TTL_SEC` so deadlocks cannot persist.
 */
export class IntersectionReservationTable {
  private readonly byNode = new Map<number, LaneReservation[]>();

  public clear(): void {
    this.byNode.clear();
  }

  public prune(now: number): void {
    for (const [nodeId, list] of this.byNode) {
      let write = 0;
      for (let i = 0; i < list.length; i++) {
        if (list[i].expiresAt > now) {
          list[write++] = list[i];
        }
      }
      list.length = write;
      if (write === 0) this.byNode.delete(nodeId);
    }
  }

  /** Returns true when no active ticket from another vehicle conflicts on a perpendicular axis. */
  public canEnter(nodeId: number, ownerId: number, axis: SignalAxis | number, now: number): boolean {
    const list = this.byNode.get(nodeId);
    if (!list) return true;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r.expiresAt <= now) continue;
      if (r.ownerId !== ownerId && r.axis !== axis) return false;
    }
    return true;
  }

  /** Attempts to reserve or refresh a lane ticket for `ownerId`. Returns false if blocked by a conflicting axis. */
  public reserve(
    nodeId: number,
    ownerId: number,
    axis: SignalAxis | number,
    laneKey: number,
    now: number,
    ttlSec = RESERVATION_TTL_SEC,
  ): boolean {
    if (!this.canEnter(nodeId, ownerId, axis, now)) return false;
    let list = this.byNode.get(nodeId);
    if (!list) {
      list = [];
      this.byNode.set(nodeId, list);
    }
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r.ownerId === ownerId) {
        r.axis = axis;
        r.laneKey = laneKey;
        r.expiresAt = now + ttlSec;
        return true;
      }
    }
    list.push({ ownerId, axis, laneKey, expiresAt: now + ttlSec });
    return true;
  }

  public release(ownerId: number, nodeId?: number): void {
    if (nodeId !== undefined) {
      const list = this.byNode.get(nodeId);
      if (!list) return;
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].ownerId === ownerId) list.splice(i, 1);
      }
      if (list.length === 0) this.byNode.delete(nodeId);
      return;
    }
    for (const [nid, list] of this.byNode) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].ownerId === ownerId) list.splice(i, 1);
      }
      if (list.length === 0) this.byNode.delete(nid);
    }
  }

  public activeCount(nodeId: number, now: number): number {
    const list = this.byNode.get(nodeId);
    if (!list) return 0;
    let n = 0;
    for (let i = 0; i < list.length; i++) if (list[i].expiresAt > now) n++;
    return n;
  }
}

/** The turn a driver at `at` signals on the way to `corner` and from there to `next`: none until it is near. */
export function turnSignalAhead(
  at: Readonly<{ x: number; z: number }>,
  corner: Readonly<{ x: number; z: number }>,
  next: Readonly<{ x: number; z: number }> | undefined,
): -1 | 0 | 1 {
  return next && flatLength(corner.x - at.x, corner.z - at.z) < CAR_LAMPS.signals.aheadM ? turnSignalForAngle(at, corner, next) : 0;
}

/** Less than this and a race line only bends: cosine of the turn (about 40 degrees). */
const RIBBON_TURN_COS = 0.77;

/** The turn a driver on a race line signals: where the line leads `aheadM` further on, unless it only bends. */
export function ribbonTurnSignal(ribbon: TrackRibbon, fromIndex: number): -1 | 0 | 1 {
  const from = ribbon.samples[fromIndex];
  const to = ribbon.samples[advanceRibbonIndex(ribbon, fromIndex, CAR_LAMPS.signals.aheadM)];
  if (!from || !to || from.tx * to.tx + from.tz * to.tz > RIBBON_TURN_COS) return 0;
  return from.tx * to.tz - from.tz * to.tx >= 0 ? 1 : -1;
}

/** Returns `-1` (left), `1` (right), or `0` (straight) for the upcoming junction turn. */
export function turnSignalForAngle(
  cur: { x: number; z: number },
  tgt: { x: number; z: number },
  nxt: { x: number; z: number },
): -1 | 0 | 1 {
  const ix = tgt.x - cur.x;
  const iz = tgt.z - cur.z;
  const ox = nxt.x - tgt.x;
  const oz = nxt.z - tgt.z;
  const il = flatLength(ix, iz);
  const ol = flatLength(ox, oz);
  if (il < 4 || ol < 4) return 0;
  const uix = ix / il;
  const uiz = iz / il;
  const uox = ox / ol;
  const uoz = oz / ol;
  const dot = uix * uox + uiz * uoz;
  if (dot > 0.88) return 0; // straight (< ~28°)
  // Incoming right-hand vector is (-uiz, uix); positive dot with outgoing vector means a right turn.
  const rightDot = -uiz * uox + uix * uoz;
  return rightDot >= 0 ? 1 : -1;
}

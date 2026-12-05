import type { CityRoadNode } from './cityBake';
import { fromJunctionFrame, toJunctionFrame } from './roadNetwork';
import {
  signalLight,
  SignalAxis,
  SIGNAL_CYCLE_SEC,
  signalOffsetSec,
  SIGNAL_GREEN_SEC,
  SIGNAL_AMBER_SEC,
  SIGNAL_ALL_RED_SEC,
  isSignalized,
} from './trafficRules';

/*
 * Crosswalks: a zebra band across each road leg of every signalised junction,
 * just inside the cars' stop line. Pedestrians cross only on them, and only
 * while the traffic they cross has a red light long enough to get over.
 */

/** Centre of the crosswalk band, measured from the junction centre (stop line is further out). */
export const CROSSWALK_OFFSET_M = 13.5;
/** Width of the band along the road. */
export const CROSSWALK_WIDTH_M = 3;
/** Where a crossing starts and ends: on the sidewalk, past the 20 m road. */
export const CURB_M = 12.5;
/** Pedestrians on a crosswalk walk briskly. */
export const CROSSING_SPEED = 2.4;

/** Which road leg of a junction: north (-z), south (+z), east (+x), west (-x). */
export type JunctionLeg = 'n' | 's' | 'e' | 'w';
export const JUNCTION_LEGS: readonly JunctionLeg[] = ['n', 's', 'e', 'w'];

/** tan 12°: a leg further than this off the junction's frame is a slanted road. */
const LEG_SLANT_MAX = 0.21;

/** The legs of `node` that have a road on them (a T-junction has three). */
export function junctionLegs(node: Readonly<CityRoadNode>, nodes: readonly Readonly<CityRoadNode>[]): JunctionLeg[] {
  const legs: JunctionLeg[] = [];
  for (const id of node.neighbors) {
    const n = nodes[id];
    if (!n) continue;
    const { x: dx, z: dz } = toJunctionFrame(node.axisRad ?? 0, n.x - node.x, n.z - node.z);
    // A road meeting the junction at a slant has no square crossing to paint.
    if (Math.min(Math.abs(dx), Math.abs(dz)) > LEG_SLANT_MAX * Math.max(Math.abs(dx), Math.abs(dz))) continue;
    if (Math.abs(dz) >= Math.abs(dx)) legs.push(dz < 0 ? 'n' : 's');
    else legs.push(dx > 0 ? 'e' : 'w');
  }
  return JUNCTION_LEGS.filter((l) => legs.includes(l));
}

export interface CrosswalkSpan {
  /** Curb points at either end of the crossing. */
  a: { x: number; z: number };
  b: { x: number; z: number };
  /** The direction the crossed traffic travels: it must be red for people to cross. */
  trafficAxis: SignalAxis;
}

/** The crosswalk over the `leg` road of `node` (legs are in the junction's own frame). */
export function crosswalkSpan(node: Readonly<CityRoadNode>, leg: JunctionLeg): CrosswalkSpan {
  const local = crosswalkSpanLocal(leg);
  const a = node.axisRad ?? 0;
  if (a === 0) {
    local.a.x += node.x;
    local.a.z += node.z;
    local.b.x += node.x;
    local.b.z += node.z;
    return local;
  }
  const pa = fromJunctionFrame(a, local.a.x, local.a.z);
  const pb = fromJunctionFrame(a, local.b.x, local.b.z);
  return { a: { x: node.x + pa.x, z: node.z + pa.z }, b: { x: node.x + pb.x, z: node.z + pb.z }, trafficAxis: local.trafficAxis };
}

function crosswalkSpanLocal(leg: JunctionLeg): CrosswalkSpan {
  const node = { x: 0, z: 0 };
  switch (leg) {
    case 'n':
      return {
        a: { x: node.x - CURB_M, z: node.z - CROSSWALK_OFFSET_M },
        b: { x: node.x + CURB_M, z: node.z - CROSSWALK_OFFSET_M },
        trafficAxis: 'ns',
      };
    case 's':
      return {
        a: { x: node.x - CURB_M, z: node.z + CROSSWALK_OFFSET_M },
        b: { x: node.x + CURB_M, z: node.z + CROSSWALK_OFFSET_M },
        trafficAxis: 'ns',
      };
    case 'e':
      return {
        a: { x: node.x + CROSSWALK_OFFSET_M, z: node.z - CURB_M },
        b: { x: node.x + CROSSWALK_OFFSET_M, z: node.z + CURB_M },
        trafficAxis: 'ew',
      };
    case 'w':
      return {
        a: { x: node.x - CROSSWALK_OFFSET_M, z: node.z - CURB_M },
        b: { x: node.x - CROSSWALK_OFFSET_M, z: node.z + CURB_M },
        trafficAxis: 'ew',
      };
  }
}

/** Seconds of red left for traffic on `axis` at `node` (0 unless it is red now). */
export function redSecondsLeft(node: Readonly<CityRoadNode>, axis: SignalAxis, t: number): number {
  if (!isSignalized(node) || signalLight(node, axis, t) !== 'red') return 0;
  const half = SIGNAL_GREEN_SEC + SIGNAL_AMBER_SEC + SIGNAL_ALL_RED_SEC;
  const phase = (((t + signalOffsetSec(node)) % SIGNAL_CYCLE_SEC) + SIGNAL_CYCLE_SEC) % SIGNAL_CYCLE_SEC;
  const local = axis === 'ns' ? phase : (phase + half) % SIGNAL_CYCLE_SEC;
  return SIGNAL_CYCLE_SEC - local;
}

/**
 * May a pedestrian step off the curb now? Only while the crossed traffic has
 * red, and enough of it left to reach the far side at crossing pace.
 */
export function mayStartCrossing(node: Readonly<CityRoadNode>, span: Readonly<CrosswalkSpan>, t: number): boolean {
  const length = Math.hypot(span.b.x - span.a.x, span.b.z - span.a.z);
  return redSecondsLeft(node, span.trafficAxis, t) >= length / CROSSING_SPEED;
}

export interface Crosswalk {
  node: CityRoadNode;
  leg: JunctionLeg;
  span: CrosswalkSpan;
}

/**
 * Every crosswalk in the city, one per road leg of each signalised junction.
 * `isOffRoad` drops those whose middle is not on a paved road (the avenues
 * through Central Park are grass).
 */
export function cityCrosswalks(
  nodes: readonly CityRoadNode[],
  isOffRoad: (x: number, z: number) => boolean = () => false,
): Crosswalk[] {
  const out: Crosswalk[] = [];
  for (const node of nodes) {
    if (!isSignalized(node)) continue;
    for (const leg of junctionLegs(node, nodes)) {
      const span = crosswalkSpan(node, leg);
      if (isOffRoad((span.a.x + span.b.x) * 0.5, (span.a.z + span.b.z) * 0.5)) continue;
      out.push({ node, leg, span });
    }
  }
  return out;
}

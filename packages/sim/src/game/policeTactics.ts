import type { PoliceTuning } from '@metro/content';
import type { CityRoadNode } from './cityBake';
import type { CityRoadEdge } from './roadNetwork';
import { POLICE_TUNING } from './content/policeTuning';

/*
 * Police tactics from the spec: "Uses aggressive ramming and roadblock
 * tactics." Pure geometry, so PolicePursuitSystem and tests share it.
 */

/** The block sits at least this far before the middle of the junction it guards. */
const BLOCK_BEFORE_JUNCTION_M = 18;
/** Away from junctions it keeps this far from either end of the road piece. */
const BLOCK_FROM_END_M = 9;
/** Someone this far outside a road is not on it. */
const OFF_ROAD_M = 2;
/** The player drives along a road if they go within about 45 degrees of its way. */
const ALONG_ROAD_DOT = 0.7;
/** A road that turns more than about 50 degrees at a junction is not the same street any more. */
const SAME_STREET_DOT = 0.64;
/** Between two parked cars, or a car and the kerb: nobody fits through. */
const BLOCK_JOINT_M = 1;
/** Half of a road's width where the graph does not say (a bare grid). */
const DEFAULT_HALF_WIDTH_M = 10;

export interface RoadblockSite {
  x: number;
  z: number;
  /** Height of the road there. */
  y?: number;
  /** Unit direction the player is travelling along the road. */
  dirX: number;
  dirZ: number;
  /** Half the road's width there. */
  halfWidth?: number;
}

export interface RoadblockSlot {
  x: number;
  z: number;
  headingRad: number;
}

type RoadGraph = Readonly<{ nodes: readonly CityRoadNode[]; edges?: readonly CityRoadEdge[] }>;

/** The road the player is driving along, as the junction behind and the one ahead. */
function roadUnder(graph: RoadGraph, x: number, y: number, z: number, ux: number, uz: number): { from: CityRoadNode; to: CityRoadNode } | null {
  const { nodes, edges } = graph;
  let best: { from: CityRoadNode; to: CityRoadNode } | null = null;
  let bestOff = Infinity;
  const consider = (A: CityRoadNode, B: CityRoadNode, halfWidth: number): void => {
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const len = Math.hypot(dx, dz) || 1;
    const dot = (dx * ux + dz * uz) / len;
    if (Math.abs(dot) < ALONG_ROAD_DOT) return;
    const along = ((x - A.x) * dx + (z - A.z) * dz) / len;
    if (along < -halfWidth || along > len + halfWidth) return;
    const off = Math.abs((x - A.x) * dz - (z - A.z) * dx) / len;
    if (off > halfWidth + OFF_ROAD_M || off >= bestOff) return;
    const t = Math.max(0, Math.min(1, along / len));
    if (Math.abs((A.y ?? 0) + ((B.y ?? 0) - (A.y ?? 0)) * t - y) > 2.5) return;
    bestOff = off;
    best = dot > 0 ? { from: A, to: B } : { from: B, to: A };
  };
  if (edges) for (const e of edges) consider(nodes[e.a], nodes[e.b], e.halfWidth);
  else for (const n of nodes) for (const k of n.neighbors) if (n.id < k) consider(n, nodes[k], DEFAULT_HALF_WIDTH_M);
  return best;
}

/**
 * Where to block the road the player is driving down: it follows that street,
 * bends included, and stops short of the first junction far enough ahead, or
 * part way along a long road without one. Null when the player is off the road
 * or not moving, or the street ends or turns off too soon.
 */
export function pickRoadblockSite(
  graph: RoadGraph,
  player: Readonly<{ x: number; y?: number; z: number }>,
  moveX: number,
  moveZ: number,
  tuning: Readonly<PoliceTuning['roadblock']> = POLICE_TUNING.roadblock,
): RoadblockSite | null {
  const speed = Math.hypot(moveX, moveZ);
  if (speed < 1e-3) return null;
  const { nodes, edges } = graph;
  const road = roadUnder(graph, player.x, player.y ?? 0, player.z, moveX / speed, moveZ / speed);
  if (!road) return null;
  let { from, to } = road;
  const len0 = Math.hypot(to.x - from.x, to.z - from.z) || 1;
  // Metres of road from the player to the start of this piece (behind them at first).
  let start = -((player.x - from.x) * (to.x - from.x) + (player.z - from.z) * (to.z - from.z)) / len0;
  while (start < tuning.maxAheadM) {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len = Math.hypot(dx, dz) || 1;
    const end = start + len;
    const junction = to.neighbors.length > 2;
    // Before a junction in reach, or else as soon as the road piece allows.
    let at = end - BLOCK_BEFORE_JUNCTION_M;
    if (!junction || end < tuning.minAheadM || end > tuning.maxAheadM) at = Math.max(tuning.minAheadM, start + BLOCK_BEFORE_JUNCTION_M);
    const room = junction && at === end - BLOCK_BEFORE_JUNCTION_M ? at >= start + BLOCK_FROM_END_M : at <= end - (junction ? BLOCK_BEFORE_JUNCTION_M : BLOCK_FROM_END_M);
    if (room && end >= tuning.minAheadM && at <= tuning.maxAheadM) {
      const t = (at - start) / len;
      const edge = edges?.find((e) => (e.a === from.id && e.b === to.id) || (e.a === to.id && e.b === from.id));
      return {
        x: from.x + dx * t,
        z: from.z + dz * t,
        y: (from.y ?? 0) + ((to.y ?? 0) - (from.y ?? 0)) * t,
        dirX: dx / len,
        dirZ: dz / len,
        halfWidth: edge?.halfWidth ?? DEFAULT_HALF_WIDTH_M,
      };
    }
    // On along the same street.
    let next: CityRoadNode | null = null;
    let bestDot = SAME_STREET_DOT;
    for (const k of to.neighbors) {
      const n = nodes[k];
      if (!n || k === from.id) continue;
      const nx = n.x - to.x;
      const nz = n.z - to.z;
      const dot = (nx * dx + nz * dz) / ((Math.hypot(nx, nz) || 1) * len);
      if (dot > bestDot) {
        bestDot = dot;
        next = n;
      }
    }
    if (!next) return null;
    start = end;
    from = to;
    to = next;
  }
  return null;
}

/** How many cars it takes to block a road this wide and still leave the gap. */
export function roadblockCars(halfWidth: number, carLengthM: number, tuning: Readonly<PoliceTuning['roadblock']> = POLICE_TUNING.roadblock): number {
  return Math.max(1, Math.min(tuning.maxCars, Math.floor((halfWidth * 2 - tuning.gapM) / (carLengthM + BLOCK_JOINT_M))));
}

/**
 * Poses for the cars of a roadblock: parked broadside across the street, close
 * enough together that nobody fits between, with one gap left open at the left
 * kerb, the right one or in the middle (`seed` picks).
 */
export function roadblockSlots(site: Readonly<RoadblockSite>, count: number, carLengthM = 4.4, seed = 0): RoadblockSlot[] {
  // Perpendicular to travel; a heading h faces (-sin h, -cos h).
  const px = site.dirZ;
  const pz = -site.dirX;
  const headingRad = Math.atan2(-px, -pz);
  const hw = site.halfWidth ?? DEFAULT_HALF_WIDTH_M;
  // How many stand against the one kerb; the others stand against the other.
  const side = Math.abs(seed) % 3;
  const near = side === 0 ? count : side === 1 ? 0 : Math.ceil(count / 2);
  const slots: RoadblockSlot[] = [];
  for (let i = 0; i < count; i++) {
    const fromKerb = (k: number) => BLOCK_JOINT_M / 2 + carLengthM / 2 + k * (carLengthM + BLOCK_JOINT_M);
    const off = i < near ? hw - fromKerb(i) : -hw + fromKerb(count - 1 - i);
    slots.push({ x: site.x + px * off, z: site.z + pz * off, headingRad });
  }
  return slots;
}

/** How far the player has driven past a roadblock (negative while still approaching). */
export function distancePastRoadblock(site: Readonly<RoadblockSite>, playerX: number, playerZ: number): number {
  return (playerX - site.x) * site.dirX + (playerZ - site.z) * site.dirZ;
}

export type PoliceRole = 'patrol' | 'primary' | 'flanker' | 'blocker';
export type PoliceHeatLevel = 0 | 1 | 2 | 3;

export interface ChaseRoleCandidate {
  id: number;
  dist: number;
  inSight: boolean;
}

/**
 * Escalates heat level (0 patrol → 1 pursuit → 2 flanking/PIT → 3 full roadblocks)
 * from active pursuit count, chase duration, player speed, and recent contact.
 */
export function computeHeatLevel(
  chasingCount: number,
  chaseAgeSec: number,
  playerSpeedMs: number,
  recentImpact: boolean,
  heat: Readonly<PoliceTuning['heat']> = POLICE_TUNING.heat,
): PoliceHeatLevel {
  if (chasingCount <= 0) return 0;
  if (chaseAgeSec >= heat.threeSec || chasingCount >= heat.threeCops || (chaseAgeSec >= heat.hitThreeSec && recentImpact)) return 3;
  if (chaseAgeSec >= heat.twoSec || chasingCount >= heat.twoCops || playerSpeedMs >= heat.fastMs || recentImpact) return 2;
  return 1;
}

/**
 * Dynamically assigns tactical pursuit roles to active chasing cops:
 * - Closest cop → `'primary'` (direct chase & PIT/ram lunge)
 * - Next 1–2 cops → `'flanker'` (lateral intercept / boxing maneuver)
 * - Remaining farther cops → `'blocker'` (roadblock / cutoff duty)
 */
export function assignPursuitRoles(candidates: readonly ChaseRoleCandidate[]): Map<number, PoliceRole> {
  const roles = new Map<number, PoliceRole>();
  if (candidates.length === 0) return roles;
  const sorted = [...candidates].sort((a, b) => a.dist - b.dist);
  roles.set(sorted[0].id, 'primary');
  for (let i = 1; i < sorted.length; i++) {
    if (i <= 2 && sorted[i].dist < 190) {
      roles.set(sorted[i].id, 'flanker');
    } else {
      roles.set(sorted[i].id, 'blocker');
    }
  }
  return roles;
}

/**
 * Computes a flanking intercept point ahead and slightly beside the player so
 * flanking cruisers box the player instead of trailing single-file.
 */
export function flankInterceptPoint(
  playerX: number,
  playerZ: number,
  playerVx: number,
  playerVz: number,
  sideSign: 1 | -1,
  heatLevel: PoliceHeatLevel,
): { x: number; z: number } {
  const spd = Math.hypot(playerVx, playerVz);
  const leadSec = heatLevel >= 3 ? 0.95 : 0.72;
  const lx = playerX + playerVx * leadSec;
  const lz = playerZ + playerVz * leadSec;
  if (spd < 4) {
    return { x: lx, z: lz };
  }
  const ux = playerVx / spd;
  const uz = playerVz / spd;
  const rx = -uz;
  const rz = ux;
  const lateral = heatLevel >= 3 ? 5.5 : 7.0;
  return {
    x: lx + rx * lateral * sideSign,
    z: lz + rz * lateral * sideSign,
  };
}

/**
 * Picks a ground road node inside `[minR, maxR]` around the player that stays at
 * least `minSpacingM` from other patrolling/active cops so units spread evenly.
 */
export function pickSpacedPatrolNode(
  nodes: readonly CityRoadNode[],
  playerX: number,
  playerZ: number,
  minR: number,
  maxR: number,
  otherCops: ReadonlyArray<{ x: number; z: number }>,
  minSpacingM: number,
  seed: number,
): CityRoadNode | null {
  if (nodes.length === 0) return null;
  const minSpSq = minSpacingM * minSpacingM;
  const start = Math.abs(seed) % nodes.length;
  const step = Math.max(1, Math.floor(nodes.length / 36));
  let fallback: CityRoadNode | null = null;
  let bestSpaceSq = -1;

  for (let k = 0; k < Math.min(36, nodes.length); k++) {
    const cand = nodes[(start + k * step) % nodes.length];
    if (!cand || cand.neighbors.length === 0 || (cand.y ?? 0) >= 0.3) continue;
    const d = Math.hypot(cand.x - playerX, cand.z - playerZ);
    if (d < minR || d > maxR) continue;
    let nearestSq = Infinity;
    for (let j = 0; j < otherCops.length; j++) {
      const dx = cand.x - otherCops[j].x;
      const dz = cand.z - otherCops[j].z;
      const d2 = dx * dx + dz * dz;
      if (d2 < nearestSq) nearestSq = d2;
    }
    if (nearestSq >= minSpSq) return cand;
    if (nearestSq > bestSpaceSq) {
      bestSpaceSq = nearestSq;
      fallback = cand;
    }
  }
  return fallback;
}


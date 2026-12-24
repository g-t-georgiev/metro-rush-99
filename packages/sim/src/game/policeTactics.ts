import type { PoliceTuning } from '@metro/content';
import type { CityRoadNode } from './cityBake';
import { POLICE_TUNING } from './content/policeTuning';

/*
 * Police tactics from the spec: "Uses aggressive ramming and roadblock
 * tactics." Pure geometry, so PolicePursuitSystem and tests share it.
 */

/** A roadblock goes up at the first junction this far ahead of a fleeing player... */
export const ROADBLOCK_MIN_AHEAD_M = 90;
/** ...but no further than this (it should matter soon). */
export const ROADBLOCK_MAX_AHEAD_M = 210;
/** The player counts as on a road if within this of its centre line. */
const ON_ROAD_LATERAL_M = 12;
/** The block sits this far before the junction centre, in the player's lane approach. */
const BLOCK_BEFORE_JUNCTION_M = 18;
/** Two cars side by side across the 20 m road. */
const BLOCK_SLOT_OFFSET_M = 4.6;

export interface RoadblockSite {
  x: number;
  z: number;
  /** Unit direction the player is travelling along the road (snapped to the road axis). */
  dirX: number;
  dirZ: number;
}

export interface RoadblockSlot {
  x: number;
  z: number;
  headingRad: number;
}

/**
 * Where to block the road the player is driving down: just short of the first
 * junction 90-210 m ahead on the same street. Null when the player is off the
 * road grid or nothing suitable lies ahead (they are about to leave the map).
 */
export function pickRoadblockSite(
  nodes: readonly CityRoadNode[],
  playerX: number,
  playerZ: number,
  moveX: number,
  moveZ: number,
): RoadblockSite | null {
  if (Math.hypot(moveX, moveZ) < 1e-3) return null;
  // Streets run along x or z: snap the travel direction to the nearer axis.
  const alongX = Math.abs(moveX) >= Math.abs(moveZ);
  const dirX = alongX ? Math.sign(moveX) : 0;
  const dirZ = alongX ? 0 : Math.sign(moveZ);

  let best: CityRoadNode | null = null;
  let bestAhead = Infinity;
  for (const node of nodes) {
    const dx = node.x - playerX;
    const dz = node.z - playerZ;
    const ahead = dx * dirX + dz * dirZ;
    const lateral = Math.abs(dx * dirZ - dz * dirX);
    if (lateral > ON_ROAD_LATERAL_M) continue;
    if (ahead < ROADBLOCK_MIN_AHEAD_M || ahead > ROADBLOCK_MAX_AHEAD_M) continue;
    if (ahead < bestAhead) {
      bestAhead = ahead;
      best = node;
    }
  }
  if (!best) return null;
  return {
    x: best.x - dirX * BLOCK_BEFORE_JUNCTION_M,
    z: best.z - dirZ * BLOCK_BEFORE_JUNCTION_M,
    dirX,
    dirZ,
  };
}

/** Poses for the cars of a roadblock: parked broadside across the street. */
export function roadblockSlots(site: Readonly<RoadblockSite>, count: number): RoadblockSlot[] {
  // Perpendicular to travel; a heading h faces (-sin h, -cos h).
  const px = site.dirZ;
  const pz = -site.dirX;
  const headingRad = Math.atan2(-px, -pz);
  const slots: RoadblockSlot[] = [];
  for (let i = 0; i < count; i++) {
    const side = count === 1 ? 0 : i === 0 ? -1 : 1;
    slots.push({ x: site.x + px * BLOCK_SLOT_OFFSET_M * side, z: site.z + pz * BLOCK_SLOT_OFFSET_M * side, headingRad });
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
  if (chaseAgeSec >= heat.twoSec || chasingCount >= heat.twoCops || playerSpeedMs >= 34 || recentImpact) return 2;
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


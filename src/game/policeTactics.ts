import type { CityRoadNode } from './cityBuilder';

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

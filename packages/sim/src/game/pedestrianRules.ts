/** A vehicle as a pedestrian sees it: where it is and how it's moving (m, m/s). */
export interface PedestrianHazard {
  x: number;
  z: number;
  vx: number;
  vz: number;
}

/** Below this a vehicle is parked, queuing or creeping: walk round it, don't leap. */
const MIN_THREAT_SPEED = 2.2;
/** Only react to a vehicle that will reach its closest point within this many seconds. */
const LOOK_AHEAD_SEC = 1.4;
/** ...and whose path passes within this of the pedestrian. */
const MISS_DISTANCE_M = 3.2;
/** Never react to anything further away than this, however fast. */
const MAX_REACT_DIST_M = 14;

/**
 * Should a pedestrian at (px, pz) dive out of the way of `h`? Only when the
 * vehicle is moving, heading toward them, and will pass close soon. A stopped
 * car at a red light, or one driving away or along a parallel lane, is no threat.
 */
export function isDiveThreat(px: number, pz: number, h: Readonly<PedestrianHazard>): boolean {
  const dx = px - h.x;
  const dz = pz - h.z;
  const dist = Math.hypot(dx, dz);
  if (dist > MAX_REACT_DIST_M) return false;
  const speed = Math.hypot(h.vx, h.vz);
  if (speed < MIN_THREAT_SPEED) return false;
  // Time until the vehicle is closest to the pedestrian; negative means it's moving away.
  const tClosest = (dx * h.vx + dz * h.vz) / (speed * speed);
  if (tClosest <= 0 || tClosest > LOOK_AHEAD_SEC) return dist < 1.5 && tClosest > -0.2;
  const missX = dx - h.vx * tClosest;
  const missZ = dz - h.vz * tClosest;
  return Math.hypot(missX, missZ) < MISS_DISTANCE_M;
}

import type { StaticBoxCollider } from '../engine/physics';

/*
 * The harbour river is not drivable. Low quay walls line both banks, open
 * only where the two bridges cross, and a car that ends up in the water
 * anyway (falling short of a drawbridge jump) splashes in and is put back on
 * the nearest bank road.
 */

export interface RiverLayout {
  /** Centre line and width of the channel (it runs north-south). */
  x: number;
  width: number;
  /** Bridge openings in the walls: z ranges where the banks stay open. */
  crossings: ReadonlyArray<{ z0: number; z1: number }>;
  /** The walls run from -halfLength to +halfLength along z. */
  halfLength: number;
  /** Bank roads to put a car back on: the avenue centre on each side. */
  westRoadX: number;
  eastRoadX: number;
}

export const QUAY_WALL_HEIGHT_M = 1.1;
/** A car that goes in sinks, dead in the water, for this long before it is put back on the bank. */
export const SINK_SECONDS = 1.6;
/** How far it sinks in that time. */
export const SINK_DEPTH_M = 1.8;
export const SPLASH_MESSAGE = 'Splashdown! Towing you back to the bank…';
export const QUAY_WALL_THICKNESS_M = 0.8;

/** One wall segment per bank per gap between crossings. */
export function quayWalls(river: Readonly<RiverLayout>): StaticBoxCollider[] {
  const cuts = [...river.crossings].sort((a, b) => a.z0 - b.z0);
  const spans: Array<[number, number]> = [];
  let z = -river.halfLength;
  for (const c of cuts) {
    if (c.z0 > z) spans.push([z, c.z0]);
    z = Math.max(z, c.z1);
  }
  if (z < river.halfLength) spans.push([z, river.halfLength]);

  const walls: StaticBoxCollider[] = [];
  const t = QUAY_WALL_THICKNESS_M;
  for (const bankX of [river.x - river.width * 0.5, river.x + river.width * 0.5]) {
    for (const [z0, z1] of spans) {
      walls.push({
        kind: 'box',
        min: { x: bankX - t * 0.5, y: 0, z: z0 },
        max: { x: bankX + t * 0.5, y: QUAY_WALL_HEIGHT_M, z: z1 },
      });
    }
  }
  return walls;
}

export interface RespawnPose {
  x: number;
  z: number;
  yawRad: number;
}

/**
 * Where a car that went into the water at (x, z) goes back on: the bank road
 * on the side it fell nearer, same z, facing the river (yaw -PI/2 faces +x).
 */
export function riverRespawn(river: Readonly<RiverLayout>, x: number, z: number): RespawnPose {
  const west = x < river.x;
  const limit = river.halfLength - 10;
  return {
    x: west ? river.westRoadX : river.eastRoadX,
    z: Math.max(-limit, Math.min(limit, z)),
    yawRad: west ? -Math.PI * 0.5 : Math.PI * 0.5,
  };
}

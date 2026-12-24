/**
 * The top of the slab where raised roads meet. It is the highest of the roads
 * there at every point, and falls away gently beside each of them, so nothing
 * on it is ever a step: a car leaves it level with the road it takes.
 */

/** One raised road near a slab: its middle line, and how it goes on past either end. */
export interface SlabRoad {
  /** The start of its middle line. */
  x: number;
  y: number;
  z: number;
  /** Unit vector along it. */
  ux: number;
  uz: number;
  length: number;
  /** Metres up per metre along. */
  slope: number;
  halfWidth: number;
  /** Past its start and its end it falls by this much per metre, as the steepest road that goes down from there. */
  fallStart: number;
  fallEnd: number;
}

/** What a slab's top follows: heights are absolute. */
export interface SlabSurface {
  roads: readonly SlabRoad[];
}

/** Metres down per metre beside a road: gentle, as a car may cross it head on. */
export const SLAB_SIDE_FALL = 0.07;

const gradient = { x: 0, z: 0 };

/** The height of the slab at (x, z), and the way it climbs there written to `out`. */
export function slabHeightAt(surface: Readonly<SlabSurface>, x: number, z: number, out: { x: number; z: number } = gradient): number {
  let best = -Infinity;
  out.x = 0;
  out.z = 0;
  const { roads } = surface;
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    const px = x - r.x;
    const pz = z - r.z;
    const along = px * r.ux + pz * r.uz;
    const on = along < 0 ? 0 : along > r.length ? r.length : along;
    const past = along - on;
    const fall = past < 0 ? r.fallStart : r.fallEnd;
    // From the nearest point of its middle line.
    const dx = px - r.ux * on;
    const dz = pz - r.uz * on;
    const away = Math.sqrt(dx * dx + dz * dz);
    const beside = away - r.halfWidth;
    const y = r.y + r.slope * on - fall * Math.abs(past) - (beside > 0 ? beside * SLAB_SIDE_FALL : 0);
    if (y <= best) continue;
    best = y;
    const lengthways = past === 0 ? r.slope : past < 0 ? fall : -fall;
    const sideways = beside > 0 ? SLAB_SIDE_FALL / away : 0;
    out.x = r.ux * lengthways - dx * sideways;
    out.z = r.uz * lengthways - dz * sideways;
  }
  return best;
}

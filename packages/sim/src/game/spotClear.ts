import { clamp } from '../engine/math';
import { boxLocalPoint, type StaticCollider } from '../engine/physics';
import type { CitySim } from './citySim';

const local = { x: 0, z: 0 };

/** Whether a spot is clear of anything solid as high as a car. */
export function isSpotClear(city: CitySim, x: number, y: number, z: number, clearanceM: number, scratch: StaticCollider[]): boolean {
  if (!city.spatialGrid) return true;
  scratch.length = 0;
  for (const c of city.spatialGrid.queryRadius(x, z, clearanceM + 1.4, scratch)) {
    if (c.kind !== 'box' || c.max.y <= y - 0.3 || c.min.y >= y + 1.8) continue;
    const pt = c.turn ? boxLocalPoint(c.turn, x, z, local) : { x, z };
    const dx = pt.x - clamp(pt.x, c.min.x, c.max.x);
    const dz = pt.z - clamp(pt.z, c.min.z, c.max.z);
    if (dx * dx + dz * dz < clearanceM * clearanceM) return false;
  }
  return true;
}

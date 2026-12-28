import { type Vec3, vec3 } from '@metro/sim/engine/math';
import { raycastWorld, type StaticCollider } from '@metro/sim/engine/physics';
import { hidesCar } from '@metro/sim/ecs/police/policeSightSystem';
import type { CitySim } from '@metro/sim/game/citySim';

/** A camera keeps this far off a wall, m. */
const OFF_WALL_M = 0.8;

const dir = vec3.create();
const solid: StaticCollider[] = [];

/** How much of the way from one point to another is free of walls, 0..1. Rails and posts are nothing to a camera. */
export function clearShare(city: Pick<CitySim, 'spatialGrid'>, from: Readonly<Vec3>, to: Readonly<Vec3>): number {
  vec3.set(dir, to.x - from.x, to.y - from.y, to.z - from.z);
  const dist = Math.hypot(dir.x, dir.y, dir.z);
  if (dist < 0.01) return 1;
  vec3.scale(dir, dir, 1 / dist);
  solid.length = 0;
  for (const c of city.spatialGrid.queryRadius((from.x + to.x) / 2, (from.z + to.z) / 2, dist / 2 + 2, [])) if (hidesCar(c)) solid.push(c);
  const hit = raycastWorld(from, dir, dist + OFF_WALL_M, solid);
  return hit ? Math.min(1, Math.max(0, (hit.distance - OFF_WALL_M) / dist)) : 1;
}

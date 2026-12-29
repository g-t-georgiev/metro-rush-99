import { vec3, Vec3 } from '../../engine/math';
import { raycastWorld, StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';

/** Anything thinner than this both ways, m, is a post: it hides nobody. */
const POST_M = 1.2;

/** A car behind a guard rail or a lamp post is still in plain sight. */
export function hidesCar(c: StaticCollider): boolean {
  return c.kind !== 'box' || (!c.barrier && Math.max(c.max.x - c.min.x, c.max.z - c.min.z) > POST_M);
}

/** Looks along a line for anything solid; its lists are reused, so looking allocates little. */
export class SightLine {
  private readonly from = vec3.create();
  private readonly way = vec3.create();
  private readonly near: StaticCollider[] = [];
  private readonly solid: StaticCollider[] = [];

  /** Whether nothing that hides a car stands between two points, both `eyeM` above the ones given. */
  public clear(city: Pick<CitySim, 'spatialGrid'>, a: Readonly<Vec3>, b: Readonly<Vec3>, eyeM: number): boolean {
    vec3.set(this.from, a.x, a.y + eyeM, a.z);
    vec3.set(this.way, b.x - a.x, b.y - a.y, b.z - a.z);
    const dist = Math.hypot(this.way.x, this.way.y, this.way.z);
    if (dist < 1) return true;
    vec3.scale(this.way, this.way, 1 / dist);
    const cols = city.spatialGrid.queryRadius((a.x + b.x) / 2, (a.z + b.z) / 2, dist / 2 + 2, this.near);
    this.solid.length = 0;
    for (const c of cols) if (hidesCar(c)) this.solid.push(c);
    return raycastWorld(this.from, this.way, dist, this.solid) === null;
  }
}

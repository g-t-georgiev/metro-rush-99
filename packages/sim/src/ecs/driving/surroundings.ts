import { flatLength } from '../../engine/math';
import type { AgentPhysicsBody } from '../../engine/physics';
import { isInCarsWay, type Post } from '../../engine/posts';
import type { CitySim } from '../../game/citySim';
import type { TrafficObstacle } from '../../game/trafficRules';

/** Cars further apart in height than this are on different roads, m. */
const LEVEL_M = 2.5;
/** A driver about to set off looks as far as one this fast, m/s. */
const SETS_OFF_MS = 3;
/** One that drives across covers this much more ground, seen along and beside the way together. */
const CROSSING = 1.5;
/** Room for two long vehicles and for going round them, m. */
const ROOM_M = 32;

/** One driver's look at the cars it could have to do with in the next `lookSec` seconds. */
interface Look {
  step: number;
  x: number;
  z: number;
  lookSec: number;
  readonly cars: TrafficObstacle[];
}

/**
 * What drivers see around them, looked at once a step for each: every part of a
 * driver's mind is to decide from the same look. It tells what is there and
 * decides nothing. `begin` whenever the cars were looked up anew.
 */
export class SurroundingsReader {
  private readonly looks = new WeakMap<object, Look>();
  private step = 0;

  public begin(): void {
    this.step++;
  }

  /** The cars near enough to matter within `lookSec` to the driver of `body`, its own among them, in the order of `all`. */
  public carsFor(body: Readonly<AgentPhysicsBody>, all: readonly TrafficObstacle[], lookSec: number): readonly TrafficObstacle[] {
    const { position: { x, y, z }, velocity } = body;
    let look = this.looks.get(body);
    // One that was put somewhere else since then looks again.
    if (look && look.step === this.step && look.x === x && look.z === z && look.lookSec === lookSec) return look.cars;
    if (!look) this.looks.set(body, (look = { step: 0, x, z, lookSec, cars: [] }));
    [look.step, look.x, look.z, look.lookSec] = [this.step, x, z, lookSec];
    look.cars.length = 0;
    const ownMs = Math.max(SETS_OFF_MS, flatLength(velocity.x, velocity.z));
    for (const o of all) {
      if (Math.abs((o.y ?? y) - y) > LEVEL_M) continue;
      const reachM = (ownMs + (o.speedMs ?? 0) * CROSSING) * lookSec + ROOM_M;
      if (Math.abs(o.x - x) <= reachM && Math.abs(o.z - z) <= reachM) look.cars.push(o);
    }
    return look.cars;
  }
}

/** Adds the lamp posts and traffic lights about (x, z) that a car at height `y` would hit to `out`. */
export function addPostsNear({ spatialGrid }: Pick<CitySim, 'spatialGrid'>, x: number, y: number, z: number, reachM: number, out: Pick<Post[], 'push'>): void {
  for (const post of spatialGrid.postsNear(x, z, reachM)) if (isInCarsWay(post, y)) out.push(post);
}

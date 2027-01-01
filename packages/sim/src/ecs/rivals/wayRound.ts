import { flatLength } from '../../engine/math';
import type { CitySim } from '../../game/citySim';
import { RACER_TUNING } from '../../game/content/racerTuning';
import type { DynamicObstacle } from '../../sim/overtakeAvoidance';
import type { TrafficObstacle } from '../../game/trafficRules';
import { CarPasser, type WayPast } from '../carPasser';
import type { KinematicBodyComponent, RivalBrainComponent } from '../components';

const { standing: STANDING } = RACER_TUNING;
const CAR_LENGTH_M = 5;

/**
 * Gets a rival round a car that stands on its line, the player's too: past it
 * where there is room, braking where there is none yet (`keepStandoff` backs off once nose to nose). Cars that race on are `evaluateRibbonOvertake`'s to pass.
 */
export class RivalWayRound {
  private readonly passer = new CarPasser();
  private readonly standing: TrafficObstacle[] = [];
  private readonly pool: TrafficObstacle[] = [];

  public begin(): void {
    this.standing.length = 0;
  }

  /** Notes a car that stands or creeps this step, and says whether it does. */
  public mind(c: Readonly<DynamicObstacle & { halfLength: number; halfWidth: number }>): boolean {
    const speedMs = flatLength(c.vx, c.vz);
    if (speedMs > STANDING.belowMs) return false;
    const o = (this.pool[this.standing.length] ??= { x: 0, z: 0, headingRad: 0 });
    Object.assign(o, { x: c.x, y: c.y, z: c.z, headingRad: c.headingRad, speedMs, halfLength: c.halfLength, halfWidth: c.halfWidth });
    this.standing.push(o);
    return true;
  }

  /** Those that stand. */
  public get cars(): readonly Readonly<TrafficObstacle>[] {
    return this.standing;
  }

  /** Where to drive on the way to `aim`; null when nothing stands in the way. */
  public past(city: CitySim, r: RivalBrainComponent, kin: KinematicBodyComponent, aim: Readonly<{ x: number; z: number }>): WayPast | null {
    const { body } = kin;
    // Without a car there it keeps to its line: that one is clear of the lamp posts the passer minds.
    const { x, z } = body.position;
    const reachM = (body.halfLength ?? 2.2) + Math.max(STANDING.pass.lookMinM, flatLength(body.velocity.x, body.velocity.z) * STANDING.pass.lookSec) + CAR_LENGTH_M;
    if (!this.standing.some((o) => flatLength(o.x - x, o.z - z) < reachM)) {
      r.passM = 0;
      return null;
    }
    const way = this.passer.past(city, body, aim, this.standing, STANDING.pass, r.passM);
    r.passM = way.offsetM;
    return way.offsetM === 0 && way.limitMs === Infinity ? null : way;
  }
}

import type { AgentPhysicsBody } from '../../engine/physics';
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
 * where there is room, braking where there is none yet, and, once nose to nose,
 * back a little first. Cars that race on are `evaluateRibbonOvertake`'s to pass.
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
    const speedMs = Math.hypot(c.vx, c.vz);
    if (speedMs > STANDING.belowMs) return false;
    const o = (this.pool[this.standing.length] ??= { x: 0, z: 0, headingRad: 0 });
    Object.assign(o, { x: c.x, y: c.y, z: c.z, headingRad: c.headingRad, speedMs, halfLength: c.halfLength, halfWidth: c.halfWidth });
    this.standing.push(o);
    return true;
  }

  /** Where to drive on the way to `aim`; null when nothing stands in the way. */
  public past(city: CitySim, r: RivalBrainComponent, kin: KinematicBodyComponent, aim: Readonly<{ x: number; z: number }>, dt: number): WayPast | null {
    const { body } = kin;
    // Without a car there it keeps to its line: that one is clear of the lamp posts the passer minds.
    const { x, z } = body.position;
    const reachM = (body.halfLength ?? 2.2) + Math.max(STANDING.pass.lookMinM, Math.hypot(body.velocity.x, body.velocity.z) * STANDING.pass.lookSec) + CAR_LENGTH_M;
    if (!this.standing.some((o) => Math.hypot(o.x - x, o.z - z) < reachM)) {
      r.passM = r.heldUpSec = 0;
      return null;
    }
    const way = this.passer.past(city, body, aim, this.standing, STANDING.pass, r.passM);
    r.passM = way.offsetM;
    if (kin.reverseSec > 0) return way;
    r.heldUpSec = this.isNoseTo(body) ? r.heldUpSec + dt : 0;
    if (r.heldUpSec >= STANDING.backAfterSec) {
      r.heldUpSec = 0;
      kin.reverseSec = STANDING.backSec;
    }
    return way.offsetM === 0 && way.limitMs === Infinity ? null : way;
  }

  /** Whether a standing car is right up against its nose, and it gets nowhere. */
  private isNoseTo(body: Readonly<AgentPhysicsBody>): boolean {
    if (Math.hypot(body.velocity.x, body.velocity.z) > STANDING.belowMs) return false;
    const fx = -Math.sin(body.headingRad);
    const fz = -Math.cos(body.headingRad);
    return this.standing.some((o) => {
      const dx = o.x - body.position.x;
      const dz = o.z - body.position.z;
      const along = dx * fx + dz * fz;
      if (along <= 0.5 || Math.abs((o.y ?? 0) - body.position.y) > 2) return false;
      const turned = Math.abs(Math.cos(o.headingRad - body.headingRad));
      const length = turned * (o.halfLength ?? 2.2) + (1 - turned) * (o.halfWidth ?? 1);
      const width = turned * (o.halfWidth ?? 1) + (1 - turned) * (o.halfLength ?? 2.2);
      return along - length - (body.halfLength ?? 2.2) < STANDING.noseM && Math.abs(dz * fx - dx * fz) < width + (body.halfWidth ?? 1);
    });
  }
}

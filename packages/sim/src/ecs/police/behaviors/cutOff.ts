import { flatLength } from '../../../engine/math';
import type { PoliceDriving } from '../policeDriving';
import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** To the junction where it is to cut the player off (InterceptDesk), and there it stands in their way. */
export class CutOff implements PoliceBehavior {
  public readonly name = 'cut-off';
  constructor(private readonly state: PoliceState, private readonly driving: PoliceDriving) {}

  public drive({ city, brain: p, kin, body, chaseMs, cornerAccel, steer, dt }: CopTurn): boolean {
    if (p.cutNode < 0) return false;
    const { bust: { brakeMs2, creepMs }, intercept: { reachedM } } = this.state.tuning;
    const leftM = flatLength(p.cutX - body.position.x, p.cutZ - body.position.z) - reachedM;
    if (leftM <= 0 || p.cutSec > 0) {
      p.cutSec += dt;
      steer.stop();
      steer.hold = true;
      return true;
    }
    const wp = this.driving.chaseWaypoint(city, p, kin, p.cutX, p.cutY, p.cutZ, dt, this.state.rules.chase);
    steer.seek(wp.x, wp.z, Math.min(chaseMs, this.driving.limitMs, creepMs + Math.sqrt(2 * brakeMs2 * leftM)), 3.6, cornerAccel);
    return true;
  }
}

import { flankInterceptPoint } from '../../../game/policeTactics';
import { crossesWater } from '../../aiSystems';
import type { PoliceDriving } from '../policeDriving';
import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** After the player by the quickest way, and those on the flanks to a place beside and ahead of them, one on either side. */
export class Pursue implements PoliceBehavior {
  public readonly name = 'pursue';
  private flanks = 0;

  constructor(private readonly state: PoliceState, private readonly driving: PoliceDriving) {}

  public begin(): void {
    this.flanks = 0;
  }

  public drive({ city, brain: p, kin, body, chaseMs, toPlayerM, cornerAccel, steer, dt }: CopTurn): boolean {
    const { state: s } = this;
    const { chase } = s.tuning;
    const { position, velocity } = s.step.player;
    let goalX = position.x + velocity.x * 0.4;
    let goalZ = position.z + velocity.z * 0.4;
    if (p.role === 'flanker' && s.heatLevel >= chase.flank.minHeat && toPlayerM > chase.ramRangeM * 0.7) {
      const side: 1 | -1 = this.flanks++ % 2 === 0 ? 1 : -1;
      const flank = flankInterceptPoint(position.x, position.z, velocity.x, velocity.z, side, s.heatLevel, chase.flank);
      if (!crossesWater(city, body.position.x, body.position.z, flank.x, flank.z)) {
        goalX = flank.x;
        goalZ = flank.z;
      }
    }
    const wp = this.driving.chaseWaypoint(city, p, kin, goalX, position.y, goalZ, dt, s.rules.chase);
    steer.seek(wp.x, wp.z, Math.min(chaseMs, this.driving.limitMs), 3.6, cornerAccel);
    return true;
  }
}

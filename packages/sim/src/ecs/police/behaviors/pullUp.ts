import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** Up to a stopped car, braking for it: at full tilt the cop would fly past and have to come round again. */
export class PullUp implements PoliceBehavior {
  public readonly name = 'pull-up';
  constructor(private readonly state: PoliceState) {}

  public drive({ straight, roomM, steer, cornerAccel }: CopTurn): boolean {
    const { state: s } = this;
    if (!s.playerStands || !straight || !s.step.felt) return false;
    const { position } = s.step.player;
    const { creepMs, brakeMs2 } = s.tuning.bust;
    steer.seek(position.x, position.z, creepMs + Math.sqrt(2 * brakeMs2 * Math.max(0, roomM)), 3.2, cornerAccel);
    return true;
  }
}

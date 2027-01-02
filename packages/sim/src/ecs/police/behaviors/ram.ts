import { crossesWater } from '../../aiSystems';
import type { PoliceState } from '../policeState';
import type { CopTurn, PoliceBehavior } from './behavior';

/** Right behind the player: the first of them lunges, and whoever has just rammed them eases off and stays on their tail. */
export class Ram implements PoliceBehavior {
  public readonly name = 'ram';
  constructor(private readonly state: PoliceState) {}

  public drive({ city, brain: p, body, baseMs, chaseMs, straight, toPlayerM, cornerAccel, steer }: CopTurn): boolean {
    const { state: s } = this;
    const { chase } = s.tuning;
    const { position, velocity } = s.step.player;
    // Straight at the player across pavement and grass is fine; across the river is not.
    const ramX = position.x + velocity.x * 0.12;
    const ramZ = position.z + velocity.z * 0.12;
    if (!straight || toPlayerM >= chase.ramRangeM || crossesWater(city, body.position.x, body.position.z, ramX, ramZ)) return false;
    if (p.ramCooldown > 0 || s.noPinSec > 0) {
      steer.seek(position.x + velocity.x * 0.4, position.z + velocity.z * 0.4, chaseMs * chase.ramRestFactor, 3.0, cornerAccel);
      return true;
    }
    if (p.role !== 'primary') return false;
    steer.seek(ramX, ramZ, baseMs * chase.lungeFactor, 4.6, cornerAccel);
    steer.contact = 'wanted';
    return true;
  }
}

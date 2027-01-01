import { ECSWorld, System } from '@metro/shared';
import type { PoliceControlRoom } from './policeControlRoom';
import type { PoliceState } from './policeState';

/** Reports to the control room when nobody has seen the player for a moment, and how that ends. */
export class PoliceReportSystem extends System {
  public readonly name = 'PoliceReportSystem';
  private lost = false;

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {
    super();
  }

  public update(world: ECSWorld): void {
    const { state: s } = this;
    const lost = s.searching && (this.lost || s.hiddenSec >= s.tuning.radio.lostSec);
    if (lost === this.lost) return;
    this.lost = lost;
    const { position } = s.step.player;
    if (!lost && s.anyChasing) this.control.report(world, 'found', position);
    else this.control.report(world, lost ? 'lost' : 'gave-up', { x: s.seenX, y: s.seenY, z: s.seenZ });
  }
}

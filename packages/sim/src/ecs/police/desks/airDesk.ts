import type { ECSWorld } from '@metro/shared';
import { flatLength } from '../../../engine/math';
import type { HelicopterComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import type { PoliceState } from '../policeState';

/** Decides when the helicopter comes, when it has to look for the player and when it goes home. `PoliceHelicopterSystem` flies it. */
export class AirDesk {
  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  public isWanted(): boolean {
    const { state: s } = this;
    return s.heatLevel >= s.tuning.helicopter.minHeat && s.step.felt && this.isAllowed();
  }

  /** What one that is out does next, from what it sees. */
  public review(world: ECSWorld, h: HelicopterComponent, dt: number): void {
    const { state: s } = this;
    const n = s.tuning.helicopter;
    if (h.phase === 'leaving') {
      const { x, z } = s.step.player.position;
      if (flatLength(x - h.x, z - h.z) > n.fromM) {
        h.phase = 'away';
        h.restSec = n.restSec;
      }
      return;
    }
    if (h.phase !== 'coming') h.overSec += dt;
    if (!this.isAllowed()) {
      this.sendHome(h);
    } else if (h.overSec > n.staySec) {
      this.sendHome(h);
      this.control.report(world, 'air-home', h);
    } else if (h.sees) {
      h.phase = 'over';
    } else if (h.phase === 'over' && h.unseenSec > n.loseSec) {
      h.phase = 'searching';
      h.searchSec = 0;
      this.control.report(world, 'air-lost', { x: s.seenX, y: s.seenY, z: s.seenZ });
    } else if (h.phase === 'searching' && (h.searchSec += dt) > n.searchSec) {
      this.sendHome(h);
    }
  }

  /** Whether the chase still is one for a helicopter; events with rules of their own have none. */
  private isAllowed(): boolean {
    const { step, anyChasing, arresting } = this.state;
    return anyChasing && !arresting && !step.immune && !step.escape && !step.hunt;
  }

  private sendHome(h: HelicopterComponent): void {
    h.phase = 'leaving';
    h.sees = false;
  }
}

import { ECSWorld, System, SystemContext } from '@metro/shared';
import { KinematicBodyComponent } from '../components';
import { PoliceSpottedEvent } from '../events';
import { PoliceState } from './policeState';

/**
 * Tells of the moment a chase begins, once per chase, and which cop began it.
 * Not in an escape, where they are after the player from the start.
 */
export class PoliceSpottedSystem extends System {
  public readonly name = 'PoliceSpottedSystem';

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const chased = s.chaseCandidates.length > 0;
    if (!chased) {
      s.spotted = false;
      s.spottedRestSec = Math.max(0, s.spottedRestSec - ctx.dt);
      return;
    }
    if (s.spotted) return;
    s.spotted = true;
    // Soon after the last one it is the same chase going on.
    const news = s.spottedRestSec <= 0 && !s.step.escape;
    s.spottedRestSec = s.tuning.radio.spottedAgainSec;
    if (!news) return;
    const { id } = s.chaseCandidates.reduce((a, b) => (b.dist < a.dist ? b : a));
    const { x, y, z } = world.requireComponent(id, KinematicBodyComponent).body.position;
    world.events.send(PoliceSpottedEvent, new PoliceSpottedEvent(id, x, y, z));
  }
}

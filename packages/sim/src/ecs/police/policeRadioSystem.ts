import { ECSWorld, System, SystemContext } from '@metro/shared';
import { PoliceRadioEvent } from '../events';
import { PoliceState } from './policeState';

/**
 * What the police say over the radio, for the player to react to: a car is
 * sent, a special one comes, a roadblock stands, nobody sees the player any more. One line a step at
 * most, the one that matters most, and cars being sent only every so often.
 */
export class PoliceRadioSystem extends System {
  public readonly name = 'PoliceRadioSystem';
  private waitSec = 0;
  private saidLost = false;

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { radio } = s.tuning;
    this.waitSec = Math.max(0, this.waitSec - ctx.dt);
    if (!s.searching) this.saidLost = false;
    let say = s.calls.find((c) => c.kind === 'block' || c.kind === 'block-known') ?? s.calls.find((c) => c.kind === 'special');
    if (!say && s.searching && !this.saidLost && s.hiddenSec >= radio.lostSec) {
      this.saidLost = true;
      say = { kind: 'lost', x: s.seenX, z: s.seenZ };
    }
    if (!say && this.waitSec <= 0) say = s.calls[0];
    s.calls.length = 0;
    if (!say) return;
    this.waitSec = radio.againSec;
    world.events.send(PoliceRadioEvent, new PoliceRadioEvent(say.kind, say.x, say.z));
  }
}

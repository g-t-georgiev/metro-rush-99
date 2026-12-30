import { ECSWorld, System, SystemContext } from '@metro/shared';
import { PoliceOrderEvent, PoliceRadioEvent, type PoliceRadioKind } from '../events';
import type { PoliceControlRoom, PoliceNews } from './policeControlRoom';
import type { PoliceState } from './policeState';

/** What is said at once, the most important first; the rest waits its turn. */
const FIRST = ['air', 'block', 'block-known', 'air-lost', 'air-home', 'special'] as const;

interface Call {
  kind: PoliceRadioKind;
  x: number;
  z: number;
}

/** What is said of an order or a report; null for what is kept quiet. */
function callOf(news: PoliceNews): Call | null {
  if (news instanceof PoliceOrderEvent) {
    const { why, at, to } = news;
    if (why === 'called' || why === 'brought') return { kind: 'sent', x: at.x, z: at.z };
    if (why === 'special') return { kind: 'special', x: at.x, z: at.z };
    return (why === 'block' || why === 'block-known') && to ? { kind: why, x: to.x, z: to.z } : null;
  }
  const { kind, at } = news;
  return kind === 'hit' || kind === 'wrecked' || kind === 'found' || kind === 'gave-up' ? null : { kind, x: at.x, z: at.z };
}

/**
 * What the police say over the radio, for the player to react to: a car is
 * sent, a special one comes, a roadblock stands, nobody sees the player any more. One line a step at
 * most, the one that matters most, and cars being sent only every so often.
 * It is made from the control room's orders and reports alone.
 */
export class PoliceRadioSystem extends System {
  public readonly name = 'PoliceRadioSystem';
  private waitSec = 0;
  /** That they lost the player, until there is a moment to say it. */
  private lost: Call | null = null;

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { radio } = this.state.tuning;
    this.waitSec = Math.max(0, this.waitSec - ctx.dt);
    const calls: Call[] = [];
    for (const news of this.control.takeNews()) {
      const call = callOf(news);
      if (call?.kind === 'lost') this.lost = call;
      else if (call) calls.push(call);
      else if (news.kind === 'found' || news.kind === 'gave-up') this.lost = null;
    }
    let say = FIRST.map((kind) => calls.find((c) => c.kind === kind)).find((c) => c !== undefined);
    if (!say && this.lost) {
      say = this.lost;
      this.lost = null;
    }
    if (!say && this.waitSec <= 0) say = calls[0];
    if (!say) return;
    this.waitSec = radio.againSec;
    world.events.send(PoliceRadioEvent, new PoliceRadioEvent(say.kind, say.x, say.z));
  }
}

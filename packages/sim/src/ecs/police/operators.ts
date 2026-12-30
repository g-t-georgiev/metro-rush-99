import { atHeat, createRng } from '@metro/content';
import type { ECSWorld } from '@metro/shared';
import { ActiveComponent, PoliceBrainComponent } from '../components';
import type { PoliceControlRoom } from './policeControlRoom';
import type { PoliceState } from './policeState';

/** What an operator is needed for: one more car for the chase, a special one, or a roadblock. */
export type OperatorCall = 'car' | 'special' | 'block';

/** Whoever has not asked again for this long no longer needs one, s. */
const GIVES_UP_SEC = 2.5;
/** Who had to wait and has to look for a place first asks again after this long, s. */
export const ASK_AGAIN_SEC = 0.5;

/**
 * The operators of the control room (`operators` in the police tuning). A chase begins with one or two; while a call waits one more comes from
 * time to time, up to the most for this chase. Each sees to one call at a time (`callSec`) and leads so many cars (`unitsEach`): with as many out
 * as all of them together can lead, the next is sent only once one is wrecked or has given up. Calls that wait go in turn, but a big one does not
 * hold up a smaller one that fits. Whoever joins the chase on their own, as they see the player, is led too and never turned away.
 */
export class Operators {
  public readonly name = 'PoliceOperators';
  /** For each who is on a call, the seconds left on it. */
  private busy: number[] = [];
  /** The calls that wait, the longest first, how many cars each needs, and how long ago it last asked. */
  private queue: { call: OperatorCall; units: number; askedSec: number }[] = [];
  /** How many cars are out after the player. */
  private led = 0;
  private toldFull = false;
  /** Of its own, so that it changes nothing else that is drawn. */
  private readonly random = createRng(1);

  constructor(private readonly state: PoliceState, private readonly control: Pick<PoliceControlRoom, 'report'>) {}

  /** How many see to this chase; none without one. */
  public get atDesk(): number {
    return this.state.operators;
  }

  public get waiting(): readonly OperatorCall[] {
    return this.queue.map((q) => q.call);
  }

  public update(world: ECSWorld, { dt }: { dt: number }): void {
    const { state: s } = this;
    this.busy = this.busy.map((sec) => sec - dt).filter((sec) => sec > 0);
    for (const q of this.queue) q.askedSec += dt;
    this.queue = this.queue.filter((q) => q.askedSec <= GIVES_UP_SEC);
    this.led = s.step.cops.filter((id) => {
      const p = world.requireComponent(id, PoliceBrainComponent);
      return (p.chasing || p.roadblock) && !p.wrecked && world.requireComponent(id, ActiveComponent).active;
    }).length;
    if (!s.anyChasing) {
      s.operators = 0;
      this.toldFull = false;
      return;
    }
    this.begin();
    if (this.queue.length === 0) return;
    const most = this.drawn('most');
    s.operatorsMoreSec -= dt;
    if (s.operators < most && s.operatorsMoreSec <= 0) {
      s.operators++;
      s.operatorsMoreSec = s.tuning.operators.moreEverySec;
      this.report(world, 'operator');
    } else if (s.operators >= most && !this.toldFull && this.queue.every((q) => !this.canLead(q.units))) {
      this.toldFull = true;
      this.report(world, 'full');
    }
  }

  /** Has an operator see to a call for `units` more cars. False while it has to wait: ask again, it keeps its turn. */
  public take(call: OperatorCall, units = 1): boolean {
    this.begin();
    const next = this.queue.find((q) => this.canLead(q.units));
    if (this.busy.length < this.state.operators && this.canLead(units) && (!next || next.call === call)) {
      this.queue = this.queue.filter((q) => q.call !== call);
      this.busy.push(this.state.tuning.operators.callSec);
      this.led += units;
      return true;
    }
    const mine = this.queue.find((q) => q.call === call);
    if (mine) Object.assign(mine, { units, askedSec: 0 });
    else this.queue.push({ call, units, askedSec: 0 });
    return false;
  }

  /** Those who are there from the start of a chase; more of them as it gets hotter, if the numbers say so. */
  private begin(): void {
    const { state: s } = this;
    if (s.operators === 0) {
      s.operatorsDrawn = this.random();
      s.operatorsMoreSec = s.tuning.operators.moreEverySec;
    }
    // How many cars an escape has is up to its mission, and so everybody is there.
    s.operators = Math.max(s.operators, s.step.escape ? this.drawn('most') : Math.min(this.drawn('start'), this.drawn('most')));
  }

  private canLead(units: number): boolean {
    const { state: s } = this;
    return units === 0 || s.step.escape !== null || this.led + units <= s.operators * s.tuning.operators.unitsEach;
  }

  private drawn(which: 'start' | 'most'): number {
    const { state: s } = this;
    const [least, most] = atHeat(s.tuning.operators[which], s.heatLevel);
    return least + Math.floor(s.operatorsDrawn * (most - least + 1));
  }

  private report(world: ECSWorld, kind: 'operator' | 'full'): void {
    const { seenX: x, seenY: y, seenZ: z } = this.state;
    this.control.report(world, kind, { x, y, z });
  }
}

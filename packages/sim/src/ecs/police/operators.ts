import { atHeat } from '@metro/content';
import type { PoliceState } from './policeState';

/** What an operator is needed for: one more car for the chase, a special one, or a roadblock. */
export type OperatorCall = 'car' | 'special' | 'block';

/** Whoever has not asked again for this long no longer needs one, s. */
const GIVES_UP_SEC = 2.5;

/**
 * The operators of the control room: each handles one call at a time (`callSec`). One comes to the desk when a call needs one and leaves after
 * it, up to as many as the difficulty and the heat allow (`operators` in the police tuning). With all of them busy a call waits its turn, first
 * come first served, and so help arrives later.
 */
export class Operators {
  /** For each at a desk, the seconds left on their call. */
  private busy: number[] = [];
  /** The calls that wait, the longest first, and how long ago each last asked. */
  private queue: { call: OperatorCall; askedSec: number }[] = [];

  constructor(private readonly state: PoliceState) {}

  /** How many are on a call. */
  public get atDesk(): number {
    return this.busy.length;
  }

  public get waiting(): readonly OperatorCall[] {
    return this.queue.map((q) => q.call);
  }

  public update({ dt }: { dt: number }): void {
    this.busy = this.busy.map((sec) => sec - dt).filter((sec) => sec > 0);
    for (const q of this.queue) q.askedSec += dt;
    this.queue = this.queue.filter((q) => q.askedSec <= GIVES_UP_SEC);
  }

  /** Has an operator see to a call. False while it has to wait: ask again, it keeps its turn. */
  public take(call: OperatorCall): boolean {
    const { operators } = this.state.tuning;
    const free = this.busy.length < atHeat(operators.most, Math.max(1, this.state.heatLevel));
    const first = this.queue[0];
    if (free && (!first || first.call === call)) {
      this.queue.shift();
      this.busy.push(operators.callSec);
      return true;
    }
    const mine = this.queue.find((q) => q.call === call);
    if (mine) mine.askedSec = 0;
    else this.queue.push({ call, askedSec: 0 });
    return false;
  }
}

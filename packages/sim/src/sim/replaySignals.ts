import type { CityRoadGraph } from '../game/cityBake';
import { lastCallAt, type SignalCall, type SignalPlan } from '../game/trafficRules';

/*
 * The traffic lights in a replay. They follow from the clock and from the
 * calls for green, so a recording holds what the clock said at its start and
 * each crossing's calls.
 */

/** From this moment of the replay on a crossing went by this call, or by its plan alone. */
export interface ReplaySignalKey {
  timeSec: number;
  /** Its times are on the game's clock. */
  call: Pick<SignalCall, 'fromSec' | 'untilSec' | 'runs'> | null;
}

export interface ReplaySignals {
  /** The game's clock at the start of the replay, s. */
  startSec: number;
  /** By the place of the crossing in `crossingPlans`: the same in every game of that city. */
  calls: ReadonlyMap<number, readonly ReplaySignalKey[]>;
}

/** The plans of a city's crossings, always in the same order. */
export const crossingPlans = ({ nodes }: Readonly<CityRoadGraph>): SignalPlan[] => [...new Set(nodes.flatMap((n) => n.signals ?? []))];

/** Collects the calls of all crossings while a drive is recorded. */
export class ReplaySignalNotes {
  public readonly calls = new Map<number, ReplaySignalKey[]>();
  private readonly last: (SignalCall | undefined)[] = [];

  public clear(): void {
    this.calls.clear();
    this.last.length = 0;
  }

  /** What the lights go by at `clockSec`; a crossing that goes on as before costs nothing. */
  public note(timeSec: number, plans: readonly Readonly<SignalPlan>[], clockSec: number): void {
    for (let i = 0; i < plans.length; i++) {
      const call = plans[i].call && lastCallAt(plans[i], clockSec);
      if (call === this.last[i]) continue;
      this.last[i] = call;
      let keys = this.calls.get(i);
      if (!keys) this.calls.set(i, (keys = []));
      keys.push({ timeSec, call: call ? { fromSec: call.fromSec, untilSec: call.untilSec, runs: call.runs } : null });
    }
  }
}

/** Has a city's lights show those of a replay, and gives them back what they had after it. */
export class ReplaySignalShow {
  private before: { plan: SignalPlan; call: SignalCall | undefined }[] = [];
  private shown: { plan: SignalPlan; keys: readonly ReplaySignalKey[] }[] = [];

  /** Without `calls` all lights follow their plans. */
  public begin(plans: readonly SignalPlan[], calls?: ReplaySignals['calls']): void {
    this.before = plans.map((plan) => ({ plan, call: plan.call }));
    for (const plan of plans) delete plan.call;
    this.shown = [...(calls ?? [])].flatMap(([i, keys]) => {
      const plan = plans[i];
      // One that names a phase this crossing does not have is from another layout.
      return plan && keys.every(({ call }) => !call || call.runs.every((r) => r.phase < plan.clearSec.length)) ? [{ plan, keys }] : [];
    });
  }

  public show(timeSec: number): void {
    for (const { plan, keys } of this.shown) {
      let i = keys.length - 1;
      while (i >= 0 && keys[i].timeSec > timeSec) i--;
      const call = keys[i]?.call;
      if (call) plan.call = call;
      else delete plan.call;
    }
  }

  public end(): void {
    for (const { plan, call } of this.before) {
      if (call) plan.call = call;
      else delete plan.call;
    }
    this.before = [];
    this.shown = [];
  }
}

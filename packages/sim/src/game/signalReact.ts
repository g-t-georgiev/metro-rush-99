import { STREET_RULES } from './content/streetRules';
import type { RoadDemand } from './signalDemand';
import { longestRed, turnsRound, withGreenNow } from './signalPlans';
import { callAt, SIGNAL_AMBER_SEC, type SignalPlan, type SignalSlot } from './trafficRules';

/*
 * When a crossing leaves its plan for a moment: for cars that wait while
 * nobody comes the other way, and for those on a call. Both only choose the
 * road and the time; `withGreenNow` makes the change safe.
 */

const { react: REACT, onCall: ON_CALL, plan: RULES } = STREET_RULES.signals;

export type Demand = ReadonlyMap<number, RoadDemand>;
/** Whether somebody is on foot in front of the cars of this phase. */
export type OnFoot = (phase: number) => boolean;

/** The turn that runs and those to come; null while the lights are changing, or where all roads go together anyway. */
function running(plan: Readonly<SignalPlan>, t: number): { now: SignalSlot; next: SignalSlot[] } | null {
  if (plan.clearSec.length < 2) return null;
  const turns = turnsRound(plan, t);
  const begun = turns.filter((r) => r.at <= t).length;
  const now = turns[begun - 1];
  return now && t < now.at + now.greenSec ? { now, next: turns.slice(begun) } : null;
}

/**
 * The road that should have green now because a car waits there and nobody
 * comes the other way, or null. The order of the plan stays: only turns that
 * nobody waits for are left out, and none of a level's own plan.
 */
export function roadToServe(plan: Readonly<SignalPlan>, demand: Demand, t: number, onFoot: OnFoot): number | null {
  const turn = running(plan, t);
  if (!turn || callAt(plan, t)?.urgent) return null;
  const { now, next } = turn;
  if (t - now.at < (now.leastSec ?? RULES.minGreenSec)) return null;
  const roads = [...demand];
  if (roads.some(([key, d]) => plan.phaseOf[key] === now.phase && d.nextSec <= REACT.gapSec)) return null;
  for (const r of next) {
    if (r.at > t + plan.cycleSec) return null;
    if (r.phase === now.phase) continue;
    const waiting = roads.filter(([key, d]) => plan.phaseOf[key] === r.phase && d.waitSec > 0);
    if (waiting.length === 0) {
      if (plan.own) return null;
      continue;
    }
    const [key, { waitSec }] = waiting.reduce((a, b) => (b[1].waitSec > a[1].waitSec ? b : a));
    const savesSec = r.at - (t + SIGNAL_AMBER_SEC + plan.clearSec[now.phase][r.phase]);
    return waitSec >= REACT.waitSec && savesSec >= REACT.gainSec && !onFoot(r.phase) && nobodyWaitsLong(plan, key, t) ? key : null;
  }
  return null;
}

/** Whether every other road still gets its green in time if this one has it now. */
function nobodyWaitsLong(plan: Readonly<SignalPlan>, key: number, t: number): boolean {
  const after = turnsRound(withGreenNow(plan, key, t), t);
  return Object.entries(plan.phaseOf).every(([other, phase]) => {
    if (phase === plan.phaseOf[key]) return true;
    const mine = after.filter((r) => r.phase === phase);
    const last = mine.filter((r) => r.at <= t).pop();
    const next = mine.find((r) => r.at > t);
    return !last || !next || next.at - (last.at + last.greenSec + SIGNAL_AMBER_SEC) <= Math.max(RULES.maxRedSec, longestRed(plan, [Number(other)])) + 0.001;
  });
}

/** The road somebody on a call needs green on now, or null: it has it for long enough, or the lights are not free. */
export function roadToClear(plan: Readonly<SignalPlan>, demand: Demand, t: number, onFoot: OnFoot): number | null {
  const coming = [...demand].filter(([key, d]) => d.callSec <= ON_CALL.aheadSec && plan.phaseOf[key] !== undefined);
  if (coming.length === 0) return null;
  const [key, { callSec }] = coming.reduce((a, b) => (b[1].callSec < a[1].callSec ? b : a));
  const phase = plan.phaseOf[key];
  const turn = running(plan, t);
  if (!turn || onFoot(phase)) return null;
  const { now } = turn;
  if (now.phase === phase) return now.at + now.greenSec < t + callSec ? key : null;
  const call = callAt(plan, t);
  if (call?.urgent && t - call.fromSec < ON_CALL.holdSec) return null;
  return t - now.at >= ON_CALL.leastGreenSec ? key : null;
}

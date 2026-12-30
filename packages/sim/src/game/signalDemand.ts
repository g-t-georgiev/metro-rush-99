import { STREET_RULES } from './content/streetRules';
import type { SignalPlan } from './trafficRules';

/*
 * Who is coming to the lights of each crossing: what the loops in the asphalt
 * and the receivers on the masts tell a real one.
 */

const { react: REACT } = STREET_RULES.signals;
/** One that has just begun to roll is still taken to come at least this fast, m/s. */
const ROLLING_MS = 3;
/** A car this far over the line is through, m. */
const OVER_LINE_M = 1;

/** What is known of one road into a crossing. */
export interface RoadDemand {
  /** Seconds until the next car is at the stop line; Infinity when none comes. */
  nextSec: number;
  /** For how long a car has been standing at the line, 0 for none. */
  waitSec: number;
  /** Seconds until somebody on a call is there; Infinity when none comes. */
  callSec: number;
}

type Roads = Map<number, RoadDemand>;

/** Filled by whoever sees the cars, looked at every `checkSec`. */
export class SignalDemand {
  private seen = new Map<SignalPlan, Roads>();
  private before = new Map<SignalPlan, Roads>();

  /** A car on this road (`approachKey`), so far before the stop line. */
  public near(plan: SignalPlan, key: number, toStopM: number, speedMs: number): void {
    if (toStopM < -OVER_LINE_M) return;
    const road = this.roadOf(plan, key);
    road.nextSec = Math.min(road.nextSec, Math.max(0, toStopM) / Math.max(speedMs, ROLLING_MS));
    if (speedMs < REACT.standingMs && toStopM < REACT.queueM) road.waitSec = Math.max(road.waitSec, (this.before.get(plan)?.get(key)?.waitSec ?? 0) + REACT.checkSec);
  }

  /** Somebody on a call: an ambulance or a convoy would say it here, and so do the police if they are on call. */
  public onCall(plan: SignalPlan, key: number, toStopM: number, speedMs: number): void {
    if (toStopM < -OVER_LINE_M) return;
    const road = this.roadOf(plan, key);
    road.callSec = Math.min(road.callSec, Math.max(0, toStopM) / Math.max(speedMs, ROLLING_MS));
  }

  /** What was seen since the last look, by crossing. It holds until the next one. */
  public take(): ReadonlyMap<SignalPlan, ReadonlyMap<number, RoadDemand>> {
    this.before = this.seen;
    this.seen = new Map();
    return this.before;
  }

  /** Nothing of what was seen counts for now. */
  public drop(): void {
    this.seen.clear();
  }

  public clear(): void {
    this.seen.clear();
    this.before.clear();
  }

  private roadOf(plan: SignalPlan, key: number): RoadDemand {
    let roads = this.seen.get(plan);
    if (!roads) this.seen.set(plan, (roads = new Map()));
    let road = roads.get(key);
    if (!road) roads.set(key, (road = { nextSec: Infinity, waitSec: 0, callSec: Infinity }));
    return road;
  }
}

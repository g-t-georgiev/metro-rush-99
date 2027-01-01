import type { Vec3 } from '../../engine/math';
import type { CityRoadGraph } from '../cityBake';
import type { GateSplitHud, MissionDefinition } from '../missions';
import { runKey } from './stages';
import { MISSION_RULES } from '../content/missionRules';
import { firstGates } from '../openOrder';
import { advanceGates, courseDistance, forgetApproach, type GateProgress, gatesPassed, type GateTimes, newGateProgress, type RaceCourse, raceCourse, resetGateProgress, watchWrongWay } from '../raceGates';

/** The player moving further than this in a step was put there (a reset, a rewind), not driving. */
const JUMP_M = 6;
/** A gate's split stays on the HUD this long. */
const SPLIT_SHOWN_SEC = 4;

/** A finished run of a mission, by its `runKey`. */
export interface TimedRun extends GateTimes {
  id: string;
  timeSec: number;
}

/** Where best runs are kept from one session to the next. */
export interface BestRuns {
  recall(id: string): TimedRun | null;
  keep(run: TimedRun): void;
}

const gateSet = (gates: readonly number[]): number => gates.reduce((set, gate) => set | (1 << gate), 0);
const listedOrder = (course: RaceCourse, passed: number): number[] => Array.from({ length: passed }, (_, i) => i % Math.max(1, course.gates.length));

/** The player's drive along a mission's gates, its times, and the best run to compare them with. */
export class GateRun {
  public onPassed: (() => void) | null = null;
  /** Gate times to compare with instead of this session's best run; null for that best. */
  public reference: GateTimes | null = null;
  /** Best runs of earlier sessions; null for this session's only. */
  public saved: BestRuns | null = null;
  public readonly progress: GateProgress = newGateProgress();
  /** Mission time at each gate passed, over all laps. */
  public splits: number[] = [];
  /** Which gate each of them was. */
  public order: number[] = [];
  /** Where any order goes: the gate pointed at. */
  private aim = -1;
  /** Where the player was last step; null before the first and after a restore. */
  private last: { x: number; z: number } | null = null;
  /** The fastest finished run of each mission, by its gates, as asked for so far; null where there is none. */
  private readonly bestRuns = new Map<string, TimedRun | null>();
  /** A new best, kept back until the next start so the finish still compares with the old one. */
  private finished: TimedRun | null = null;
  private courseOf: MissionDefinition | null = null;
  private currentCourse: RaceCourse | null = null;

  constructor(private readonly graph: CityRoadGraph | null) {}

  /** A mission's gates and the road between them. */
  public course(mission: MissionDefinition): RaceCourse {
    if (this.courseOf !== mission) {
      this.courseOf = mission;
      this.currentCourse = raceCourse(mission, this.graph);
    }
    return this.currentCourse!;
  }

  public reset(): void {
    resetGateProgress(this.progress);
    if (this.finished) this.bestRuns.set(this.finished.id, this.finished);
    this.finished = null;
    this.last = null;
    this.splits = [];
    this.order = [];
    this.aim = -1;
  }

  /** `times`: null keeps the gates already timed, less those a rewind went back over. */
  public restore(mission: MissionDefinition, checkpointIndex: number, lap: number, finished: boolean, times: GateTimes | null): void {
    const p = this.progress;
    // A level reloaded from the editor may have fewer checkpoints than when the snapshot was taken.
    p.checkpointIndex = Math.min(checkpointIndex, mission.checkpoints.length);
    p.lap = lap;
    p.finished = finished;
    forgetApproach(p);
    this.last = null;
    const course = this.course(mission);
    const passed = gatesPassed(course, p);
    const { splits, order } = times ?? this;
    this.splits = splits.slice(0, passed);
    this.order = (order ?? listedOrder(course, splits.length)).slice(0, passed);
    this.aim = -1;
    // Without a word on which ones they were, the first ones.
    p.taken = !course.open ? 0 : this.order.length < passed ? firstGates(passed) : gateSet(this.order);
  }

  /** The gate to drive to: the next one or, where any order goes, the one pointed at. */
  public next(mission: MissionDefinition): number {
    const { open } = this.course(mission);
    const { checkpointIndex, taken } = this.progress;
    if (!open || this.progress.finished) return checkpointIndex;
    return open.isOpen(taken, this.aim) ? this.aim : (open.open(taken)[0] ?? checkpointIndex);
  }

  /** The other gates that would count now; none where they follow each other. */
  public others(mission: MissionDefinition): number[] {
    const { open } = this.course(mission);
    if (!open || this.progress.finished) return [];
    const next = this.next(mission);
    return open.open(this.progress.taken).filter((i) => i !== next);
  }

  /** Where the player came from in this step: where they are, if they were put there. Ask before `drive`. */
  public cameFrom(pos: Readonly<Vec3>): Readonly<{ x: number; z: number }> {
    return this.last && Math.hypot(pos.x - this.last.x, pos.z - this.last.z) <= JUMP_M ? this.last : pos;
  }

  /** Adds to the time at the gate just passed, the finish: what was missed on the way counts there. */
  public addToLastGate(sec: number): void {
    this.progress.lastGateTime += sec;
    this.splits[this.splits.length - 1] += sec;
  }

  /** The player's drive over this step, from `from` to `to` on the clock, through whatever gates it met. */
  public drive(mission: MissionDefinition, pos: Readonly<Vec3>, from: number, to: number): void {
    const course = this.course(mission);
    const jumped = !this.last || Math.hypot(pos.x - this.last.x, pos.z - this.last.z) > JUMP_M;
    const a = jumped ? pos : this.last!;
    if (jumped) forgetApproach(this.progress);
    const passed = advanceGates(course, this.progress, a.x, a.z, pos.x, pos.z, from, to, {
      onPass: (gate, _lap, time) => {
        this.splits.push(time);
        this.order.push(gate);
      },
    });
    if (course.open && !this.progress.finished) this.aim = course.open.nearest(this.progress.taken, this.next(mission), MISSION_RULES.anyOrder.switchShare, pos.x, pos.z, pos.y);
    watchWrongWay(course, this.progress, a.x, a.z, pos.x, pos.z);
    this.last = { x: pos.x, z: pos.z };
    for (let i = 0; i < passed; i++) this.onPassed?.();
  }

  /** The mission was completed: kept if every gate was timed and no run was faster. */
  public keepIfBest(mission: MissionDefinition, timeSec: number): void {
    const best = this.best(mission);
    if (!this.timesEveryGate(mission, this.splits) || (best && timeSec >= best.timeSec)) return;
    this.finished = { id: runKey(mission), timeSec, splits: [...this.splits], ...(this.course(mission).open ? { order: [...this.order] } : {}) };
    this.saved?.keep(this.finished);
  }

  /** The time to beat: the run compared with, or the player's best; null without one. */
  public timeToBeat(mission: MissionDefinition): number | null {
    const { reference } = this;
    if (reference) return this.timesEveryGate(mission, reference.splits) ? reference.splits[reference.splits.length - 1] : null;
    return this.best(mission)?.timeSec ?? null;
  }

  private best(mission: MissionDefinition): TimedRun | null {
    const id = runKey(mission);
    let best = this.bestRuns.get(id);
    if (best === undefined) {
      best = this.saved?.recall(id) ?? null;
      // Its gates may have been moved about since.
      if (best && !this.timesEveryGate(mission, best.splits)) best = null;
      this.bestRuns.set(id, best);
    }
    return best;
  }

  private timesEveryGate(mission: MissionDefinition, splits: readonly number[]): boolean {
    return splits.length > 0 && splits.length === mission.checkpoints.length * this.course(mission).laps;
  }

  public distance(mission: MissionDefinition, x: number, z: number, y?: number): number {
    return courseDistance(this.course(mission), this.progress, x, z, y);
  }

  public passed(mission: MissionDefinition): number {
    return gatesPassed(this.course(mission), this.progress);
  }

  /** The last gate's time, while it is news. */
  public split(mission: MissionDefinition, elapsedSec: number, driving: boolean): GateSplitHud | null {
    const gate = this.splits.length;
    if (gate === 0 || (driving && elapsedSec - this.splits[gate - 1] > SPLIT_SHOWN_SEC)) return null;
    const timeSec = this.splits[gate - 1];
    return { gate, label: mission.checkpoints[this.order[gate - 1] ?? (gate - 1) % mission.checkpoints.length].label, timeSec, deltaSec: this.behindBest(mission) };
  }

  /** Every gate's time or, with laps, every lap's, against the run to beat: to look over once it is all driven. */
  public allSplits(mission: MissionDefinition): GateSplitHud[] {
    const { splits, order } = this;
    const perLap = mission.checkpoints.length;
    const laps = this.course(mission).laps > 1;
    return splits.flatMap((timeSec, i) => {
      if (laps && (i + 1) % perLap !== 0) return [];
      const label = laps ? `Lap ${(i + 1) / perLap}` : mission.checkpoints[order[i] ?? i % perLap].label;
      return [{ gate: i + 1, label, timeSec, deltaSec: this.behindBest(mission, i) }];
    });
  }

  /**
   * Seconds behind (or, less than 0, ahead of) the run to beat at a gate, the last one if left out; null before the first one, or
   * without such a run. Where any order goes, only once both have passed the same gates: else it would say nothing.
   */
  public behindBest(mission: MissionDefinition, gate = this.splits.length - 1): number | null {
    const best = this.reference ?? this.best(mission);
    const time = best?.splits[gate];
    if (!best || gate < 0 || time === undefined) return null;
    const course = this.course(mission);
    if (course.open && gateSet(this.order.slice(0, gate + 1)) !== gateSet((best.order ?? listedOrder(course, gate + 1)).slice(0, gate + 1))) return null;
    return this.splits[gate] - time;
  }
}

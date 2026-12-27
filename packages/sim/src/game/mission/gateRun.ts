import type { Vec3 } from '../../engine/math';
import type { CityRoadGraph } from '../cityBake';
import type { GateSplitHud, MissionDefinition } from '../missions';
import { runKey } from './stages';
import { advanceGates, courseDistance, forgetApproach, type GateProgress, gatesPassed, newGateProgress, type RaceCourse, raceCourse, resetGateProgress, watchWrongWay } from '../raceGates';

/** The player moving further than this in a step was put there (a reset, a rewind), not driving. */
const JUMP_M = 6;
/** A gate's split stays on the HUD this long. */
const SPLIT_SHOWN_SEC = 4;

interface TimedRun {
  id: string;
  timeSec: number;
  splits: readonly number[];
}

/** The player's drive along a mission's gates, its times, and the best run to compare them with. */
export class GateRun {
  public onPassed: (() => void) | null = null;
  /** Gate times to compare with instead of this session's best run; null for that best. */
  public reference: readonly number[] | null = null;
  public readonly progress: GateProgress = newGateProgress();
  /** Mission time at each gate passed, over all laps. */
  public splits: number[] = [];
  /** Where the player was last step; null before the first and after a restore. */
  private last: { x: number; z: number } | null = null;
  /** This session's fastest finished run of each mission, by its gates. */
  private readonly bestRuns = new Map<string, TimedRun>();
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
  }

  /** `splits`: null keeps the gates already timed, less those a rewind went back over. */
  public restore(mission: MissionDefinition, checkpointIndex: number, lap: number, finished: boolean, splits: readonly number[] | null): void {
    const p = this.progress;
    // A level reloaded from the editor may have fewer checkpoints than when the snapshot was taken.
    p.checkpointIndex = Math.min(checkpointIndex, mission.checkpoints.length);
    p.lap = lap;
    p.finished = finished;
    forgetApproach(p);
    this.last = null;
    this.splits = (splits ?? this.splits).slice(0, gatesPassed(this.course(mission), p));
  }

  /** The player's drive over this step, from `from` to `to` on the clock, through whatever gates it met. */
  public drive(mission: MissionDefinition, pos: Readonly<Vec3>, from: number, to: number): void {
    const course = this.course(mission);
    const jumped = !this.last || Math.hypot(pos.x - this.last.x, pos.z - this.last.z) > JUMP_M;
    const a = jumped ? pos : this.last!;
    if (jumped) forgetApproach(this.progress);
    const passed = advanceGates(course, this.progress, a.x, a.z, pos.x, pos.z, from, to, {
      onPass: (_gate, _lap, time) => this.splits.push(time),
    });
    watchWrongWay(course, this.progress, a.x, a.z, pos.x, pos.z);
    this.last = { x: pos.x, z: pos.z };
    for (let i = 0; i < passed; i++) this.onPassed?.();
  }

  /** The mission was completed: kept if every gate was timed and no run was faster. */
  public keepIfBest(mission: MissionDefinition, timeSec: number): void {
    const best = this.bestRuns.get(runKey(mission));
    const complete = this.splits.length > 0 && this.splits.length === mission.checkpoints.length * this.course(mission).laps;
    if (complete && (!best || timeSec < best.timeSec)) this.finished = { id: runKey(mission), timeSec, splits: [...this.splits] };
  }

  public distance(mission: MissionDefinition, x: number, z: number): number {
    return courseDistance(this.course(mission), this.progress, x, z);
  }

  public passed(mission: MissionDefinition): number {
    return gatesPassed(this.course(mission), this.progress);
  }

  /** The last gate's time, while it is news. */
  public split(mission: MissionDefinition, elapsedSec: number, driving: boolean): GateSplitHud | null {
    const gate = this.splits.length;
    if (gate === 0 || (driving && elapsedSec - this.splits[gate - 1] > SPLIT_SHOWN_SEC)) return null;
    const timeSec = this.splits[gate - 1];
    const best = (this.reference ?? this.bestRuns.get(runKey(mission))?.splits)?.[gate - 1];
    return { gate, label: mission.checkpoints[(gate - 1) % mission.checkpoints.length].label, timeSec, deltaSec: best === undefined ? null : timeSec - best };
  }
}

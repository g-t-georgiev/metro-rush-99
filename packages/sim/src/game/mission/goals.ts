import type { Goal, GoalType } from '@metro/content';
import { difficultyLevel } from '../content/difficulty';
import { MISSION_RULES } from '../content/missionRules';
import { advanceSlalom } from '../slalom';
import type { MissionCheckpoint, MissionObjectiveHud } from '../missions';
import type { GoalJudge, MissionMoment, MissionRun } from './judge';

type Of<T extends GoalType> = Extract<Goal, { type: T }>;

/** Seconds unchased that count as away, unless the mission says otherwise. */
export const DEFAULT_ESCAPE_SEC = MISSION_RULES.escape.clearSec;
/** The chase counts from this long after the start, so the cops have time to get going. */
const ESCAPE_GRACE_SEC = MISSION_RULES.escape.graceSec;
/** How big the marker over the car to follow is, metres. */
const TAIL_MARKER_M = 6;

const nextStop = ({ mission, gates }: MissionRun): MissionCheckpoint | null => mission.checkpoints[gates.next(mission)] ?? null;

class GatesGoal implements GoalJudge<Of<'gates'>> {
  public readonly timed = true;
  public readonly raced = true;

  public reached(_goal: Of<'gates'>, run: MissionRun, now: MissionMoment): number | null {
    if (run.mission.checkpoints.length === 0) return null;
    const lost = this.driveSlalom(run, now);
    run.penaltySec += lost;
    run.gates.drive(run.mission, now.pos, now.fromSec + lost, run.elapsedSec + lost);
    const { progress } = run.gates;
    if (!progress.finished) return null;
    const { slalom } = run.mission;
    if (slalom) run.gates.addToLastGate(this.miss(run, slalom.length - run.counters.slalomNext, slalom.length));
    return progress.lastGateTime;
  }

  /** Passes the slalom gates met in this step; returns the seconds lost on any missed. */
  private driveSlalom(run: MissionRun, { pos }: MissionMoment): number {
    const { mission, counters, gates } = run;
    if (!mission.slalom) return 0;
    const from = gates.cameFrom(pos);
    const { next, missed } = advanceSlalom(mission.slalom, counters.slalomNext, gates.progress.checkpointIndex, from.x, from.z, pos.x, pos.z);
    return this.miss(run, missed, next);
  }

  private miss({ counters }: MissionRun, missed: number, next: number): number {
    counters.slalomMissed += missed;
    counters.slalomNext = next;
    return missed * MISSION_RULES.slalom.missedSec;
  }

  public hud(_goal: Of<'gates'>, { mission: { slalom }, counters: { slalomNext, slalomMissed } }: MissionRun): MissionObjectiveHud | null {
    if (!slalom) return null;
    return { label: slalomMissed > 0 ? `Slalom, ${slalomMissed} missed` : 'Slalom', value: `${slalomNext}/${slalom.length}`, meter: null, danger: false };
  }

  public target(run: MissionRun): MissionCheckpoint | null {
    return nextStop(run);
  }
}

class SmashGoal implements GoalJudge<Of<'smash'>> {
  public reached(goal: Of<'smash'>, run: MissionRun): number | null {
    return run.smashed >= goal.count ? run.elapsedSec : null;
  }

  public target(run: MissionRun): MissionCheckpoint | null {
    return nextStop(run);
  }
}

class StuntsGoal implements GoalJudge<Of<'stunts'>> {
  public reached(goal: Of<'stunts'>, run: MissionRun, { world }: MissionMoment): number | null {
    run.counters.stuntScore += world.stuntPoints;
    return run.counters.stuntScore >= goal.points ? run.elapsedSec : null;
  }

  public target(): null {
    return null;
  }

  public hud({ points }: Of<'stunts'>, { counters: { stuntScore } }: MissionRun): MissionObjectiveHud {
    return { label: 'Stunt score', value: `${Math.floor(stuntScore)} / ${points}`, meter: Math.min(1, stuntScore / points), danger: false };
  }
}

class LosePoliceGoal implements GoalJudge<Of<'lose-police'>> {
  public reached({ clearSec = DEFAULT_ESCAPE_SEC }: Of<'lose-police'>, run: MissionRun, { world, dt }: MissionMoment): number | null {
    const c = run.counters;
    c.escapeClearSec = world.copsChasing > 0 || run.elapsedSec < ESCAPE_GRACE_SEC ? 0 : c.escapeClearSec + dt;
    return c.escapeClearSec >= clearSec ? run.elapsedSec : null;
  }

  public target(): null {
    return null;
  }

  public hud({ clearSec = DEFAULT_ESCAPE_SEC }: Of<'lose-police'>, { counters: { escapeClearSec } }: MissionRun): MissionObjectiveHud {
    if (escapeClearSec > 0) return { label: 'Lying low', value: `${escapeClearSec.toFixed(1)} / ${clearSec}s`, meter: escapeClearSec / clearSec, danger: false };
    return { label: 'Wanted', value: 'Lose the police', meter: null, danger: true };
  }
}

/** Being seen fails nothing: the clock stands still until they are lost again. */
class StayHiddenGoal implements GoalJudge<Of<'stay-hidden'>> {
  public reached(_goal: Of<'stay-hidden'>, run: MissionRun, { world, dt }: MissionMoment): number | null {
    const c = run.counters;
    if (world.copsChasing > 0) c.foundSec += dt;
    else {
      c.foundSec = 0;
      c.hiddenSec += dt;
    }
    return c.hiddenSec >= difficultyLevel(run.difficulty).hideSec ? run.elapsedSec : null;
  }

  public target(): null {
    return null;
  }

  public hud(_goal: Of<'stay-hidden'>, run: MissionRun): MissionObjectiveHud {
    const { hideSec } = difficultyLevel(run.difficulty);
    const { hiddenSec, foundSec } = run.counters;
    return { label: foundSec > 0 ? 'Clock stopped' : 'Hidden', value: `${Math.floor(hiddenSec)} / ${hideSec}s`, meter: Math.min(1, hiddenSec / hideSec), danger: foundSec > 0 };
  }
}

class FollowGoal implements GoalJudge<Of<'follow'>> {
  public watch(run: MissionRun, { world: { tailTarget } }: MissionMoment): void {
    if (!tailTarget) return;
    run.tailPos = { x: tailTarget.x, z: tailTarget.z };
    run.gates.progress.checkpointIndex = Math.min(tailTarget.stopIndex, run.mission.checkpoints.length);
  }

  public reached({ maxDistanceM }: Of<'follow'>, run: MissionRun, { pos, world: { tailTarget: t } }: MissionMoment): number | null {
    return t?.arrived && Math.hypot(pos.x - t.x, pos.z - t.z) <= maxDistanceM ? run.elapsedSec : null;
  }

  public target(run: MissionRun): MissionCheckpoint | null {
    const stop = nextStop(run);
    return run.tailPos && stop ? { ...run.tailPos, radius: TAIL_MARKER_M, label: `Tail them to ${stop.label}` } : stop;
  }

  public hud({ minDistanceM, maxDistanceM }: Of<'follow'>, _run: MissionRun, distanceM: number): MissionObjectiveHud {
    return { label: 'Distance', value: `${distanceM} m (${Math.round(minDistanceM)}-${Math.round(maxDistanceM)})`, meter: null, danger: false };
  }
}

const JUDGES: { readonly [T in GoalType]: GoalJudge<Of<T>> } = {
  gates: new GatesGoal(),
  smash: new SmashGoal(),
  stunts: new StuntsGoal(),
  'lose-police': new LosePoliceGoal(),
  'stay-hidden': new StayHiddenGoal(),
  follow: new FollowGoal(),
};

export const goalJudge = (goal: Goal): GoalJudge<Goal> => JUDGES[goal.type] as GoalJudge<Goal>;

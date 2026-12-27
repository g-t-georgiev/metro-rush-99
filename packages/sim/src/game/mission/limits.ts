import type { Limit, LimitType } from '@metro/content';
import { MISSION_RULES } from '../content/missionRules';
import type { MissionFailReason, MissionObjectiveHud } from '../missions';
import { arrestMeter } from './arrest';
import { goalOf } from './blocks';
import type { LimitJudge, MissionMoment, MissionRun } from './judge';

type Of<T extends LimitType> = Extract<Limit, { type: T }>;

/** Seconds a cop in range of a slow player takes to make the arrest. */
export const ESCAPE_BUST_SEC = MISSION_RULES.arrest.holdSec;
/** Seconds too far away before the car ahead is lost, and too close before you are spotted. */
export const TAIL_LOST_SEC = MISSION_RULES.tail.lostSec;
export const TAIL_SPOTTED_SEC = MISSION_RULES.tail.spottedSec;
/** The HUD warns once the cargo is worse than this. */
const CARGO_LOW = 35;

class CargoLimit implements LimitJudge<Of<'cargo'>> {
  public broken({ fragility = MISSION_RULES.delivery.fragility }: Of<'cargo'>, { counters }: MissionRun, { world }: MissionMoment): MissionFailReason | null {
    counters.cargo = Math.max(0, counters.cargo - world.damageTaken * fragility);
    return counters.cargo <= 0 ? 'cargo' : null;
  }

  public hud(_limit: Of<'cargo'>, { counters: { cargo } }: MissionRun): MissionObjectiveHud {
    return { label: 'Cargo', value: `${Math.ceil(cargo)}%`, meter: cargo / 100, danger: cargo < CARGO_LOW };
  }
}

class ArrestLimit implements LimitJudge<Of<'arrest'>> {
  /** A restart nearby ends nothing: `PoliceBustSystem` sees to it. */
  public broken({ result }: Of<'arrest'>, { counters }: MissionRun, { world, dt }: MissionMoment): MissionFailReason | null {
    if (result !== 'failed') return null;
    counters.bustSec = arrestMeter(counters.bustSec, world.copClose, dt);
    return counters.bustSec >= ESCAPE_BUST_SEC ? 'busted' : null;
  }

  public hud(_limit: Of<'arrest'>, { counters: { bustSec } }: MissionRun): MissionObjectiveHud | null {
    if (bustSec <= 0) return null;
    return { label: 'Busted in', value: `${(ESCAPE_BUST_SEC - bustSec).toFixed(1)}s`, meter: bustSec / ESCAPE_BUST_SEC, danger: true };
  }
}

/** How far the player is from the car the mission follows, or null while there is none. */
function distanceToTarget({ pos, world: { tailTarget: t } }: MissionMoment): number | null {
  return t && Math.hypot(pos.x - t.x, pos.z - t.z);
}

class TargetLostLimit implements LimitJudge<Of<'target-lost'>> {
  public broken(_limit: Of<'target-lost'>, { mission, counters }: MissionRun, now: MissionMoment): MissionFailReason | null {
    const goal = goalOf(mission, 'follow');
    const dist = distanceToTarget(now);
    if (dist === null || !goal) return null;
    counters.tailFarSec = dist > goal.maxDistanceM ? counters.tailFarSec + now.dt : Math.max(0, counters.tailFarSec - now.dt * 2);
    return counters.tailFarSec >= TAIL_LOST_SEC ? 'lost' : null;
  }

  public hud(_limit: Of<'target-lost'>, { counters: { tailFarSec } }: MissionRun, distanceM: number): MissionObjectiveHud | null {
    return tailFarSec > 0 ? { label: 'Losing them', value: `${distanceM} m`, meter: tailFarSec / TAIL_LOST_SEC, danger: true } : null;
  }
}

class TargetAlarmedLimit implements LimitJudge<Of<'target-alarmed'>> {
  public broken(_limit: Of<'target-alarmed'>, { mission, counters }: MissionRun, now: MissionMoment): MissionFailReason | null {
    const goal = goalOf(mission, 'follow');
    const dist = distanceToTarget(now);
    if (dist === null || !goal) return null;
    counters.tailCloseSec = dist < goal.minDistanceM ? counters.tailCloseSec + now.dt : Math.max(0, counters.tailCloseSec - now.dt);
    return counters.tailCloseSec >= TAIL_SPOTTED_SEC ? 'spotted' : null;
  }

  public hud(_limit: Of<'target-alarmed'>, { counters: { tailCloseSec } }: MissionRun, distanceM: number): MissionObjectiveHud | null {
    return tailCloseSec > 0 ? { label: 'Too close', value: `${distanceM} m`, meter: tailCloseSec / TAIL_SPOTTED_SEC, danger: true } : null;
  }
}

/** The clock and a wreck are not here: `MissionManager` judges them itself, as they decide what else still counts. */
type JudgedLimit = Exclude<LimitType, 'time' | 'wreck'>;

const JUDGES: { readonly [T in JudgedLimit]: LimitJudge<Of<T>> } = {
  cargo: new CargoLimit(),
  arrest: new ArrestLimit(),
  'target-lost': new TargetLostLimit(),
  'target-alarmed': new TargetAlarmedLimit(),
};

/** Who judges a limit; null for the clock and a wreck. */
export const limitJudge = (limit: Limit): LimitJudge<Limit> | null => (limit.type === 'time' || limit.type === 'wreck' ? null : (JUDGES[limit.type] as LimitJudge<Limit>));

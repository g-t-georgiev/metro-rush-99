import type { Vec3 } from '../../engine/math';
import type { DifficultyTier, MissionCheckpoint, MissionDefinition, MissionFailReason, MissionObjectiveHud, MissionWorldState } from '../missions';
import type { GateRun } from './gateRun';

/** What the blocks count over a run. Plain data, saved and put back as it is. */
export interface MissionCounters {
  /** Cargo condition, 100 = mint. */
  cargo: number;
  stuntScore: number;
  /** Seconds in a row with no cop chasing; seconds a cop has been close. */
  escapeClearSec: number;
  /** Seconds hidden from the police, all told. */
  hiddenSec: number;
  /** Seconds in a row the police have been after a player who should hide; 0 while they know nothing. */
  foundSec: number;
  bustSec: number;
  /** Seconds too far from / too close to the car ahead. */
  tailFarSec: number;
  tailCloseSec: number;
  /** The slalom gate to pass now, and how many were missed. */
  slalomNext: number;
  slalomMissed: number;
  /** For the small goals: damage taken in all, the highest speed, seconds of nitro, things smashed by the end, and whether the player led where one asks for it (1 yes, -1 no, 0 not there yet). */
  damage: number;
  topSpeedMs: number;
  nitroSec: number;
  smashedInAll: number;
  ledThere: number;
}

export const freshCounters = (): MissionCounters => ({ cargo: 100, stuntScore: 0, escapeClearSec: 0, hiddenSec: 0, foundSec: 0, bustSec: 0, tailFarSec: 0, tailCloseSec: 0, slalomNext: 0, slalomMissed: 0, damage: 0, topSpeedMs: 0, nitroSec: 0, smashedInAll: 0, ledThere: 0 });

/** A mission being driven, as its blocks see it. */
export interface MissionRun {
  readonly mission: MissionDefinition;
  readonly gates: GateRun;
  readonly counters: MissionCounters;
  readonly difficulty: DifficultyTier;
  /** Seconds on the mission's clock. */
  elapsedSec: number;
  /** Seconds this step cost on top of the time it took. */
  penaltySec: number;
  /** Things smashed since the start. */
  smashed: number;
  /** Won or finished: nothing more will happen in it. */
  readonly finished: boolean;
  /** Where the car to follow was last step. */
  tailPos: { x: number; z: number } | null;
}

/** What happened this step. */
export interface MissionMoment {
  pos: Readonly<Vec3>;
  dt: number;
  /** The mission's clock before this step. */
  fromSec: number;
  world: MissionWorldState;
}

/**
 * How one type of goal is judged. A judge keeps nothing of its own and never
 * ends a mission: it says how things stand, and `MissionManager` decides.
 */
export interface GoalJudge<G> {
  /** It knows the very moment it was reached, so it can still beat a clock that ran out in the same step. */
  readonly timed?: boolean;
  /** Reached before the rivals, or not won. */
  readonly raced?: boolean;
  /** Called first in a step, before the limits are judged. */
  watch?(run: MissionRun, now: MissionMoment): void;
  /** The mission time it was reached at, or null. */
  reached(goal: G, run: MissionRun, now: MissionMoment): number | null;
  /** Where to drive now; null for nowhere in particular. */
  target(run: MissionRun): MissionCheckpoint | null;
  /** Its line on the HUD, if it has one. */
  hud?(goal: G, run: MissionRun, distanceM: number): MissionObjectiveHud | null;
}

/** How one type of limit is judged: like a goal, it only reports. */
export interface LimitJudge<L> {
  /** Why the mission has failed, or null. */
  broken(limit: L, run: MissionRun, now: MissionMoment): MissionFailReason | null;
  /** Its line on the HUD while there is something to say; it goes before the goal's. */
  hud?(limit: L, run: MissionRun, distanceM: number): MissionObjectiveHud | null;
}

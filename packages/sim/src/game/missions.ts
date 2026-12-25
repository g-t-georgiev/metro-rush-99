import { MISSION_RULES } from './content/missionRules';
import { type CarClass, DEFAULT_DIFFICULTY, type DifficultyTier, type Level, type LevelEntity, type MissionKind } from '@metro/content';
import { Vec3 } from '../engine/math';
import type { CityRoadGraph } from './cityBake';
import { difficultyLevel } from './content/difficulty';
import { DEFAULT_LEVEL } from './content/levels';
import { advanceGates, courseDistance, forgetApproach, GateProgress, GateRules, gatesPassed, newGateProgress, RaceCourse, raceCourse, resetGateProgress, watchWrongWay } from './raceGates';

export type { DifficultyTier, MissionKind };

export interface MissionCheckpoint {
  x: number;
  z: number;
  radius: number;
  label: string;
  /** The level's own rules for its race gate. */
  gate?: GateRules;
}

export interface MissionDefinition {
  id: string;
  title: string;
  subtitle: string;
  kind: MissionKind;
  /** Base limit in seconds, scaled by tier; 0 = unlimited. */
  timeLimitSec: number;
  /** Exact limits per tier, when the level gives them; they win over the scaled base. */
  timeLimitByTier?: Partial<Record<DifficultyTier, number>>;
  laps?: number;
  hasRivals?: boolean;
  /** A class race: only cars of this class may enter, against rivals of the class. */
  carClass?: CarClass;
  targetSmashCount?: number;
  /** Delivery: cargo condition lost per point of car damage. */
  fragility?: number;
  /** Escape: cops on your tail at the start, and seconds unchased that count as away. */
  copCount?: number;
  escapeSec?: number;
  /** Stunt: points to reach. */
  targetScore?: number;
  /** Tail: the car to follow, from its own start along the checkpoints. */
  tail?: { prefab: string; start: { x: number; z: number; yawRad: number }; speedMs: number; maxDistanceM: number; minDistanceM: number };
  spawn: { x: number; y: number; z: number; yawRad: number };
  checkpoints: MissionCheckpoint[];
}

/**
 * Why a mission failed: the clock ran out, the car was wrecked in a race that
 * allows no repairs, the cargo was ruined, the police made the arrest, or
 * the tailed car got away or spotted you.
 */
export type MissionFailReason = 'time' | 'wrecked' | 'cargo' | 'busted' | 'lost' | 'spotted';

/** Mission kinds where a wreck ends the run at once; circuit, stunt and cruise tow and repair instead. */
const WRECK_FAILS: ReadonlySet<MissionKind> = new Set<MissionKind>(['blitz', 'checkpoint', 'delivery', 'escape', 'tail']);
/** What a wreck counts as, where it isn't plain 'wrecked'. */
const WRECK_REASON: Partial<Record<MissionKind, MissionFailReason>> = { delivery: 'cargo', escape: 'busted', tail: 'lost' };

/** Escape: seconds a cop in range of a slow player takes to make the arrest. */
export const ESCAPE_BUST_SEC = MISSION_RULES.escape.bustSec;
/** Escape: the chase counts from this long after the start, so the cops have time to get going. */
const ESCAPE_GRACE_SEC = MISSION_RULES.escape.graceSec;
/** Tail: seconds too far away before the car is lost, and too close before you are spotted. */
export const TAIL_LOST_SEC = MISSION_RULES.tail.lostSec;
export const TAIL_SPOTTED_SEC = MISSION_RULES.tail.spottedSec;
const DEFAULT_FRAGILITY = MISSION_RULES.delivery.fragility;
export const DEFAULT_ESCAPE_SEC = MISSION_RULES.escape.clearSec;
/** Cops sent after the player in an escape mission whose file gives no count. */
export const DEFAULT_ESCAPE_COPS = MISSION_RULES.escape.cops;

/**
 * What the rest of the world did this step, for the mission kinds that judge
 * more than where the player is: damage (delivery), the police (escape),
 * stunts (stunt) and the tailed car (tail). The sim fills it each step.
 */
export interface MissionWorldState {
  /** Health the player's car lost this step. */
  damageTaken: number;
  /** Stunt points earned this step. */
  stuntPoints: number;
  /** Cops chasing the player now. */
  copsChasing: number;
  /** A chasing cop is within arrest range while the player is slow. */
  copClose: boolean;
  /** Where the tailed car is, which stop it is driving to, and whether it has arrived. */
  tailTarget: { x: number; z: number; stopIndex: number; arrived: boolean } | null;
}

export function emptyWorldState(): MissionWorldState {
  return { damageTaken: 0, stuntPoints: 0, copsChasing: 0, copClose: false, tailTarget: null };
}

/** A mission kind's own progress line on the HUD: a label, a value and an optional meter (0..1). */
export interface MissionObjectiveHud {
  label: string;
  value: string;
  meter: number | null;
  /** The meter is a danger (arrest, losing the target), not progress. */
  danger: boolean;
}

/** The time at the gate just passed, against the best run so far. */
export interface GateSplitHud {
  /** Gates passed so far, over all laps. */
  gate: number;
  label: string;
  timeSec: number;
  /** Seconds ahead of (negative) or behind the best run at this gate; null without one. */
  deltaSec: number | null;
}

/**
 * Whether an event is on: waiting on its line or being driven. When none is,
 * the player is in free roam, whichever event they last chose.
 */
export function isEventRunning(m: { kind: MissionKind; status: MissionProgressSnapshot['status'] }): boolean {
  return m.kind !== 'cruise' && (m.status === 'idle' || m.status === 'active');
}

export interface MissionHudState {
  missionId: string;
  title: string;
  kind: MissionKind;
  status: 'idle' | 'active' | 'completed' | 'failed';
  failReason: MissionFailReason | null;
  checkpointIndex: number;
  totalCheckpoints: number;
  lap: number;
  totalLaps: number;
  racePosition: number;
  totalRacers: number;
  timeRemainingSec: number;
  elapsedSec: number;
  targetPosition: Vec3 | null;
  targetRadius: number;
  targetLabel: string;
  distanceMeters: number;
  bearingRad: number;
  smashGoal: number;
  smashProgress: number;
  /** The new mission kinds' progress (cargo, heat, score, distance); null for the others. */
  objective: MissionObjectiveHud | null;
  /** Driving a circuit backwards. */
  wrongWay: boolean;
  /** Shown for a few seconds after a gate. */
  split: GateSplitHud | null;
  /** The event is over and its result still stands on screen. */
  resultShown: boolean;
}

/** Plain-data copy of a MissionManager's progress (used to survive a world rebuild). */
export interface MissionProgressSnapshot {
  missionId: string;
  status: 'idle' | 'active' | 'completed' | 'failed';
  failReason?: MissionFailReason | null;
  checkpointIndex: number;
  currentLap: number;
  elapsedSec: number;
  baselineSmashed: number;
  lastSmashCount: number;
  racePosition: number;
  totalRacers: number;
  difficulty: DifficultyTier;
  cargo?: number;
  stuntScore?: number;
  escapeClearSec?: number;
  bustSec?: number;
  tailFarSec?: number;
  tailCloseSec?: number;
  /** The result has been put away. */
  resultCleared?: boolean;
  /** When each gate was passed; left out of the rewind buffer, whose manager still has them. */
  splits?: number[];
}

/** The mission clock starts the first step the player drives: on the throttle, or already rolling. */
export function playerStartedDriving(throttle: number, forwardSpeedMs: number): boolean {
  return throttle > 0.05 || Math.abs(forwardSpeedMs) > 1.5;
}

/** Height the car is dropped at over a mission's start marker. */
const SPAWN_HEIGHT_M = 0.85;
/** Trigger radius for a checkpoint marker that gives none. */
export const DEFAULT_CHECKPOINT_RADIUS_M = MISSION_RULES.checkpointRadiusM;
/** Exact limits, with one between easy's and hard's for a normal that was left out. */
function exactLimits(limit: Partial<Record<DifficultyTier, number>>): Partial<Record<DifficultyTier, number>> {
  const { easy, hard } = limit;
  return easy === undefined || hard === undefined ? limit : { normal: (easy + hard) / 2, ...limit };
}

type MarkerPlacement = Extract<LevelEntity, { kind: 'marker' }>;

/**
 * A level's missions with every marker id resolved to a position: the start
 * marker becomes the spawn pose, checkpoint markers become trigger circles.
 * The level's reference check guarantees the markers exist; one that is
 * still missing throws.
 */
export function missionsFromLevel(level: Level): MissionDefinition[] {
  const markers = new Map<string, MarkerPlacement>();
  for (const e of level.entities) if (e.kind === 'marker') markers.set(e.id, e);
  const marker = (missionId: string, id: string): MarkerPlacement => {
    const m = markers.get(id);
    if (!m) throw new Error(`Mission "${missionId}" in level "${level.id}" names missing marker "${id}"`);
    return m;
  };
  return level.missions.map((m) => {
    const start = marker(m.id, m.start);
    const limit = m.timeLimitSec;
    const tailStart = m.tail ? marker(m.id, m.tail.start) : null;
    return {
      id: m.id,
      title: m.title,
      subtitle: m.subtitle ?? '',
      kind: m.kind,
      timeLimitSec: typeof limit === 'number' ? limit : (limit.normal ?? limit.easy ?? limit.hard ?? 0),
      timeLimitByTier: typeof limit === 'number' ? undefined : exactLimits(limit),
      laps: m.laps,
      hasRivals: m.rivals,
      carClass: m.carClass,
      targetSmashCount: m.targetSmashCount,
      fragility: m.fragility,
      copCount: m.copCount,
      escapeSec: m.escapeSec,
      targetScore: m.targetScore,
      tail:
        m.tail && tailStart
          ? {
              prefab: m.tail.prefab,
              start: { x: tailStart.at[0], z: tailStart.at[2], yawRad: tailStart.yawRad },
              speedMs: m.tail.speedMs,
              maxDistanceM: m.tail.maxDistanceM,
              minDistanceM: m.tail.minDistanceM,
            }
          : undefined,
      spawn: { x: start.at[0], y: start.at[1] + SPAWN_HEIGHT_M, z: start.at[2], yawRad: start.yawRad },
      checkpoints: m.checkpoints.map((id) => {
        const cp = marker(m.id, id);
        return {
          x: cp.at[0],
          z: cp.at[2],
          radius: cp.radius ?? DEFAULT_CHECKPOINT_RADIUS_M,
          label: cp.label ?? id,
          ...(cp.gate ? { gate: cp.gate } : {}),
        };
      }),
    };
  });
}

/** Missions of the level the game loads (`content/levels/<id>/level.json`). */
export const CITY_MISSIONS: readonly MissionDefinition[] = missionsFromLevel(DEFAULT_LEVEL);

/** Raced to the last gate; the rest have their own ends, or none. */
const isGateRace = (kind: MissionKind): boolean => kind === 'blitz' || kind === 'checkpoint' || kind === 'circuit';

const NO_WORLD: MissionWorldState = emptyWorldState();

/** The player moving further than this in a step was put there (a reset, a rewind), not driving. */
const JUMP_M = 6;
/** A gate's split stays on the HUD this long. */
const SPLIT_SHOWN_SEC = 4;

export class MissionManager {
  /** `graph` is the level's roads, which give each gate its direction and width. */
  constructor(
    private readonly missions: readonly MissionDefinition[] = CITY_MISSIONS,
    private readonly graph: CityRoadGraph | null = null,
  ) {
    if (missions.length === 0) throw new Error('MissionManager needs at least one mission');
  }

  private currentMissionIndex = 0;
  /**
   * 'idle' = staged on the start line, clock stopped. A mission goes 'active'
   * the first time the player drives (see step), so the timer never burns
   * while the player is still in a menu.
   */
  private status: 'idle' | 'active' | 'completed' | 'failed' = 'idle';
  private failReason: MissionFailReason | null = null;
  private readonly progress: GateProgress = newGateProgress();
  /** Where the player was last step; null before the first and after a restore. */
  private last: { x: number; z: number } | null = null;
  /** Mission time at each gate passed, over all laps. */
  private splits: number[] = [];
  /** This session's fastest finished run of each mission, by its gates. */
  private readonly bestRuns = new Map<string, { timeSec: number; splits: readonly number[] }>();
  /** A new best, kept back until the next start so the finish still compares with the old one. */
  private finishedRun: { id: string; timeSec: number; splits: readonly number[] } | null = null;
  private reference: readonly number[] | null = null;
  private elapsedSec = 0;
  private baselineSmashed = 0;
  private lastSmashCount = 0;
  private racePosition = 1;
  private totalRacers = 1;
  /** The result of the event that ended has been put away. */
  private cleared = false;
  /** Delivery: cargo condition, 100 = mint. */
  private cargo = 100;
  private stuntScore = 0;
  /** Escape: seconds in a row with no cop chasing; seconds a cop has been close. */
  private escapeClearSec = 0;
  private bustSec = 0;
  /** Tail: seconds too far from / too close to the target. */
  private tailFarSec = 0;
  private tailCloseSec = 0;
  /** Tail: where the target was last step (for the HUD and the distance checks). */
  private tailPos: { x: number; z: number } | null = null;
  public difficulty: DifficultyTier = DEFAULT_DIFFICULTY;

  public onMissionCompleted: ((mission: MissionDefinition, elapsedSec: number, smashed: number, wonRace: boolean) => void) | null = null;
  public onCheckpointCleared: (() => void) | null = null;

  /** Where the current mission is: staged, running, won or lost. */
  public get state(): 'idle' | 'active' | 'completed' | 'failed' {
    return this.status;
  }

  /** Whether an event is on; if not, the player is in free roam. */
  public get eventRunning(): boolean {
    return isEventRunning({ kind: this.getCurrentMission().kind, status: this.status });
  }

  /** The event is over and its result has not been put away yet. */
  public get resultShown(): boolean {
    return (this.status === 'completed' || this.status === 'failed') && !this.cleared;
  }

  /** Puts the result of the event just driven away; it can still be started again. */
  public clearResult(): void {
    this.cleared = true;
  }

  /** Seconds on the current mission's clock. */
  public get elapsed(): number {
    return this.elapsedSec;
  }

  /** The current mission's gates and the road between them. */
  public get course(): RaceCourse {
    const mission = this.getCurrentMission();
    if (this.courseOf !== mission) {
      this.courseOf = mission;
      this.currentCourse = raceCourse(mission, this.graph);
    }
    return this.currentCourse!;
  }
  private courseOf: MissionDefinition | null = null;
  private currentCourse: RaceCourse | null = null;

  /** Gate times to compare with instead of this session's best run (a time trial's ghost); null for that best. */
  public setReferenceSplits(splits: readonly number[] | null): void {
    this.reference = splits;
  }

  /** Metres of the course the player has done, for the standings. */
  public playerCourseDistance(x: number, z: number): number {
    return courseDistance(this.course, this.progress, x, z);
  }

  /** Every mission of the level, in its order. */
  public list(): readonly MissionDefinition[] {
    return this.missions;
  }

  public getCurrentMission(): MissionDefinition {
    return this.missions[this.currentMissionIndex];
  }

  public getDifficultyTimeLimit(mission: MissionDefinition): number {
    const exact = mission.timeLimitByTier?.[this.difficulty];
    if (exact !== undefined) return exact;
    if (mission.timeLimitSec <= 0) return 0;
    return Math.round(mission.timeLimitSec * difficultyLevel(this.difficulty).timeFactor);
  }

  public startMissionById(id: string, currentPropsSmashed: number): MissionDefinition {
    const idx = this.missions.findIndex((m) => m.id === id);
    this.currentMissionIndex = idx >= 0 ? idx : 0;
    return this.restartCurrentMission(currentPropsSmashed);
  }

  public cycleMission(currentPropsSmashed: number): MissionDefinition {
    this.currentMissionIndex = (this.currentMissionIndex + 1) % this.missions.length;
    return this.restartCurrentMission(currentPropsSmashed);
  }

  public restartCurrentMission(currentPropsSmashed: number): MissionDefinition {
    const mission = this.getCurrentMission();
    resetGateProgress(this.progress);
    if (this.finishedRun) this.bestRuns.set(this.finishedRun.id, this.finishedRun);
    this.finishedRun = null;
    this.last = null;
    this.splits = [];
    this.elapsedSec = 0;
    this.baselineSmashed = currentPropsSmashed;
    this.lastSmashCount = currentPropsSmashed;
    this.status = 'idle';
    this.failReason = null;
    this.cleared = false;
    this.racePosition = 1;
    this.totalRacers = mission.hasRivals ? 4 : 1;
    this.cargo = 100;
    this.stuntScore = 0;
    this.escapeClearSec = 0;
    this.bustSec = 0;
    this.tailFarSec = 0;
    this.tailCloseSec = 0;
    this.tailPos = mission.tail ? { x: mission.tail.start.x, z: mission.tail.start.z } : null;
    return mission;
  }

  public snapshot(): MissionProgressSnapshot {
    const out = {
      missionId: '',
      status: 'idle' as MissionProgressSnapshot['status'],
      failReason: null as MissionProgressSnapshot['failReason'],
      checkpointIndex: 0,
      currentLap: 1,
      elapsedSec: 0,
      baselineSmashed: 0,
      lastSmashCount: 0,
      racePosition: 1,
      totalRacers: 1,
      difficulty: this.difficulty,
    } as MissionProgressSnapshot;
    this.snapshotInto(out);
    out.splits = [...this.splits];
    return out;
  }

  public snapshotInto(out: MissionProgressSnapshot): void {
    out.missionId = this.getCurrentMission().id;
    out.status = this.status;
    out.failReason = this.failReason;
    out.checkpointIndex = this.progress.checkpointIndex;
    out.currentLap = this.progress.lap;
    out.elapsedSec = this.elapsedSec;
    out.baselineSmashed = this.baselineSmashed;
    out.lastSmashCount = this.lastSmashCount;
    out.racePosition = this.racePosition;
    out.totalRacers = this.totalRacers;
    out.difficulty = this.difficulty;
    out.cargo = this.cargo;
    out.stuntScore = this.stuntScore;
    out.escapeClearSec = this.escapeClearSec;
    out.bustSec = this.bustSec;
    out.tailFarSec = this.tailFarSec;
    out.tailCloseSec = this.tailCloseSec;
    out.resultCleared = this.cleared;
  }

  public restore(s: MissionProgressSnapshot): void {
    const idx = this.missions.findIndex((m) => m.id === s.missionId);
    if (idx < 0) return;
    this.currentMissionIndex = idx;
    this.status = s.status;
    this.failReason = s.failReason ?? (s.status === 'failed' ? 'time' : null);
    // A level reloaded from the editor may have fewer checkpoints than when the snapshot was taken.
    const p = this.progress;
    p.checkpointIndex = Math.min(s.checkpointIndex, this.missions[idx].checkpoints.length);
    p.lap = s.currentLap;
    p.finished = s.status === 'completed';
    forgetApproach(p);
    this.last = null;
    // A rewind goes back over gates already timed: the later ones are to be passed again.
    this.splits = (s.splits ?? this.splits).slice(0, gatesPassed(this.course, p));
    this.elapsedSec = s.elapsedSec;
    this.baselineSmashed = s.baselineSmashed;
    this.lastSmashCount = s.lastSmashCount;
    this.racePosition = s.racePosition;
    this.totalRacers = s.totalRacers;
    this.difficulty = s.difficulty;
    this.cargo = s.cargo ?? 100;
    this.stuntScore = s.stuntScore ?? 0;
    this.escapeClearSec = s.escapeClearSec ?? 0;
    this.bustSec = s.bustSec ?? 0;
    this.tailFarSec = s.tailFarSec ?? 0;
    this.tailCloseSec = s.tailCloseSec ?? 0;
    this.cleared = s.resultCleared ?? false;
  }

  public setRaceStandings(position: number, total: number): void {
    this.racePosition = position;
    this.totalRacers = total;
  }

  /** Re-anchor the smash counter, e.g. after the arena props were reset. */
  public rebaseSmashCount(currentPropsSmashed: number): void {
    this.baselineSmashed = currentPropsSmashed;
    this.lastSmashCount = currentPropsSmashed;
  }

  public getPlayerRaceProgress(): number {
    return gatesPassed(this.course, this.progress);
  }

  public step(
    playerPos: Readonly<Vec3>,
    playerForward: Readonly<Vec3>,
    currentPropsSmashed: number,
    dt: number,
    playerStarted = true,
    playerWrecked = false,
    world: MissionWorldState = NO_WORLD,
  ): void {
    const mission = this.getCurrentMission();
    this.lastSmashCount = currentPropsSmashed;

    if (this.status === 'idle' && playerStarted) {
      this.status = 'active';
    }

    if (this.status !== 'active' || mission.kind === 'cruise') {
      return;
    }

    // Spec: in Blitz and Checkpoint a disabled car loses the race on the spot.
    if (playerWrecked && WRECK_FAILS.has(mission.kind)) {
      this.fail(WRECK_REASON[mission.kind] ?? 'wrecked');
      return;
    }

    const from = this.elapsedSec;
    this.elapsedSec += dt;

    const effectiveLimit = this.getDifficultyTimeLimit(mission);
    const late = effectiveLimit > 0 && this.elapsedSec >= effectiveLimit;
    if (this.throughGates(mission)) {
      if (mission.kind === 'delivery') {
        this.cargo = Math.max(0, this.cargo - world.damageTaken * (mission.fragility ?? DEFAULT_FRAGILITY));
        if (this.cargo <= 0) {
          this.fail('cargo');
          return;
        }
      }
      this.passGates(playerPos, from);
      // Over the line in the same step the clock ran out in: what counts is which came first.
      if (this.progress.finished && !(late && this.progress.lastGateTime >= effectiveLimit)) {
        this.elapsedSec = this.progress.lastGateTime;
        this.finishRun(mission, currentPropsSmashed);
        return;
      }
    }
    if (late) {
      this.fail('time');
      return;
    }

    if (mission.kind === 'stunt') {
      this.stuntScore += world.stuntPoints;
      if (this.stuntScore >= (mission.targetScore ?? 1)) this.complete(mission, currentPropsSmashed);
      return;
    }

    if (mission.kind === 'escape') {
      if (world.copClose) this.bustSec += dt;
      else this.bustSec = Math.max(0, this.bustSec - dt);
      if (this.bustSec >= ESCAPE_BUST_SEC) {
        this.fail('busted');
        return;
      }
      this.escapeClearSec = world.copsChasing > 0 || this.elapsedSec < ESCAPE_GRACE_SEC ? 0 : this.escapeClearSec + dt;
      if (this.escapeClearSec >= (mission.escapeSec ?? DEFAULT_ESCAPE_SEC)) this.complete(mission, currentPropsSmashed);
      return;
    }

    if (mission.kind === 'tail') {
      const t = world.tailTarget;
      const tail = mission.tail;
      if (!t || !tail) return;
      this.tailPos = { x: t.x, z: t.z };
      this.progress.checkpointIndex = Math.min(t.stopIndex, mission.checkpoints.length);
      const dist = Math.hypot(playerPos.x - t.x, playerPos.z - t.z);
      this.tailFarSec = dist > tail.maxDistanceM ? this.tailFarSec + dt : Math.max(0, this.tailFarSec - dt * 2);
      this.tailCloseSec = dist < tail.minDistanceM ? this.tailCloseSec + dt : Math.max(0, this.tailCloseSec - dt);
      if (this.tailFarSec >= TAIL_LOST_SEC) this.fail('lost');
      else if (this.tailCloseSec >= TAIL_SPOTTED_SEC) this.fail('spotted');
      else if (t.arrived && dist <= tail.maxDistanceM) this.complete(mission, currentPropsSmashed);
      return;
    }

    if (mission.kind === 'rampage') {
      const smashedDelta = currentPropsSmashed - this.baselineSmashed;
      if (smashedDelta >= (mission.targetSmashCount ?? 15)) {
        this.status = 'completed';
        this.onMissionCompleted?.(mission, this.elapsedSec, smashedDelta, true);
      }
      return;
    }
    void playerForward;
  }

  /** The kinds driven gate to gate. */
  private throughGates(mission: MissionDefinition): boolean {
    return mission.checkpoints.length > 0 && (mission.kind === 'delivery' || isGateRace(mission.kind));
  }

  /** The player's drive over this step, from `from` on the clock, through whatever gates it met. */
  private passGates(pos: Readonly<Vec3>, from: number): void {
    const jumped = !this.last || Math.hypot(pos.x - this.last.x, pos.z - this.last.z) > JUMP_M;
    const a = jumped ? pos : this.last!;
    if (jumped) forgetApproach(this.progress);
    const passed = advanceGates(this.course, this.progress, a.x, a.z, pos.x, pos.z, from, this.elapsedSec, {
      onPass: (_gate, _lap, time) => this.splits.push(time),
    });
    watchWrongWay(this.course, this.progress, a.x, a.z, pos.x, pos.z);
    this.last = { x: pos.x, z: pos.z };
    for (let i = 0; i < passed; i++) this.onCheckpointCleared?.();
  }

  /** The last gate is passed: won, unless rivals got there first. */
  private finishRun(mission: MissionDefinition, currentPropsSmashed: number): void {
    this.status = 'completed';
    const best = this.bestRuns.get(mission.id);
    if (this.splits.length === mission.checkpoints.length * this.course.laps && (!best || this.elapsedSec < best.timeSec)) {
      this.finishedRun = { id: mission.id, timeSec: this.elapsedSec, splits: [...this.splits] };
    }
    const wonRace = !mission.hasRivals || this.racePosition === 1;
    this.onMissionCompleted?.(mission, this.elapsedSec, currentPropsSmashed - this.baselineSmashed, wonRace);
  }

  private complete(mission: MissionDefinition, currentPropsSmashed: number): void {
    this.status = 'completed';
    this.onMissionCompleted?.(mission, this.elapsedSec, currentPropsSmashed - this.baselineSmashed, true);
  }

  private fail(reason: MissionFailReason): void {
    this.status = 'failed';
    this.failReason = reason;
  }

  public getHudState(playerPos: Readonly<Vec3>, playerForward: Readonly<Vec3>): MissionHudState {
    const mission = this.getCurrentMission();
    // Escape and stunt have no place to drive to; a tail follows the car, not its stops.
    const noTarget = mission.kind === 'escape' || mission.kind === 'stunt';
    const stop = noTarget ? null : (mission.checkpoints[this.progress.checkpointIndex] ?? null);
    const cp =
      mission.kind === 'tail' && this.tailPos && stop
        ? { ...this.tailPos, radius: 6, label: `Tail them to ${stop.label}` }
        : stop;
    const targetPosition = cp ? { x: cp.x, y: 0, z: cp.z } : null;

    let distanceMeters = 0;
    let bearingRad = 0;
    if (cp) {
      const dx = cp.x - playerPos.x;
      const dz = cp.z - playerPos.z;
      distanceMeters = Math.round(Math.hypot(dx, dz));
      const angleToTarget = Math.atan2(dx, -dz);
      const carHeading = Math.atan2(playerForward.x, -playerForward.z);
      bearingRad = angleToTarget - carHeading;
    }

    const effectiveLimit = this.getDifficultyTimeLimit(mission);
    const timeRemainingSec =
      effectiveLimit > 0 ? Math.max(0, effectiveLimit - this.elapsedSec) : 0;

    return {
      missionId: mission.id,
      title: mission.title,
      kind: mission.kind,
      status: this.status,
      failReason: this.failReason,
      checkpointIndex: this.progress.checkpointIndex,
      totalCheckpoints: mission.checkpoints.length,
      lap: this.progress.lap,
      totalLaps: mission.laps ?? 1,
      racePosition: this.racePosition,
      totalRacers: this.totalRacers,
      timeRemainingSec,
      elapsedSec: this.elapsedSec,
      targetPosition,
      targetRadius: cp?.radius ?? 0,
      targetLabel: cp?.label ?? (mission.kind === 'cruise' ? 'Free Roam' : 'Complete'),
      distanceMeters,
      bearingRad,
      smashGoal: mission.targetSmashCount ?? 0,
      smashProgress: Math.max(0, this.lastSmashCount - this.baselineSmashed),
      objective: this.objective(mission, distanceMeters),
      wrongWay: this.status === 'active' && this.progress.wrongWay,
      split: this.eventRunning || this.resultShown ? this.split(mission) : null,
      resultShown: this.resultShown,
    };
  }

  /** The last gate's time, while it is news. */
  private split(mission: MissionDefinition): GateSplitHud | null {
    const gate = this.splits.length;
    if (gate === 0 || (this.status === 'active' && this.elapsedSec - this.splits[gate - 1] > SPLIT_SHOWN_SEC)) return null;
    const timeSec = this.splits[gate - 1];
    const best = (this.reference ?? this.bestRuns.get(mission.id)?.splits)?.[gate - 1];
    return { gate, label: mission.checkpoints[(gate - 1) % mission.checkpoints.length].label, timeSec, deltaSec: best === undefined ? null : timeSec - best };
  }

  /** The progress line of the kinds that have one. */
  private objective(mission: MissionDefinition, distanceMeters: number): MissionObjectiveHud | null {
    switch (mission.kind) {
      case 'delivery':
        return { label: 'Cargo', value: `${Math.ceil(this.cargo)}%`, meter: this.cargo / 100, danger: this.cargo < 35 };
      case 'stunt': {
        const goal = mission.targetScore ?? 1;
        return { label: 'Stunt score', value: `${Math.floor(this.stuntScore)} / ${goal}`, meter: Math.min(1, this.stuntScore / goal), danger: false };
      }
      case 'escape': {
        const need = mission.escapeSec ?? DEFAULT_ESCAPE_SEC;
        if (this.bustSec > 0) return { label: 'Busted in', value: `${(ESCAPE_BUST_SEC - this.bustSec).toFixed(1)}s`, meter: this.bustSec / ESCAPE_BUST_SEC, danger: true };
        if (this.escapeClearSec > 0) return { label: 'Lying low', value: `${this.escapeClearSec.toFixed(1)} / ${need}s`, meter: this.escapeClearSec / need, danger: false };
        return { label: 'Wanted', value: 'Lose the police', meter: null, danger: true };
      }
      case 'tail': {
        const tail = mission.tail;
        if (!tail) return null;
        if (this.tailCloseSec > 0) return { label: 'Too close', value: `${distanceMeters} m`, meter: this.tailCloseSec / TAIL_SPOTTED_SEC, danger: true };
        if (this.tailFarSec > 0) return { label: 'Losing them', value: `${distanceMeters} m`, meter: this.tailFarSec / TAIL_LOST_SEC, danger: true };
        return { label: 'Distance', value: `${distanceMeters} m (${Math.round(tail.minDistanceM)}-${Math.round(tail.maxDistanceM)})`, meter: null, danger: false };
      }
      default:
        return null;
    }
  }
}

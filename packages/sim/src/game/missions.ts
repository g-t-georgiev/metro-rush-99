import { MISSION_RULES } from './content/missionRules';
import { type ArrestResult, type CarClass, DEFAULT_DIFFICULTY, type DifficultyTier, type Level, type LevelEntity, type MissionKind, type MissionStep, type Scene } from '@metro/content';
import { racesOnline } from '@metro/shared';
import { Vec3 } from '../engine/math';
import type { CityRoadGraph } from './cityBake';
import { difficultyLevel } from './content/difficulty';
import { DEFAULT_LEVEL } from './content/levels';
import { limitOf, stepOf } from './mission/blocks';
import { type BestRuns, GateRun } from './mission/gateRun';
import { goalJudge } from './mission/goals';
import { freshCounters, type MissionCounters, type MissionMoment, type MissionRun } from './mission/judge';
import { limitJudge } from './mission/limits';
import { countForSmallGoals, type EventSmallGoal, type SmallGoalHud, type SmallGoalState, smallGoalState } from './mission/smallGoals';
import { courseExtras, type StageInfo, stagesOf, timeLimits } from './mission/stages';
import { pitAt, type PitGate } from './pits';
import { type RaceSetup, withSetup } from './raceSetup';
import type { SlalomGate } from './slalom';
import type { GateProgress, GateRules, GateTimes, RaceCourse } from './raceGates';

export { ESCAPE_BUST_SEC, TAIL_LOST_SEC, TAIL_SPOTTED_SEC } from './mission/limits';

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
  /** The checkpoints before the last may be taken in any order. */
  anyOrder?: boolean;
  hasRivals?: boolean;
  /** A class race: only cars of this class may enter, against rivals of the class. */
  carClass?: CarClass;
  targetSmashCount?: number;
  /** Delivery: cargo condition lost per point of car damage. */
  fragility?: number;
  /** Escape: cops on your tail at the start, and seconds unchased that count as away. */
  copCount?: number;
  escapeSec?: number;
  /** What the police do meanwhile, where it isn't what the kind says, and how many steps harder they are. */
  police?: Scene['police'];
  policeShift?: number;
  /** What an arrest leads to, where it isn't what the kind says. */
  arrest?: 'off' | ArrestResult;
  /** Stunt: points to reach. */
  targetScore?: number;
  /** Tail: the car to follow, from its own start along the checkpoints. */
  tail?: { prefab: string; start: { x: number; z: number; yawRad: number }; speedMs: number; maxDistanceM: number; minDistanceM: number };
  spawn: { x: number; y: number; z: number; yawRad: number };
  checkpoints: MissionCheckpoint[];
  /** Seconds each checkpoint adds to the time limit, by its number. */
  bonusSec?: readonly number[];
  /** Narrow gates between cones on the way; each one missed costs seconds. */
  slalom?: readonly SlalomGate[];
  /** Gates that repair the car, for whoever wants. */
  pits?: readonly PitGate[];
  /** `off`: nobody else drives in the streets. */
  traffic?: Scene['traffic'];
  /** More to try on the way; the event is won without them. */
  smallGoals?: readonly EventSmallGoal[];
  /** A mission of several steps: each as a definition of its own, driven in this order. */
  stages?: readonly MissionDefinition[];
  /** Which step this is, on one of those `stages`. */
  stage?: StageInfo;
  /** A race the player drew on the map (`ownRace.ts`): no win, no leaderboard, not online. */
  own?: boolean;
  /** The roads it leads along, leg by leg, where they are laid down (`CourseMission`). */
  roads?: ReadonlyArray<ReadonlyArray<{ x: number; z: number }>>;
  /** What the player chose differently from the race as it is in the level (`withSetup`). */
  setup?: RaceSetup;
  /** Its blocks as written, where they don't follow from the fields above. */
  blocks?: MissionStep;
}

/**
 * Why a mission failed: the clock ran out, the car was wrecked in a race that
 * allows no repairs, the cargo was ruined, the police made the arrest, or
 * the tailed car got away or spotted you.
 */
export type MissionFailReason = 'time' | 'wrecked' | 'cargo' | 'busted' | 'lost' | 'spotted';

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
  /** How fast the player drives, m/s, and whether on nitro. */
  speedMs: number;
  nitro: boolean;
  /** Cops chasing the player now. */
  copsChasing: number;
  /** A chasing cop is within arrest range while the player is slow. */
  copClose: boolean;
  /** Where the tailed car is, which stop it is driving to, and whether it has arrived. */
  tailTarget: { x: number; z: number; stopIndex: number; arrived: boolean } | null;
}

export function emptyWorldState(): MissionWorldState {
  return { damageTaken: 0, stuntPoints: 0, speedMs: 0, nitro: false, copsChasing: 0, copClose: false, tailTarget: null };
}

/** A mission kind's own progress line on the HUD: a label, a value and an optional meter (0..1). */
export interface MissionObjectiveHud {
  label: string;
  value: string;
  meter: number | null;
  /** The meter is a danger (arrest, losing the target), not progress. */
  danger: boolean;
}

/** Something happened on the course that the player is told: a checkpoint gave time, a slalom gate was passed or missed, the car was repaired. */
export type CourseNews = { what: 'bonus'; sec: number } | { what: 'slalom' } | { what: 'missed'; gates: number; sec: number } | { what: 'pit' };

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
  /** What the player chose for this race, if anything; it counts as no win then. */
  setup: RaceSetup | null;
  /** A race the player drew: no win either. */
  own: boolean;
  /** Whether it can be proposed as an online race. */
  racesOnline: boolean;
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
  /** More places that would count now, where checkpoints may be taken in any order. */
  otherTargets: readonly Readonly<{ x: number; z: number }>[];
  targetRadius: number;
  targetLabel: string;
  /** Seconds the target gives. */
  targetBonusSec: number;
  /** Pit gates of the event. */
  pits: readonly Readonly<{ x: number; z: number }>[];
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
  /** After practice, the time at every gate or of every lap; else empty. */
  allSplits: readonly GateSplitHud[];
  /** The time to beat: the ghost's in a time trial, else the player's own best; null without one. */
  timeToBeatSec: number | null;
  /** How far behind it (less than 0: ahead) the player was at the last gate; null before the first. */
  behindBestSec: number | null;
  /** Its small goals and how they stand; none where they don't count. */
  smallGoals: readonly SmallGoalHud[];
  /** The event is over and its result still stands on screen. */
  resultShown: boolean;
  /** Which step of a mission of several this is. */
  stage: StageInfo | null;
}

/** Plain-data copy of a MissionManager's progress (used to survive a world rebuild). */
export interface MissionProgressSnapshot extends Partial<MissionCounters> {
  missionId: string;
  /** The step being driven, in a mission of several. */
  stepId?: string;
  /** What the player chose for it. */
  setup?: RaceSetup;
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
  /** When each gate was passed; left out of the rewind buffer, whose manager still has them. */
  splits?: number[];
  /** Which gate each split was; left out, they were passed as listed. */
  gateOrder?: number[];
}

/** The mission clock starts the first step the player drives: on the throttle, or already rolling. */
export function playerStartedDriving(throttle: number, forwardSpeedMs: number): boolean {
  return throttle > 0.05 || Math.abs(forwardSpeedMs) > 1.5;
}

/** Height the car is dropped at over a mission's start marker. */
export const SPAWN_HEIGHT_M = 0.85;
/** Trigger radius for a checkpoint marker that gives none. */
export const DEFAULT_CHECKPOINT_RADIUS_M = MISSION_RULES.checkpointRadiusM;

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
    const places = {
      start: (id: string) => {
        const { at, yawRad } = marker(m.id, id);
        return { x: at[0], y: at[1] + SPAWN_HEIGHT_M, z: at[2], yawRad };
      },
      stop: (id: string): MissionCheckpoint => {
        const cp = marker(m.id, id);
        return { x: cp.at[0], z: cp.at[2], radius: cp.radius ?? DEFAULT_CHECKPOINT_RADIUS_M, label: cp.label ?? id, ...(cp.gate ? { gate: cp.gate } : {}) };
      },
      pit: (id: string): PitGate => {
        const { at, yawRad, radius = MISSION_RULES.pit.radiusM } = marker(m.id, id);
        return { x: at[0], z: at[2], yawRad, radius };
      },
    };
    const stages = stagesOf(m, places);
    const tailStart = m.tail ? marker(m.id, m.tail.start) : null;
    return {
      id: m.id,
      title: m.title,
      subtitle: m.subtitle ?? '',
      kind: m.kind,
      ...timeLimits(m.timeLimitSec),
      laps: m.laps,
      anyOrder: m.order === 'any',
      hasRivals: m.rivals,
      carClass: m.carClass,
      targetSmashCount: m.targetSmashCount,
      fragility: m.fragility,
      copCount: m.copCount,
      escapeSec: m.escapeSec,
      police: m.police,
      policeShift: m.policeShift,
      arrest: m.arrest,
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
      spawn: places.start(m.start),
      checkpoints: stages ? stages.flatMap((s) => s.checkpoints) : m.checkpoints.map(places.stop),
      ...courseExtras({ slalom: m.slalom, pits: m.pits, bonus: m.timeBonus }, m.checkpoints, places),
      ...(m.traffic ? { traffic: m.traffic } : {}),
      ...(m.smallGoals ? { smallGoals: m.smallGoals.map((g) => (g.type === 'lead' ? { type: g.type, gate: m.checkpoints.indexOf(g.at), label: places.stop(g.at).label } : g)) } : {}),
      ...(stages ? { stages } : {}),
    };
  });
}

/** Missions of the level the game loads (`content/levels/<id>/level.json`). */
export const CITY_MISSIONS: readonly MissionDefinition[] = missionsFromLevel(DEFAULT_LEVEL);

/** Free roam in a city with these missions: its `cruise`, or, without one, from where the first mission starts. */
export function freeRoamOf(missions: readonly MissionDefinition[]): MissionDefinition {
  return (
    missions.find((m) => m.kind === 'cruise') ?? { id: 'free-roam', title: 'Free Roam', subtitle: '', kind: 'cruise', timeLimitSec: 0, spawn: missions[0].spawn, checkpoints: [] }
  );
}

const NO_WORLD: MissionWorldState = emptyWorldState();

/**
 * Drives the mission the player is in. Its blocks (`stepOf`) say how each goal
 * and limit stands; only this class starts, wins or loses it.
 */
export class MissionManager {
  /**
   * Opens in free roam. Of a level's missions the `cruise` is no event: it says where free roam starts.
   * `graph` is the level's roads, which give each gate its direction and width.
   */
  constructor(
    missions: readonly MissionDefinition[] = CITY_MISSIONS,
    graph: CityRoadGraph | null = null,
  ) {
    if (missions.length === 0) throw new Error('MissionManager needs at least one mission');
    this.freeRoam = freeRoamOf(missions);
    this.events = missions.filter((m) => m.kind !== 'cruise');
    this.current = this.freeRoam;
    this.gates = new GateRun(graph);
    this.gates.onPassed = () => this.onCheckpointCleared?.();
  }

  /** Free roam as the thing being driven: no goals, no limits, only a start. */
  public readonly freeRoam: MissionDefinition;
  /** Everything there is to do in the city, in the level's order. */
  private readonly events: readonly MissionDefinition[];
  /** Finds a race the player drew in this city by its id. */
  public ownRace: ((id: string) => MissionDefinition | null) | null = null;
  /** The one last started: it can be rewound or started again also when it was deleted meanwhile. */
  private ownDriven: MissionDefinition | null = null;
  /** The event being driven or just over (the step of it, where it has several), else `freeRoam`. */
  private current: MissionDefinition;
  /** The one last started, for the next to follow on. */
  private lastEvent = -1;
  /**
   * 'idle' = staged on the start line, clock stopped. A mission goes 'active'
   * the first time the player drives (see step), so the timer never burns
   * while the player is still in a menu.
   */
  private status: 'idle' | 'active' | 'completed' | 'failed' = 'idle';
  private failReason: MissionFailReason | null = null;
  private readonly gates: GateRun;
  private elapsedSec = 0;
  private baselineSmashed = 0;
  private lastSmashCount = 0;
  private racePosition = 1;
  private totalRacers = 1;
  private readonly counters: MissionCounters = freshCounters();
  /** Where the car to follow was last step. */
  private tailPos: { x: number; z: number } | null = null;
  public difficulty: DifficultyTier = DEFAULT_DIFFICULTY;

  public onMissionCompleted: ((mission: MissionDefinition, elapsedSec: number, smashed: number, wonRace: boolean) => void) | null = null;
  public onCheckpointCleared: (() => void) | null = null;
  /** A step is done and the next one runs already. */
  public onStepCompleted: ((done: MissionDefinition, next: MissionDefinition) => void) | null = null;
  /** The step to begin a mission of several at (its id): the first one not finished yet, for whoever keeps that. */
  public resumeAt: ((mission: MissionDefinition) => string | null) | null = null;
  /** What is driven from now on, before anything of it is set up; free roam too. */
  public onChosen: ((mission: MissionDefinition) => void) | null = null;
  private enteredStep = false;
  /** Something to tell the player, as it happens. */
  public onCourseNews: ((news: CourseNews) => void) | null = null;
  /** A small goal was reached, or can no longer be. */
  public onSmallGoal: ((news: SmallGoalHud) => void) | null = null;
  /** How each stood in the last step. */
  private smallStates: SmallGoalState[] = [];
  /** Whether small goals count now: not in a race against other players or a ghost. */
  public smallGoalsCount = true;
  /** The pit gate the player is in, -1 for none; null where that is not known yet, so it does nothing. */
  private pit: number | null = null;
  private pitDue = false;

  /** Where the current mission is: staged, running, won or lost. */
  public get state(): 'idle' | 'active' | 'completed' | 'failed' {
    return this.status;
  }

  /** Whether an event is on; if not, the player is in free roam. */
  public get eventRunning(): boolean {
    return this.current !== this.freeRoam && (this.status === 'idle' || this.status === 'active');
  }

  /** The event is over and its result has not been put away yet. */
  public get resultShown(): boolean {
    return this.status === 'completed' || this.status === 'failed';
  }

  /** Leaves the event, over or not, for free roam; the car stays where it is. */
  public enterFreeRoam(): void {
    this.current = this.freeRoam;
    this.onChosen?.(this.current);
    this.restartCurrentMission(this.lastSmashCount);
  }

  /** Seconds on the current mission's clock. */
  public get elapsed(): number {
    return this.elapsedSec;
  }

  /** Where the event wants the player next, before its start and while it runs. */
  public get target(): MissionCheckpoint | null {
    return this.status === 'idle' || this.status === 'active' ? this.targetOf(this.run(this.getCurrentMission())) : null;
  }

  private targetOf(run: MissionRun): MissionCheckpoint | null {
    let cp: MissionCheckpoint | null = null;
    for (const goal of stepOf(run.mission)?.goals ?? []) cp ??= goalJudge(goal).target(run);
    return cp;
  }

  /** Checkpoints that would count now besides `target`, where they may be taken in any order. */
  public get otherTargets(): MissionCheckpoint[] {
    const mission = this.getCurrentMission();
    return this.eventRunning ? this.gates.others(mission).map((i) => mission.checkpoints[i]) : [];
  }

  /** How far through the current mission's gates the player is. */
  public get gateProgress(): Readonly<GateProgress> {
    return this.gates.progress;
  }

  /** The current mission's gates and the road between them. */
  public get course(): RaceCourse {
    return this.gates.course(this.getCurrentMission());
  }

  /** Gate times to compare with instead of this session's best run (a time trial's ghost); null for that best. */
  public setReferenceSplits(times: GateTimes | null): void {
    this.gates.reference = times;
  }

  /** Keeps best runs beyond this session. */
  public saveBestRuns(runs: BestRuns): void {
    this.gates.saved = runs;
  }

  /** Metres of the course the player has done, for the standings. */
  public playerCourseDistance({ x, y, z }: Readonly<Vec3>): number {
    return this.gates.distance(this.getCurrentMission(), x, z, y);
  }

  /** Every event and mission of the level, in its order; free roam is none. */
  public list(): readonly MissionDefinition[] {
    return this.events;
  }

  /** An event by its id, the player's own races among them. */
  public find(id: string): MissionDefinition | undefined {
    return this.events.find((m) => m.id === id) ?? this.ownRace?.(id) ?? (this.ownDriven?.id === id ? this.ownDriven : undefined);
  }

  public getCurrentMission(): MissionDefinition {
    return this.current;
  }

  public getDifficultyTimeLimit(mission: MissionDefinition): number {
    const exact = mission.timeLimitByTier?.[this.difficulty];
    if (exact !== undefined) return exact;
    if (mission.timeLimitSec <= 0) return 0;
    return Math.round(mission.timeLimitSec * difficultyLevel(this.difficulty).timeFactor);
  }

  /** The time limit with what the checkpoints passed so far have added; 0 for none. */
  private timeAllowed(mission: MissionDefinition): number {
    const limit = this.getDifficultyTimeLimit(mission);
    return limit > 0 && mission.bonusSec ? this.gates.order.reduce((sum, gate) => sum + this.bonusAt(mission, gate), limit) : limit;
  }

  private bonusAt({ bonusSec }: MissionDefinition, gate: number): number {
    return Math.round((bonusSec?.[gate] ?? 0) * difficultyLevel(this.difficulty).timeFactor);
  }

  /** `setup`: a race as the player wants it (`raceSetup`); left out, as it is in the level. */
  public startMissionById(id: string, currentPropsSmashed: number, setup?: RaceSetup): MissionDefinition {
    this.goTo(this.find(id), undefined, setup);
    return this.restartCurrentMission(currentPropsSmashed);
  }

  public cycleMission(currentPropsSmashed: number): MissionDefinition {
    this.goTo(this.events[(this.lastEvent + 1) % this.events.length]);
    return this.restartCurrentMission(currentPropsSmashed);
  }

  /** Makes an event the current one; none is free roam. */
  private goTo(event: MissionDefinition | undefined, stepId?: string, setup?: RaceSetup): void {
    const mission = event ?? this.freeRoam;
    const listed = this.events.indexOf(mission);
    if (listed >= 0) this.lastEvent = listed;
    if (mission.own) this.ownDriven = mission;
    const { stages } = mission;
    if (setup) {
      // A rewind comes back to the same race: its course is known.
      if (this.current.id !== mission.id || this.current.setup !== setup) this.current = withSetup(mission, setup);
    } else if (!stages) this.current = mission;
    else {
      const at = stepId ?? this.resumeAt?.(mission);
      this.current = stages.find((s) => s.stage?.id === at) ?? stages[0];
    }
    this.onChosen?.(this.current);
  }

  /** True once after the player drove straight on into the next step, whose scene is not set yet. */
  public takeEnteredStep(): boolean {
    const entered = this.enteredStep;
    this.enteredStep = false;
    return entered;
  }

  /** True once after the player drove into a pit gate: whoever steps the car repairs it. */
  public takePit(): boolean {
    const due = this.pitDue;
    this.pitDue = false;
    return due;
  }

  /** The next `count` slalom gates to drive through, of those that count by now. */
  public slalomAhead(count: number): readonly SlalomGate[] {
    const { slalom } = this.current;
    const { slalomNext } = this.counters;
    return slalom && this.eventRunning ? slalom.slice(slalomNext, slalomNext + count).filter((g) => g.stops <= this.gateProgress.checkpointIndex) : [];
  }

  /** The steps after the one being driven, in a mission of several. */
  public get laterSteps(): readonly MissionDefinition[] {
    const { id, stage } = this.current;
    return stage ? (this.events.find((m) => m.id === id)?.stages?.slice(stage.index + 1) ?? []) : [];
  }

  /** The player tries again: from the start, or from that of the step they failed. A mission done to the end begins anew. */
  public retry(currentPropsSmashed: number): MissionDefinition {
    const { id, stage } = this.current;
    if (stage && this.status === 'completed') this.goTo(this.find(id));
    return this.restartCurrentMission(currentPropsSmashed);
  }

  /** From the start again; in a mission of several steps, of the step being driven. */
  public restartCurrentMission(currentPropsSmashed: number): MissionDefinition {
    const mission = this.getCurrentMission();
    this.enteredStep = false;
    this.pit = null;
    this.pitDue = false;
    this.gates.reset();
    this.elapsedSec = 0;
    this.baselineSmashed = currentPropsSmashed;
    this.lastSmashCount = currentPropsSmashed;
    this.status = 'idle';
    this.failReason = null;
    this.racePosition = 1;
    this.totalRacers = mission.hasRivals ? (mission.setup?.opponents ?? 3) + 1 : 1;
    Object.assign(this.counters, freshCounters());
    this.smallStates = this.smallGoals().map(({ state }) => state);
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
    out.splits = [...this.gates.splits];
    out.gateOrder = [...this.gates.order];
    return out;
  }

  public snapshotInto(out: MissionProgressSnapshot): void {
    out.missionId = this.current.id;
    out.stepId = this.current.stage?.id;
    out.setup = this.current.setup;
    out.status = this.status;
    out.failReason = this.failReason;
    out.checkpointIndex = this.gates.progress.checkpointIndex;
    out.currentLap = this.gates.progress.lap;
    out.elapsedSec = this.elapsedSec;
    out.baselineSmashed = this.baselineSmashed;
    out.lastSmashCount = this.lastSmashCount;
    out.racePosition = this.racePosition;
    out.totalRacers = this.totalRacers;
    out.difficulty = this.difficulty;
    Object.assign(out, this.counters);
  }

  public restore(s: MissionProgressSnapshot): void {
    const event = this.find(s.missionId);
    if (!event && s.missionId !== this.freeRoam.id) return;
    this.goTo(event, s.stepId, s.setup);
    this.status = s.status;
    this.failReason = s.failReason ?? (s.status === 'failed' ? 'time' : null);
    this.gates.restore(this.current, s.checkpointIndex, s.currentLap, s.status === 'completed', s.splits ? { splits: s.splits, order: s.gateOrder } : null);
    this.elapsedSec = s.elapsedSec;
    this.pit = null;
    this.pitDue = false;
    this.baselineSmashed = s.baselineSmashed;
    this.lastSmashCount = s.lastSmashCount;
    this.racePosition = s.racePosition;
    this.totalRacers = s.totalRacers;
    this.difficulty = s.difficulty;
    const fresh = freshCounters();
    for (const key of Object.keys(fresh) as (keyof MissionCounters)[]) this.counters[key] = s[key] ?? fresh[key];
    this.smallStates = this.smallGoals().map(({ state }) => state);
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
    return this.gates.passed(this.getCurrentMission());
  }

  public step(
    playerPos: Readonly<Vec3>,
    _playerForward: Readonly<Vec3>,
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

    const step = stepOf(mission);
    if (this.status !== 'active' || !step) return;

    // Where a wreck ends the mission it does so on the spot; elsewhere the car is repaired and goes on.
    const wreck = playerWrecked && limitOf(mission, 'wreck');
    if (wreck) {
      this.fail(wreck.result);
      return;
    }

    const now: MissionMoment = { pos: playerPos, dt, fromSec: this.elapsedSec, world };
    this.elapsedSec += dt;
    const allowed = this.timeAllowed(mission);
    const goals = step.goals.map((goal) => ({ goal, judge: goalJudge(goal) }));
    // Once the time is up, only a finish line crossed within this very step still counts.
    if (allowed > 0 && this.elapsedSec >= allowed && !goals.some(({ judge }) => judge.timed)) {
      this.fail('time');
      return;
    }

    const inPit = pitAt(mission.pits, playerPos.x, playerPos.z);
    if (inPit >= 0 && this.pit !== null && inPit !== this.pit) {
      this.pitDue = true;
      this.onCourseNews?.({ what: 'pit' });
    }
    this.pit = inPit;

    const run = this.run(mission);
    const { slalomNext, slalomMissed } = this.counters;
    const gatesBefore = this.gates.order.length;
    for (const { judge } of goals) judge.watch?.(run, now);
    this.tailPos = run.tailPos;
    const reasons = step.limits.flatMap((limit) => limitJudge(limit)?.broken(limit, run, now) ?? []);
    if (reasons.length > 0) {
      this.fail(reasons[0]);
      return;
    }

    const times = goals.map(({ goal, judge }) => judge.reached(goal, run, now));
    const reached = times.filter((time) => time !== null);
    const doneAt = reached.length === times.length ? Math.max(...reached) : step.need === 'any' && reached.length > 0 ? Math.min(...reached) : null;
    this.elapsedSec += run.penaltySec;
    this.tellNews(mission, slalomNext, slalomMissed, gatesBefore);
    // The checkpoints passed in this step may have given time.
    const until = this.timeAllowed(mission) || Infinity;
    this.watchSmallGoals(run, now, this.gates.order.slice(gatesBefore));
    if (doneAt !== null && doneAt < until) {
      this.elapsedSec = doneAt;
      const won = !mission.hasRivals || this.racePosition === 1 || !goals.some(({ judge }) => judge.raced);
      const next = won ? this.stepAfter(mission) : null;
      if (next) this.goOn(mission, next);
      else this.complete(mission, won);
    } else if (this.elapsedSec >= until) this.fail('time');
  }

  /** How the event's small goals stand; none where they don't count. */
  public smallGoals(): SmallGoalHud[] {
    const { smallGoals } = this.current;
    if (!smallGoals || !this.smallGoalsCount) return [];
    const run = this.run(this.current);
    return smallGoals.map((goal) => ({ goal, state: smallGoalState(goal, run) }));
  }

  private watchSmallGoals(run: MissionRun, now: MissionMoment, gates: readonly number[]): void {
    const { smallGoals } = run.mission;
    if (!smallGoals || !this.smallGoalsCount) return;
    countForSmallGoals(smallGoals, run, now, gates, this.racePosition === 1);
    smallGoals.forEach((goal, i) => {
      const state = smallGoalState(goal, run);
      const before = this.smallStates[i];
      this.smallStates[i] = state;
      if (before && state !== before) this.onSmallGoal?.({ goal, state });
    });
  }

  private tellNews(mission: MissionDefinition, slalomNext: number, slalomMissed: number, gatesBefore: number): void {
    if (!this.onCourseNews) return;
    const missed = this.counters.slalomMissed - slalomMissed;
    if (missed > 0) this.onCourseNews({ what: 'missed', gates: missed, sec: missed * MISSION_RULES.slalom.missedSec });
    else if (this.counters.slalomNext > slalomNext) this.onCourseNews({ what: 'slalom' });
    const sec = this.gates.order.slice(gatesBefore).reduce((sum, gate) => sum + this.bonusAt(mission, gate), 0);
    if (sec > 0 && !this.gates.progress.finished) this.onCourseNews({ what: 'bonus', sec });
  }

  /** The current run as its blocks see it. */
  private run(mission: MissionDefinition): MissionRun {
    return {
      mission,
      gates: this.gates,
      counters: this.counters,
      difficulty: this.difficulty,
      elapsedSec: this.elapsedSec,
      penaltySec: 0,
      smashed: this.lastSmashCount - this.baselineSmashed,
      finished: this.status === 'completed',
      tailPos: this.tailPos,
    };
  }

  private stepAfter({ id, stage }: MissionDefinition): MissionDefinition | null {
    return stage ? (this.events.find((m) => m.id === id)?.stages?.[stage.index + 1] ?? null) : null;
  }

  /** The next step starts at once, from wherever the car is, with its own clock and counts. */
  private goOn(done: MissionDefinition, next: MissionDefinition): void {
    this.gates.keepIfBest(done, this.elapsedSec);
    this.current = next;
    this.restartCurrentMission(this.lastSmashCount);
    this.status = 'active';
    this.enteredStep = true;
    this.onStepCompleted?.(done, next);
  }

  private complete(mission: MissionDefinition, won: boolean): void {
    this.status = 'completed';
    this.gates.keepIfBest(mission, this.elapsedSec);
    this.onMissionCompleted?.(mission, this.elapsedSec, this.lastSmashCount - this.baselineSmashed, won);
  }

  private fail(reason: MissionFailReason): void {
    this.status = 'failed';
    this.failReason = reason;
  }

  public getHudState(playerPos: Readonly<Vec3>, playerForward: Readonly<Vec3>): MissionHudState {
    const mission = this.getCurrentMission();
    const run = this.run(mission);
    const goals = stepOf(mission)?.goals ?? [];
    const cp = this.targetOf(run);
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

    const effectiveLimit = this.timeAllowed(mission);
    const timeRemainingSec =
      effectiveLimit > 0 ? Math.max(0, effectiveLimit - this.elapsedSec) : 0;

    return {
      missionId: mission.id,
      title: mission.title,
      kind: mission.kind,
      setup: mission.setup ?? null,
      own: mission.own ?? false,
      racesOnline: racesOnline(mission),
      status: this.status,
      failReason: this.failReason,
      checkpointIndex: this.gates.progress.checkpointIndex,
      totalCheckpoints: mission.checkpoints.length,
      lap: this.gates.progress.lap,
      totalLaps: mission.laps ?? 1,
      racePosition: this.racePosition,
      totalRacers: this.totalRacers,
      timeRemainingSec,
      elapsedSec: this.elapsedSec,
      targetPosition,
      otherTargets: this.otherTargets,
      targetRadius: cp?.radius ?? 0,
      targetBonusSec: cp ? this.bonusAt(mission, mission.checkpoints.indexOf(cp)) : 0,
      pits: this.eventRunning ? (mission.pits ?? []) : [],
      targetLabel: cp?.label ?? (goals.length === 0 ? 'Free Roam' : 'Complete'),
      distanceMeters,
      bearingRad,
      smashGoal: mission.targetSmashCount ?? 0,
      smashProgress: Math.max(0, this.lastSmashCount - this.baselineSmashed),
      objective: this.objective(run, distanceMeters),
      wrongWay: this.status === 'active' && this.gates.progress.wrongWay,
      split: this.eventRunning || this.resultShown ? this.gates.split(mission, this.elapsedSec, this.status === 'active') : null,
      allSplits: this.status === 'completed' && mission.setup?.practice ? this.gates.allSplits(mission) : [],
      timeToBeatSec: this.eventRunning || this.resultShown ? this.gates.timeToBeat(mission) : null,
      behindBestSec: this.eventRunning || this.resultShown ? this.gates.behindBest(mission) : null,
      smallGoals: this.eventRunning || this.resultShown ? this.smallGoals() : [],
      resultShown: this.resultShown,
      stage: mission.stage ?? null,
    };
  }

  /** The line of the block with something to say: a limit in danger before a goal under way. */
  private objective(run: MissionRun, distanceM: number): MissionObjectiveHud | null {
    const step = stepOf(run.mission);
    for (const limit of step?.limits ?? []) {
      const line = limitJudge(limit)?.hud?.(limit, run, distanceM);
      if (line) return line;
    }
    for (const goal of step?.goals ?? []) {
      const line = goalJudge(goal).hud?.(goal, run, distanceM);
      if (line) return line;
    }
    return null;
  }
}

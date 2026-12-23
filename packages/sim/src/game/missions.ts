import type { CarClass, DifficultyTier, Level, LevelEntity, MissionKind } from '@metro/content';
import { Vec3 } from '../engine/math';
import { DEFAULT_LEVEL } from './content/levels';

export type { DifficultyTier, MissionKind };

export interface MissionCheckpoint {
  x: number;
  z: number;
  radius: number;
  label: string;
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
export const ESCAPE_BUST_SEC = 3;
/** Escape: the chase counts from this long after the start, so the cops have time to get going. */
const ESCAPE_GRACE_SEC = 3;
/** Tail: seconds too far away before the car is lost, and too close before you are spotted. */
export const TAIL_LOST_SEC = 6;
export const TAIL_SPOTTED_SEC = 3;
const DEFAULT_FRAGILITY = 1.5;
export const DEFAULT_ESCAPE_SEC = 10;
/** Cops sent after the player in an escape mission whose file gives no count. */
export const DEFAULT_ESCAPE_COPS = 3;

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
}

/** The mission clock starts the first step the player drives: on the throttle, or already rolling. */
export function playerStartedDriving(throttle: number, forwardSpeedMs: number): boolean {
  return throttle > 0.05 || Math.abs(forwardSpeedMs) > 1.5;
}

/** Height the car is dropped at over a mission's start marker. */
const SPAWN_HEIGHT_M = 0.85;
/** Trigger radius for a checkpoint marker that gives none. */
export const DEFAULT_CHECKPOINT_RADIUS_M = 14;
/** Time-limit scale per tier when a mission gives one base limit. */
const TIER_TIME_SCALE: Record<DifficultyTier, number> = { amateur: 1.18, professional: 0.88 };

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
      timeLimitSec: typeof limit === 'number' ? limit : (limit.amateur ?? limit.professional ?? 0),
      timeLimitByTier: typeof limit === 'number' ? undefined : limit,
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
        return { x: cp.at[0], z: cp.at[2], radius: cp.radius ?? DEFAULT_CHECKPOINT_RADIUS_M, label: cp.label ?? id };
      }),
    };
  });
}

/** Missions of the level the game loads (`content/levels/<id>/level.json`). */
export const CITY_MISSIONS: readonly MissionDefinition[] = missionsFromLevel(DEFAULT_LEVEL);

const NO_WORLD: MissionWorldState = emptyWorldState();

export class MissionManager {
  constructor(private readonly missions: readonly MissionDefinition[] = CITY_MISSIONS) {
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
  private checkpointIndex = 0;
  private currentLap = 1;
  private elapsedSec = 0;
  private baselineSmashed = 0;
  private lastSmashCount = 0;
  private racePosition = 1;
  private totalRacers = 1;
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
  public difficulty: DifficultyTier = 'amateur';

  public onMissionCompleted: ((mission: MissionDefinition, elapsedSec: number, smashed: number, wonRace: boolean) => void) | null = null;
  public onCheckpointCleared: (() => void) | null = null;

  /** Where the current mission is: staged, running, won or lost. */
  public get state(): 'idle' | 'active' | 'completed' | 'failed' {
    return this.status;
  }

  /** Seconds on the current mission's clock. */
  public get elapsed(): number {
    return this.elapsedSec;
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
    return Math.round(mission.timeLimitSec * TIER_TIME_SCALE[this.difficulty]);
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
    this.checkpointIndex = 0;
    this.currentLap = 1;
    this.elapsedSec = 0;
    this.baselineSmashed = currentPropsSmashed;
    this.lastSmashCount = currentPropsSmashed;
    this.status = 'idle';
    this.failReason = null;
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
    return out;
  }

  public snapshotInto(out: MissionProgressSnapshot): void {
    out.missionId = this.getCurrentMission().id;
    out.status = this.status;
    out.failReason = this.failReason;
    out.checkpointIndex = this.checkpointIndex;
    out.currentLap = this.currentLap;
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
  }

  public restore(s: MissionProgressSnapshot): void {
    const idx = this.missions.findIndex((m) => m.id === s.missionId);
    if (idx < 0) return;
    this.currentMissionIndex = idx;
    this.status = s.status;
    this.failReason = s.failReason ?? (s.status === 'failed' ? 'time' : null);
    // A level reloaded from the editor may have fewer checkpoints than when the snapshot was taken.
    this.checkpointIndex = Math.min(s.checkpointIndex, this.missions[idx].checkpoints.length);
    this.currentLap = s.currentLap;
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
    const mission = this.getCurrentMission();
    const totalPerLap = Math.max(1, mission.checkpoints.length);
    return (this.currentLap - 1) * totalPerLap + this.checkpointIndex;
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

    this.elapsedSec += dt;

    const effectiveLimit = this.getDifficultyTimeLimit(mission);
    if (effectiveLimit > 0 && this.elapsedSec >= effectiveLimit) {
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
      this.checkpointIndex = Math.min(t.stopIndex, mission.checkpoints.length);
      const dist = Math.hypot(playerPos.x - t.x, playerPos.z - t.z);
      this.tailFarSec = dist > tail.maxDistanceM ? this.tailFarSec + dt : Math.max(0, this.tailFarSec - dt * 2);
      this.tailCloseSec = dist < tail.minDistanceM ? this.tailCloseSec + dt : Math.max(0, this.tailCloseSec - dt);
      if (this.tailFarSec >= TAIL_LOST_SEC) this.fail('lost');
      else if (this.tailCloseSec >= TAIL_SPOTTED_SEC) this.fail('spotted');
      else if (t.arrived && dist <= tail.maxDistanceM) this.complete(mission, currentPropsSmashed);
      return;
    }

    if (mission.kind === 'delivery') {
      this.cargo = Math.max(0, this.cargo - world.damageTaken * (mission.fragility ?? DEFAULT_FRAGILITY));
      if (this.cargo <= 0) {
        this.fail('cargo');
        return;
      }
    }

    if (mission.kind === 'rampage') {
      const smashedDelta = currentPropsSmashed - this.baselineSmashed;
      if (smashedDelta >= (mission.targetSmashCount ?? 15)) {
        this.status = 'completed';
        this.onMissionCompleted?.(mission, this.elapsedSec, smashedDelta, true);
      }
      return;
    }

    const cp = mission.checkpoints[this.checkpointIndex];
    if (cp) {
      const dist = Math.hypot(playerPos.x - cp.x, playerPos.z - cp.z);
      if (dist <= cp.radius) {
        this.checkpointIndex++;
        this.onCheckpointCleared?.();

        if (this.checkpointIndex >= mission.checkpoints.length) {
          const totalLaps = mission.laps ?? 1;
          if (this.currentLap < totalLaps) {
            this.currentLap++;
            this.checkpointIndex = 0;
          } else {
            this.status = 'completed';
            const wonRace = !mission.hasRivals || this.racePosition === 1;
            this.onMissionCompleted?.(
              mission,
              this.elapsedSec,
              currentPropsSmashed - this.baselineSmashed,
              wonRace,
            );
          }
        }
      }
    }
    void playerForward;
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
    const stop = noTarget ? null : (mission.checkpoints[this.checkpointIndex] ?? null);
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
      checkpointIndex: this.checkpointIndex,
      totalCheckpoints: mission.checkpoints.length,
      lap: this.currentLap,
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
    };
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

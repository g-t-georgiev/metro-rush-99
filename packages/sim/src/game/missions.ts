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
  spawn: { x: number; y: number; z: number; yawRad: number };
  checkpoints: MissionCheckpoint[];
}

/** Why a mission failed: the clock ran out, or the car was wrecked in a race that allows no repairs. */
export type MissionFailReason = 'time' | 'wrecked';

/** Mission kinds where a wreck ends the run at once; circuit and cruise tow and repair instead. */
const WRECK_FAILS: ReadonlySet<MissionKind> = new Set<MissionKind>(['blitz', 'checkpoint']);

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
    return mission;
  }

  public snapshot(): MissionProgressSnapshot {
    return {
      missionId: this.getCurrentMission().id,
      status: this.status,
      failReason: this.failReason,
      checkpointIndex: this.checkpointIndex,
      currentLap: this.currentLap,
      elapsedSec: this.elapsedSec,
      baselineSmashed: this.baselineSmashed,
      lastSmashCount: this.lastSmashCount,
      racePosition: this.racePosition,
      totalRacers: this.totalRacers,
      difficulty: this.difficulty,
    };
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
      this.fail('wrecked');
      return;
    }

    this.elapsedSec += dt;

    const effectiveLimit = this.getDifficultyTimeLimit(mission);
    if (effectiveLimit > 0 && this.elapsedSec >= effectiveLimit) {
      this.fail('time');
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

  private fail(reason: MissionFailReason): void {
    this.status = 'failed';
    this.failReason = reason;
  }

  public getHudState(playerPos: Readonly<Vec3>, playerForward: Readonly<Vec3>): MissionHudState {
    const mission = this.getCurrentMission();
    const cp = mission.checkpoints[this.checkpointIndex] ?? null;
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
    };
  }
}

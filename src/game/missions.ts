import { Vec3 } from '../engine/math';

export type MissionKind = 'cruise' | 'blitz' | 'checkpoint' | 'circuit' | 'rampage';
export type DifficultyTier = 'amateur' | 'professional';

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
  timeLimitSec: number; // 0 = unlimited
  laps?: number;
  hasRivals?: boolean;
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

export const CITY_MISSIONS: readonly MissionDefinition[] = [
  {
    id: 'blitz-harbor-dash',
    title: 'Harbor Drawbridge Blitz',
    subtitle: 'Beat the clock from Downtown across the Harbor Drawbridge to Pier Gate.',
    kind: 'blitz',
    timeLimitSec: 45,
    spawn: { x: -30, y: 0.85, z: 60, yawRad: -Math.PI * 0.5 },
    checkpoints: [
      { x: 148, z: 60, radius: 13, label: 'Drawbridge Approach' },
      { x: 260, z: 60, radius: 15, label: 'Harbor Pier Finish' },
    ],
  },
  {
    id: 'checkpoint-midtown-loop',
    title: 'Midtown Checkpoint Race',
    subtitle: 'Open-city street sprint vs 3 Rival Drivers through Downtown, Harbor, and Park.',
    kind: 'checkpoint',
    timeLimitSec: 105,
    hasRivals: true,
    spawn: { x: -30, y: 0.85, z: -30, yawRad: 0 },
    checkpoints: [
      { x: -120, z: -120, radius: 14, label: 'Financial Plaza' },
      { x: 60, z: -120, radius: 14, label: 'North Bridge Entry' },
      { x: 260, z: -30, radius: 15, label: 'Harbor Boulevard' },
      { x: 58, z: 60, radius: 17, label: 'Central Park Crossing' },
    ],
  },
  {
    id: 'circuit-downtown-gp',
    title: 'Downtown L-Loop Circuit',
    subtitle: '2-lap closed-avenue circuit underneath the Elevated L track vs 3 Rival Drivers.',
    kind: 'circuit',
    timeLimitSec: 120,
    laps: 2,
    hasRivals: true,
    spawn: { x: -120, y: 0.85, z: 60, yawRad: Math.PI * 0.5 },
    checkpoints: [
      { x: -210, z: 60, radius: 14, label: 'West Loop Turn' },
      { x: -210, z: -120, radius: 14, label: 'North-West Corner' },
      { x: -30, z: -120, radius: 14, label: 'Downtown North Straight' },
      { x: -30, z: 60, radius: 14, label: 'Central Plaza Hairpin' },
    ],
  },
  {
    id: 'rampage-street-sweep',
    title: 'Street Sweep Rampage',
    subtitle: 'Smash 15 hydrants, streetlamps, crates, or barrels in 60 seconds.',
    kind: 'rampage',
    timeLimitSec: 60,
    targetSmashCount: 15,
    spawn: { x: -120, y: 0.85, z: 105, yawRad: Math.PI },
    checkpoints: [{ x: -120, z: 185, radius: 18, label: 'Civic Crate Stack' }],
  },
  {
    id: 'cruise-free-roam',
    title: 'Midtown Free Cruise',
    subtitle: 'Explore downtown alleys, Elevated L tracks, Central Park jumps, and harbor bridges.',
    kind: 'cruise',
    timeLimitSec: 0,
    spawn: { x: -30, y: 0.85, z: 60, yawRad: -Math.PI * 0.5 },
    checkpoints: [],
  },
];

export class MissionManager {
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

  public getCurrentMission(): MissionDefinition {
    return CITY_MISSIONS[this.currentMissionIndex];
  }

  public getDifficultyTimeLimit(mission: MissionDefinition): number {
    if (mission.timeLimitSec <= 0) return 0;
    return this.difficulty === 'amateur'
      ? Math.round(mission.timeLimitSec * 1.18)
      : Math.round(mission.timeLimitSec * 0.88);
  }

  public startMissionById(id: string, currentPropsSmashed: number): MissionDefinition {
    const idx = CITY_MISSIONS.findIndex((m) => m.id === id);
    this.currentMissionIndex = idx >= 0 ? idx : 0;
    return this.restartCurrentMission(currentPropsSmashed);
  }

  public cycleMission(currentPropsSmashed: number): MissionDefinition {
    this.currentMissionIndex = (this.currentMissionIndex + 1) % CITY_MISSIONS.length;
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
    const idx = CITY_MISSIONS.findIndex((m) => m.id === s.missionId);
    if (idx < 0) return;
    this.currentMissionIndex = idx;
    this.status = s.status;
    this.failReason = s.failReason ?? (s.status === 'failed' ? 'time' : null);
    this.checkpointIndex = s.checkpointIndex;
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

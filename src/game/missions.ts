import { Vec3 } from '../engine/math';

export type MissionKind = 'cruise' | 'blitz' | 'checkpoint' | 'rampage';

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
  timeLimitSec: number; // 0 = unlimited (Cruise)
  targetSmashCount?: number;
  spawn: { x: number; y: number; z: number; yawRad: number };
  checkpoints: MissionCheckpoint[];
}

export interface MissionHudState {
  missionId: string;
  title: string;
  kind: MissionKind;
  status: 'idle' | 'active' | 'completed' | 'failed';
  checkpointIndex: number;
  totalCheckpoints: number;
  timeRemainingSec: number;
  elapsedSec: number;
  targetPosition: Vec3 | null;
  targetRadius: number;
  targetLabel: string;
  distanceMeters: number;
  bearingRad: number; // Relative angle for compass/indicator
  smashGoal: number;
  smashProgress: number;
}

export const CITY_MISSIONS: readonly MissionDefinition[] = [
  {
    id: 'blitz-harbor-dash',
    title: 'Harbor Drawbridge Blitz',
    subtitle: 'Race from Downtown Avenue across the Harbor Drawbridge to Pier Gate.',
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
    title: 'Midtown Shortcut Circuit',
    subtitle: 'Clear 4 open-route city checkpoints through Downtown, Park, and Harbor.',
    kind: 'checkpoint',
    timeLimitSec: 90,
    spawn: { x: -30, y: 0.85, z: -30, yawRad: 0 },
    checkpoints: [
      { x: -120, z: -120, radius: 13, label: 'Financial Plaza' },
      { x: 60, z: -120, radius: 13, label: 'North Bridge Entry' },
      { x: 260, z: -30, radius: 14, label: 'Harbor Boulevard' },
      { x: 58, z: 60, radius: 16, label: 'Central Park Fountain' },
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
    checkpoints: [
      { x: -120, z: 185, radius: 18, label: 'Civic Crate Stack' },
    ],
  },
  {
    id: 'cruise-free-roam',
    title: 'Midtown Free Cruise',
    subtitle: 'Explore downtown alleys, Central Park jumps, and the waterfront drawbridge.',
    kind: 'cruise',
    timeLimitSec: 0,
    spawn: { x: -30, y: 0.85, z: 60, yawRad: -Math.PI * 0.5 },
    checkpoints: [],
  },
];

export class MissionManager {
  private currentMissionIndex = 0;
  private status: 'idle' | 'active' | 'completed' | 'failed' = 'active';
  private checkpointIndex = 0;
  private elapsedSec = 0;
  private baselineSmashed = 0;
  private lastSmashCount = 0;

  public onMissionCompleted: ((mission: MissionDefinition, elapsedSec: number, smashed: number) => void) | null = null;

  public getCurrentMission(): MissionDefinition {
    return CITY_MISSIONS[this.currentMissionIndex];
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
    this.checkpointIndex = 0;
    this.elapsedSec = 0;
    this.baselineSmashed = currentPropsSmashed;
    this.lastSmashCount = currentPropsSmashed;
    this.status = 'active';
    return this.getCurrentMission();
  }

  public step(
    playerPos: Readonly<Vec3>,
    playerForward: Readonly<Vec3>,
    currentPropsSmashed: number,
    dt: number,
  ): void {
    const mission = this.getCurrentMission();
    this.lastSmashCount = currentPropsSmashed;

    if (this.status !== 'active' || mission.kind === 'cruise') {
      return;
    }

    this.elapsedSec += dt;

    if (mission.timeLimitSec > 0 && this.elapsedSec >= mission.timeLimitSec) {
      this.status = 'failed';
      return;
    }

    if (mission.kind === 'rampage') {
      const smashedDelta = currentPropsSmashed - this.baselineSmashed;
      if (smashedDelta >= (mission.targetSmashCount ?? 15)) {
        this.status = 'completed';
        this.onMissionCompleted?.(mission, this.elapsedSec, smashedDelta);
      }
      return;
    }

    // Blitz & Checkpoint modes
    const cp = mission.checkpoints[this.checkpointIndex];
    if (cp) {
      const dist = Math.hypot(playerPos.x - cp.x, playerPos.z - cp.z);
      if (dist <= cp.radius) {
        this.checkpointIndex++;
        if (this.checkpointIndex >= mission.checkpoints.length) {
          this.status = 'completed';
          this.onMissionCompleted?.(
            mission,
            this.elapsedSec,
            currentPropsSmashed - this.baselineSmashed,
          );
        }
      }
    }
    void playerForward;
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

    const timeRemainingSec =
      mission.timeLimitSec > 0 ? Math.max(0, mission.timeLimitSec - this.elapsedSec) : 0;

    return {
      missionId: mission.id,
      title: mission.title,
      kind: mission.kind,
      status: this.status,
      checkpointIndex: this.checkpointIndex,
      totalCheckpoints: mission.checkpoints.length,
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

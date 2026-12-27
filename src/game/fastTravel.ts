import { clamp, lerp, vec3, Vec3 } from '@metro/sim/engine/math';

export interface FastTravelTarget {
  x: number;
  z: number;
  yawRad: number;
  label?: string;
}

export interface FastTravelReadiness {
  ready: boolean;
  progress: number;
}

export type FastTravelPhase = 'idle' | 'swooping_out' | 'staging_spawn' | 'swooping_in';

export interface FastTravelCameraPose {
  active: boolean;
  position: Vec3;
  target: Vec3;
  fovDeg: number;
}

const SWOOP_OUT_SEC = 0.62;
const SWOOP_IN_SEC = 0.68;
const MAX_STAGING_WAIT_SEC = 1.45;
const MIN_STAGING_DWELL_SEC = 0.16;

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Coordinates the 1-3 second Fast Travel visual transition (aerial camera swoop +
 * fade-to-black) while blocking spawn drop ONLY until target road/collision sectors
 * and low/medium texture mips satisfy the Minimum-Viable Readiness Gate.
 */
export class FastTravelController {
  public phase: FastTravelPhase = 'idle';
  public fade = 0;
  public target: FastTravelTarget | null = null;
  public readinessProgress = 0;

  private phaseTimer = 0;
  private originPos = vec3.create();
  private droppedPos = vec3.create();
  private camPos = vec3.create();
  private camTarget = vec3.create();
  private fovDeg = 68;

  public get active(): boolean {
    return this.phase !== 'idle';
  }

  public start(target: FastTravelTarget, originPos: Readonly<Vec3>): void {
    this.target = { ...target };
    vec3.copy(this.originPos, originPos);
    vec3.set(this.droppedPos, target.x, 0.5, target.z);
    this.phase = 'swooping_out';
    this.phaseTimer = 0;
    this.fade = 0;
    this.readinessProgress = 0;
  }

  public cancel(): void {
    this.phase = 'idle';
    this.fade = 0;
    this.target = null;
    this.phaseTimer = 0;
    this.readinessProgress = 0;
  }

  /**
   * Advances the fast-travel transition. Invokes `onCommitDrop` exactly once when
   * minimum-viable readiness passes, returning the landed world pose for `swooping_in`.
   */
  public update(
    dt: number,
    checkReadiness: (x: number, z: number) => FastTravelReadiness,
    onCommitDrop: (target: FastTravelTarget) => Vec3,
  ): FastTravelCameraPose {
    if (this.phase === 'idle' || !this.target) {
      return { active: false, position: this.camPos, target: this.camTarget, fovDeg: 62 };
    }

    const stepDt = Math.min(0.05, Math.max(0.001, dt));
    this.phaseTimer += stepDt;

    if (this.phase === 'swooping_out') {
      const u = clamp(this.phaseTimer / SWOOP_OUT_SEC, 0, 1);
      const ease = smoothstep(u);
      // Rise skyward while drifting slightly toward destination.
      const mx = lerp(this.originPos.x, this.target.x, ease * 0.25);
      const mz = lerp(this.originPos.z, this.target.z, ease * 0.25);
      const height = lerp(this.originPos.y + 4.5, this.originPos.y + 72, ease);
      vec3.set(this.camPos, mx, height, mz + lerp(8, 22, ease));
      vec3.set(this.camTarget, lerp(this.originPos.x, this.target.x, ease * 0.35), this.originPos.y, lerp(this.originPos.z, this.target.z, ease * 0.35));
      this.fovDeg = lerp(64, 78, ease);
      this.fade = smoothstep(clamp((u - 0.15) / 0.85, 0, 1));

      if (u >= 1) {
        this.phase = 'staging_spawn';
        this.phaseTimer = 0;
        this.fade = 1;
      }
      return { active: true, position: this.camPos, target: this.camTarget, fovDeg: this.fovDeg };
    }

    if (this.phase === 'staging_spawn') {
      const readiness = checkReadiness(this.target.x, this.target.z);
      this.readinessProgress = readiness.progress;
      this.fade = 1;
      vec3.set(this.camPos, this.target.x, 82, this.target.z + 24);
      vec3.set(this.camTarget, this.target.x, 1, this.target.z);
      this.fovDeg = 78;

      if ((readiness.ready && this.phaseTimer >= MIN_STAGING_DWELL_SEC) || this.phaseTimer >= MAX_STAGING_WAIT_SEC) {
        const landed = onCommitDrop(this.target);
        vec3.copy(this.droppedPos, landed);
        this.phase = 'swooping_in';
        this.phaseTimer = 0;
      }
      return { active: true, position: this.camPos, target: this.camTarget, fovDeg: this.fovDeg };
    }

    // phase === 'swooping_in'
    const u = clamp(this.phaseTimer / SWOOP_IN_SEC, 0, 1);
    const ease = smoothstep(u);
    const fwdX = -Math.sin(this.target.yawRad);
    const fwdZ = -Math.cos(this.target.yawRad);
    const endCamX = this.droppedPos.x - fwdX * 7.8;
    const endCamY = this.droppedPos.y + 3.1;
    const endCamZ = this.droppedPos.z - fwdZ * 7.8;

    vec3.set(
      this.camPos,
      lerp(this.droppedPos.x - fwdX * 22, endCamX, ease),
      lerp(this.droppedPos.y + 52, endCamY, ease),
      lerp(this.droppedPos.z - fwdZ * 22, endCamZ, ease),
    );
    vec3.set(
      this.camTarget,
      this.droppedPos.x + fwdX * lerp(0.5, 3.5, ease),
      this.droppedPos.y + lerp(0.4, 1.15, ease),
      this.droppedPos.z + fwdZ * lerp(0.5, 3.5, ease),
    );
    this.fovDeg = lerp(76, 62, ease);
    this.fade = 1 - smoothstep(clamp(u / 0.72, 0, 1));

    if (u >= 1) {
      this.phase = 'idle';
      this.fade = 0;
      this.target = null;
      return { active: false, position: this.camPos, target: this.camTarget, fovDeg: 62 };
    }
    return { active: true, position: this.camPos, target: this.camTarget, fovDeg: this.fovDeg };
  }
}

import { clamp, lerp, quat, vec3, Vec3 } from '../engine/math';
import type { ReplayCarPose } from './raceReplay';

export type ReplayShotKind = 'trackside' | 'bumper' | 'helicopter' | 'drift' | 'chase';
export type ReplayCameraMode = 'auto' | ReplayShotKind;

export const REPLAY_CAMERA_MODES: readonly ReplayCameraMode[] = [
  'auto',
  'trackside',
  'drift',
  'helicopter',
  'bumper',
  'chase',
];

const MIN_SHOT_HOLD_SEC = 2.4;
const MAX_SHOT_HOLD_SEC = 6.2;
const GRAVITY_MS2 = 9.81;
/** Cameras look at the car from its roof, so that nothing low is in their way, m. */
const ROOF_M = 1.2;
/** A trackside camera that has lost the car behind a wall is changed for another after this long, s. */
const HIDDEN_CUT_SEC = 0.8;
/** Past a wall the camera moves out again by this share of the way in a second. */
const REACH_PER_SEC = 0.7;

export interface ReplayDirectorInput {
  timeSec: number;
  dt: number;
  focusPose: Readonly<ReplayCarPose>;
  otherCars?: readonly Readonly<ReplayCarPose>[];
  /** Age in seconds of the newest collision / partDetach / backfire event on the focused car. */
  recentDramaAgeSec?: number;
  /** Optional ground height query so trackside/helicopter cams never dip below the street. */
  groundHeightAt?: (x: number, z: number, hintY?: number) => number;
  /** How much of the way between two points no wall stands in, 0..1: no camera is put behind or in one. */
  clearShare?: (from: Readonly<Vec3>, to: Readonly<Vec3>) => number;
}

export interface ReplayCameraShot {
  mode: ReplayCameraMode;
  shot: ReplayShotKind;
  caption: string;
  position: Vec3;
  target: Vec3;
  fovDeg: number;
}

/**
 * AI Broadcast Camera Director (PDF 06 Part 2):
 * Evaluates car speed, lateral G-force, slip angle, airborne jump state,
 * discrete crash/backfire events, and rival proximity to cut cleanly between
 * trackside telephoto cameras, bumper speed cams, helicopter tracking shots,
 * and low drift fender angles without erratic strobing.
 */
export class ReplayCameraDirector {
  public mode: ReplayCameraMode = 'auto';
  public activeShot: ReplayShotKind = 'trackside';

  private lastCutTimeSec = -999;
  private shotAnchorX = 0;
  private shotAnchorY = 4;
  private shotAnchorZ = 0;
  private anchorInitialized = false;
  private tracksideSide = 1;
  private driftSide = 1;

  private readonly smoothPos = vec3.create();
  private readonly smoothTarget = vec3.create();
  private smoothFovDeg = 58;
  /** How far out from the car the camera stands of where it would like to, 0..1. */
  private reach = 1;
  private cameraInitialized = false;

  private readonly fwdScratch = vec3.create();
  private readonly rightScratch = vec3.create();

  public reset(): void {
    this.activeShot = this.mode === 'auto' ? 'trackside' : this.mode;
    this.lastCutTimeSec = -999;
    this.anchorInitialized = false;
    this.cameraInitialized = false;
  }

  public setMode(mode: ReplayCameraMode): void {
    this.mode = mode;
    if (mode !== 'auto') {
      this.activeShot = mode;
    }
    this.lastCutTimeSec = -999;
    this.anchorInitialized = false;
    this.cameraInitialized = false;
  }

  public cycleMode(): ReplayCameraMode {
    const idx = REPLAY_CAMERA_MODES.indexOf(this.mode);
    const next = REPLAY_CAMERA_MODES[(idx + 1) % REPLAY_CAMERA_MODES.length];
    this.setMode(next);
    return next;
  }

  public update(input: ReplayDirectorInput): ReplayCameraShot {
    const { focusPose, timeSec, dt } = input;
    quat.getForward(this.fwdScratch, focusPose.rotation);
    quat.getRight(this.rightScratch, focusPose.rotation);

    const flatFwdX = this.fwdScratch.x;
    const flatFwdZ = this.fwdScratch.z;
    const fLen = Math.hypot(flatFwdX, flatFwdZ) || 1;
    const fx = flatFwdX / fLen;
    const fz = flatFwdZ / fLen;
    const rx = -fz;
    const rz = fx;

    const speedMs = Math.hypot(focusPose.velocity.x, focusPose.velocity.z);
    const forwardDot = focusPose.velocity.x * fx + focusPose.velocity.z * fz;
    const lateralSpeed = focusPose.velocity.x * rx + focusPose.velocity.z * rz;
    const slipAngleRad = speedMs > 2.5 ? Math.abs(Math.atan2(lateralSpeed, Math.max(1.5, Math.abs(forwardDot)))) : 0;
    const yawRate = Math.abs(focusPose.angularVelocity.y);
    const lateralG = (speedMs * yawRate) / GRAVITY_MS2;

    let nearestRivalDistM = Infinity;
    let packCount25m = 0;
    const others = input.otherCars ?? [];
    for (let i = 0; i < others.length; i++) {
      const o = others[i];
      if (!o.active || o.slot === focusPose.slot) continue;
      const d = Math.hypot(o.position.x - focusPose.position.x, o.position.z - focusPose.position.z);
      if (d < nearestRivalDistM) nearestRivalDistM = d;
      if (d <= 25) packCount25m++;
    }

    const recentDrama = (input.recentDramaAgeSec ?? 99) < 1.1;
    const shotAge = Math.abs(timeSec - this.lastCutTimeSec);

    const desiredShot = this.chooseShot({
      speedMs,
      slipAngleRad,
      lateralG,
      airborne: focusPose.airborne,
      drifting: focusPose.drifting,
      nearestRivalDistM,
      packCount25m,
      recentDrama,
      shotAge,
    });

    const carDistFromAnchor = Math.hypot(
      focusPose.position.x - this.shotAnchorX,
      focusPose.position.z - this.shotAnchorZ,
    );
    const tracksideStale =
      this.activeShot === 'trackside' && (!this.anchorInitialized || carDistFromAnchor > 96);

    const roof = vec3.create(focusPose.position.x, focusPose.position.y + ROOF_M, focusPose.position.z);
    const clear = input.clearShare ?? (() => 1);
    const hidden =
      this.activeShot === 'trackside' &&
      this.anchorInitialized &&
      shotAge >= HIDDEN_CUT_SEC &&
      clear(roof, vec3.create(this.shotAnchorX, this.shotAnchorY, this.shotAnchorZ)) < 0.9;

    const cutNow =
      desiredShot !== this.activeShot ||
      tracksideStale ||
      hidden ||
      (this.mode === 'auto' && shotAge >= MAX_SHOT_HOLD_SEC);

    if (cutNow) {
      this.activeShot = desiredShot;
      this.lastCutTimeSec = timeSec;
      this.tracksideSide = this.tracksideSide > 0 ? -1 : 1;
      this.driftSide = lateralSpeed >= 0 ? -1 : 1;

      if (desiredShot === 'trackside') {
        let leadDist = clamp(speedMs * 1.45, 22, 62);
        leadDist *= clear(roof, vec3.create(roof.x + fx * leadDist, roof.y, roof.z + fz * leadDist));
        const lateralDist = this.tracksideSide * (11 + Math.min(6, speedMs * 0.1));
        const ax = focusPose.position.x + fx * leadDist + rx * lateralDist;
        const az = focusPose.position.z + fz * leadDist + rz * lateralDist;
        const groundY = input.groundHeightAt?.(ax, az, focusPose.position.y) ?? focusPose.position.y;
        const ay = Math.max(focusPose.position.y + 3.2, groundY + 3.4);
        // Out from the road, but in front of the houses beside it.
        const road = vec3.create(roof.x + fx * leadDist, roof.y, roof.z + fz * leadDist);
        const out = clear(road, vec3.create(ax, ay, az));
        this.shotAnchorX = lerp(road.x, ax, out);
        this.shotAnchorY = ay;
        this.shotAnchorZ = lerp(road.z, az, out);
        this.anchorInitialized = true;
      } else {
        this.anchorInitialized = false;
      }
      // Hard cut for stationary / dramatic cameras, smooth blend for continuous chase.
      if (desiredShot === 'trackside' || desiredShot === 'bumper' || desiredShot === 'helicopter') {
        this.cameraInitialized = false;
      }
    }

    const pos = vec3.create();
    const target = vec3.create();
    let fovDeg = 60;
    let caption = 'Broadcast Follow';

    switch (this.activeShot) {
      case 'trackside': {
        vec3.set(pos, this.shotAnchorX, this.shotAnchorY, this.shotAnchorZ);
        vec3.set(target, focusPose.position.x, focusPose.position.y + 0.75, focusPose.position.z);
        const dist = Math.hypot(pos.x - target.x, pos.z - target.z);
        // Telephoto compression as car flashes across lens, widening smoothly as it passes close.
        fovDeg = clamp(lerp(28, 56, clamp(1 - dist / 75, 0, 1)), 28, 58);
        caption = recentDrama ? 'Trackside Reaction Cam' : 'Trackside Telephoto';
        break;
      }
      case 'bumper': {
        vec3.set(
          pos,
          focusPose.position.x + fx * 2.15,
          focusPose.position.y + 0.58,
          focusPose.position.z + fz * 2.15,
        );
        vec3.set(
          target,
          focusPose.position.x + fx * 28,
          focusPose.position.y + 0.55,
          focusPose.position.z + fz * 28,
        );
        fovDeg = clamp(72 + (speedMs / 65) * 14, 72, 86);
        caption = 'Low Bumper Speed Cam';
        break;
      }
      case 'helicopter': {
        const orbitAngle = timeSec * 0.24;
        const radius = packCount25m >= 2 ? 22 : 17;
        const height = focusPose.airborne ? 11.5 : 14.5;
        const hx = focusPose.position.x - fx * radius * Math.cos(orbitAngle) + rx * radius * 0.65;
        const hz = focusPose.position.z - fz * radius * Math.cos(orbitAngle) + rz * radius * 0.65;
        const groundY = input.groundHeightAt?.(hx, hz, focusPose.position.y) ?? focusPose.position.y;
        vec3.set(pos, hx, Math.max(groundY + 10, focusPose.position.y + height), hz);
        vec3.set(target, focusPose.position.x + fx * 3, focusPose.position.y + 0.8, focusPose.position.z + fz * 3);
        fovDeg = 54;
        caption = focusPose.airborne
          ? 'Airborne Heli Tracking'
          : packCount25m >= 2 || nearestRivalDistM < 12
            ? 'Pack Battle Aerial'
            : 'Heli Broadcast Tracking';
        break;
      }
      case 'drift': {
        const side = this.driftSide;
        vec3.set(
          pos,
          focusPose.position.x - fx * 4.4 + rx * (side * 2.6),
          focusPose.position.y + 1.35,
          focusPose.position.z - fz * 4.4 + rz * (side * 2.6),
        );
        vec3.set(
          target,
          focusPose.position.x + fx * 3.2,
          focusPose.position.y + 0.72,
          focusPose.position.z + fz * 3.2,
        );
        fovDeg = 64;
        caption = 'Dynamic Drift Fender Cam';
        break;
      }
      case 'chase':
      default: {
        vec3.set(
          pos,
          focusPose.position.x - fx * 7.6,
          focusPose.position.y + 2.85,
          focusPose.position.z - fz * 7.6,
        );
        vec3.set(
          target,
          focusPose.position.x + fx * 4.2,
          focusPose.position.y + 1.05,
          focusPose.position.z + fz * 4.2,
        );
        fovDeg = clamp(62 + (speedMs / 65) * 14, 62, 76);
        caption = 'Chase Cam';
        break;
      }
    }

    const fresh = !this.cameraInitialized;
    if (!this.cameraInitialized || dt <= 0) {
      vec3.copy(this.smoothPos, pos);
      vec3.copy(this.smoothTarget, target);
      this.smoothFovDeg = fovDeg;
      this.cameraInitialized = true;
    } else if (this.activeShot === 'trackside' || this.activeShot === 'bumper') {
      vec3.copy(this.smoothPos, pos);
      vec3.damp(this.smoothTarget, this.smoothTarget, target, 18, dt);
      this.smoothFovDeg = fovDeg;
    } else {
      vec3.damp(this.smoothPos, this.smoothPos, pos, 9.5, dt);
      vec3.damp(this.smoothTarget, this.smoothTarget, target, 12.5, dt);
      this.smoothFovDeg += (fovDeg - this.smoothFovDeg) * Math.min(1, dt * 8);
    }

    const position = vec3.clone(this.smoothPos);
    if (this.activeShot !== 'trackside' && this.activeShot !== 'bumper') {
      const free = clear(roof, position);
      this.reach = fresh ? free : Math.min(free, this.reach + REACH_PER_SEC * Math.max(0, dt));
      vec3.set(position, lerp(roof.x, position.x, this.reach), lerp(roof.y, position.y, this.reach), lerp(roof.z, position.z, this.reach));
    }

    return {
      mode: this.mode,
      shot: this.activeShot,
      caption,
      position,
      target: vec3.clone(this.smoothTarget),
      fovDeg: this.smoothFovDeg,
    };
  }

  private chooseShot(metrics: {
    speedMs: number;
    slipAngleRad: number;
    lateralG: number;
    airborne: boolean;
    drifting: boolean;
    nearestRivalDistM: number;
    packCount25m: number;
    recentDrama: boolean;
    shotAge: number;
  }): ReplayShotKind {
    if (this.mode !== 'auto') {
      return this.mode;
    }

    // Enforce broadcast hysteresis so shots don't strobe rapidly (except drama after 1s hold).
    if (metrics.shotAge < MIN_SHOT_HOLD_SEC) {
      if (metrics.recentDrama && metrics.shotAge >= 1.0 && this.activeShot !== 'helicopter') {
        return 'helicopter';
      }
      return this.activeShot;
    }

    if (metrics.airborne || metrics.packCount25m >= 2 || metrics.nearestRivalDistM < 11) {
      return this.activeShot === 'helicopter' && metrics.shotAge >= MAX_SHOT_HOLD_SEC
        ? 'trackside'
        : 'helicopter';
    }

    if (metrics.drifting || metrics.slipAngleRad > 0.24 || metrics.lateralG > 0.72) {
      return this.activeShot === 'drift' && metrics.shotAge >= MAX_SHOT_HOLD_SEC
        ? 'trackside'
        : 'drift';
    }

    if (metrics.speedMs > 38 && metrics.lateralG < 0.35) {
      if (this.activeShot === 'bumper') return 'trackside';
      if (this.activeShot === 'trackside') return 'bumper';
      return 'bumper';
    }

    // Rotate naturally between trackside telephoto and dynamic chase on moderate sections.
    if (this.activeShot === 'trackside') return 'chase';
    if (this.activeShot === 'chase') return 'trackside';
    return 'trackside';
  }
}

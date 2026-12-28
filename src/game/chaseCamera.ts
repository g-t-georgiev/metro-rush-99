import { clamp, damp, lerp, quat, vec3, Vec3 } from '@metro/sim/engine/math';
import { RaycastVehicle } from '@metro/sim/engine/physics';
import { Camera } from '@metro/sim/engine/scene';
import { BOOST_LOOK } from './content/boostLook';

export type CameraMode = 'chase' | 'far' | 'hood' | 'cockpit';

export const CAMERA_MODES: readonly CameraMode[] = ['chase', 'far', 'hood', 'cockpit'];

/** A short look to the side, at (x, z). */
export interface CameraGlance {
  x: number;
  z: number;
  /** How far it has got, 0..1. */
  amount: number;
  zoomDeg: number;
  /** The most it turns, and how far round something may be for it to turn at all. */
  turnDeg: number;
  besideDeg: number;
}

const DEG = Math.PI / 180;

/** How far a view that looks along (dirX, dirZ) turns for a glance, radians; above 0 to the right. */
export function glanceTurn(dirX: number, dirZ: number, toX: number, toZ: number, { amount, turnDeg, besideDeg }: Pick<CameraGlance, 'amount' | 'turnDeg' | 'besideDeg'>): number {
  const angle = Math.atan2(dirX * toZ - dirZ * toX, dirX * toX + dirZ * toZ);
  // The last third of the way round it turns less and less, so that it never flips from one side to the other.
  const share = clamp((besideDeg * DEG - Math.abs(angle)) / ((besideDeg * DEG) / 3), 0, 1);
  return clamp(angle, -turnDeg * DEG, turnDeg * DEG) * share * amount;
}

export class ChaseCameraController {
  public mode: CameraMode = 'chase';
  public wideFov = false;
  /** Nitro burns: the view opens up. */
  public boosting = false;
  /** How much a slipstream pulls the player along, 0..1. */
  public tow = 0;
  /** What it looks at for a moment. */
  public glance: CameraGlance | null = null;
  /** The view without the glance, which the next frame goes on from. */
  private readonly restTarget = vec3.create();
  private restFovDeg = 0;
  private glanced = false;
  private smoothedYawForward = vec3.create(0, 0, -1);
  private initialized = false;
  private swapCutRemaining = 0;
  private swapCutDuration = 0.68;
  private overrideActive = false;
  private readonly overridePos = vec3.create();
  private readonly overrideTarget = vec3.create();
  private overrideFovDeg = 64;
  private replayOverrideActive = false;
  private readonly replayPos = vec3.create();
  private readonly replayTarget = vec3.create();
  private replayFovDeg = 58;

  public get isOverridden(): boolean {
    return this.overrideActive || this.replayOverrideActive;
  }

  public triggerSwapCut(durationSec = 0.68): void {
    this.swapCutDuration = Math.max(0.2, durationSec);
    this.swapCutRemaining = this.swapCutDuration;
  }

  public setFastTravelOverride(
    pos: Readonly<Vec3> | null,
    target: Readonly<Vec3> | null,
    fovDeg = 66,
  ): void {
    if (!pos || !target) {
      this.overrideActive = false;
      return;
    }
    this.overrideActive = true;
    vec3.copy(this.overridePos, pos);
    vec3.copy(this.overrideTarget, target);
    this.overrideFovDeg = fovDeg;
  }

  public setReplayOverride(
    pos: Readonly<Vec3> | null,
    target: Readonly<Vec3> | null,
    fovDeg = 58,
  ): void {
    if (!pos || !target) {
      this.replayOverrideActive = false;
      return;
    }
    this.replayOverrideActive = true;
    vec3.copy(this.replayPos, pos);
    vec3.copy(this.replayTarget, target);
    this.replayFovDeg = fovDeg;
  }

  public cycleMode(): CameraMode {
    const idx = CAMERA_MODES.indexOf(this.mode);
    this.mode = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
    return this.mode;
  }

  public snapToVehicle(camera: Camera, vehicle: RaycastVehicle): void {
    const fwd = vec3.create();
    quat.getForward(fwd, vehicle.rotation);
    fwd.y = 0;
    vec3.normalize(fwd, fwd);
    if (vec3.lenSq(fwd) < 0.01) vec3.set(fwd, 0, 0, -1);
    vec3.copy(this.smoothedYawForward, fwd);

    vec3.set(
      camera.position,
      vehicle.position.x - fwd.x * 7.8,
      vehicle.position.y + 3.1,
      vehicle.position.z - fwd.z * 7.8,
    );
    vec3.set(
      camera.target,
      vehicle.position.x + fwd.x * 3.5,
      vehicle.position.y + 1.15,
      vehicle.position.z + fwd.z * 3.5,
    );
    this.initialized = true;
    this.glanced = false;
  }

  public update(camera: Camera, vehicle: RaycastVehicle, interpPos: Readonly<Vec3>, dt: number): void {
    if (this.glanced) {
      vec3.copy(camera.target, this.restTarget);
      camera.fovDeg = this.restFovDeg;
      this.glanced = false;
    }
    this.follow(camera, vehicle, interpPos, dt);
    if (this.glance && !this.isOverridden && this.swapCutRemaining <= 0) this.applyGlance(camera, this.glance);
  }

  private applyGlance(camera: Camera, glance: Readonly<CameraGlance>): void {
    const { position, target } = camera;
    vec3.copy(this.restTarget, target);
    this.restFovDeg = camera.fovDeg;
    this.glanced = true;
    const dx = target.x - position.x;
    const dz = target.z - position.z;
    const turn = glanceTurn(dx, dz, glance.x - position.x, glance.z - position.z, glance);
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    target.x = position.x + dx * cos - dz * sin;
    target.z = position.z + dx * sin + dz * cos;
    camera.fovDeg -= glance.zoomDeg * glance.amount;
    camera.updateMatrices();
  }

  private follow(camera: Camera, vehicle: RaycastVehicle, interpPos: Readonly<Vec3>, dt: number): void {
    if (this.replayOverrideActive) {
      vec3.copy(camera.position, this.replayPos);
      vec3.copy(camera.target, this.replayTarget);
      camera.fovDeg = this.replayFovDeg;
      camera.updateMatrices();
      return;
    }

    if (this.overrideActive) {
      vec3.copy(camera.position, this.overridePos);
      vec3.copy(camera.target, this.overrideTarget);
      camera.fovDeg = this.overrideFovDeg;
      camera.updateMatrices();
      return;
    }

    if (!this.initialized) {
      this.snapToVehicle(camera, vehicle);
      return;
    }

    if (this.swapCutRemaining > 0) {
      this.swapCutRemaining = Math.max(0, this.swapCutRemaining - dt);
      const u = 1 - this.swapCutRemaining / this.swapCutDuration;
      const arc = Math.sin(u * Math.PI);
      const baseFwd = vec3.create();
      quat.getForward(baseFwd, vehicle.rotation);
      baseFwd.y = 0;
      if (vec3.lenSq(baseFwd) < 0.01) vec3.set(baseFwd, 0, 0, -1);
      else vec3.normalize(baseFwd, baseFwd);
      const angle = arc * 0.58; // ~33° showcase push-in sweep
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      const dirX = -baseFwd.x * ca + baseFwd.z * sa;
      const dirZ = -baseFwd.x * sa - baseFwd.z * ca;
      const radius = lerp(7.4, 5.6, arc) + Math.max(0, vehicle.config.halfLength - 2.15) * 1.25;
      const camHeight = lerp(2.85, 2.25, arc) + Math.max(0, vehicle.config.halfHeight - 0.44) * 1.8;
      vec3.set(camera.position, interpPos.x + dirX * radius, Math.max(1.2, interpPos.y + camHeight), interpPos.z + dirZ * radius);
      vec3.set(camera.target, interpPos.x, interpPos.y + 0.9, interpPos.z);
      camera.fovDeg = damp(camera.fovDeg, (this.wideFov ? 72 : 58), 10, dt);
      camera.updateMatrices();
      return;
    }

    const carFwd = vec3.create();
    quat.getForward(carFwd, vehicle.rotation);

    const flatFwd = vec3.create(carFwd.x, 0, carFwd.z);
    if (vec3.lenSq(flatFwd) > 0.01) {
      vec3.normalize(flatFwd, flatFwd);
    } else {
      vec3.copy(flatFwd, this.smoothedYawForward);
    }

    const horizSpeed = Math.hypot(vehicle.velocity.x, vehicle.velocity.z);
    if (vehicle.forwardSpeedMs > 5 && horizSpeed > 5) {
      const velDir = vec3.create(vehicle.velocity.x / horizSpeed, 0, vehicle.velocity.z / horizSpeed);
      vec3.lerp(flatFwd, flatFwd, velDir, 0.35);
      vec3.normalize(flatFwd, flatFwd);
    }

    const speedRatio = clamp(horizSpeed / vehicle.config.topSpeedMs, 0, 1);
    const fovBonus = (this.wideFov ? 14 : 0) + (this.boosting ? BOOST_LOOK.nitro.wideDeg : 0) + this.tow * BOOST_LOOK.slipstream.wideDeg;

    if (this.mode === 'hood' || this.mode === 'cockpit') {
      const up = vec3.create();
      const right = vec3.create();
      quat.getUp(up, vehicle.rotation);
      quat.getRight(right, vehicle.rotation);

      const isCockpit = this.mode === 'cockpit';
      const fwdOffset = isCockpit ? -0.15 : 0.65;
      const upOffset = isCockpit ? 0.88 + vehicle.config.halfHeight * 0.45 : 1.05 + vehicle.config.halfHeight * 0.4;
      const sideOffset = isCockpit ? -0.34 : 0;

      vec3.set(
        camera.position,
        interpPos.x + carFwd.x * fwdOffset + up.x * upOffset + right.x * sideOffset,
        interpPos.y + carFwd.y * fwdOffset + up.y * upOffset + right.y * sideOffset,
        interpPos.z + carFwd.z * fwdOffset + up.z * upOffset + right.z * sideOffset,
      );
      vec3.set(
        camera.target,
        camera.position.x + carFwd.x * 20,
        camera.position.y + carFwd.y * 20 - 0.35,
        camera.position.z + carFwd.z * 20,
      );
      camera.fovDeg = damp(camera.fovDeg, lerp(isCockpit ? 72 : 68, isCockpit ? 84 : 82, speedRatio) + fovBonus, 8, dt);
      camera.updateMatrices();
      return;
    }

    vec3.damp(this.smoothedYawForward, this.smoothedYawForward, flatFwd, 7.5, dt);
    vec3.normalize(this.smoothedYawForward, this.smoothedYawForward);

    const sizeBoost = Math.max(0, vehicle.config.halfLength - 2.15) * 1.45;
    const dist = (this.mode === 'far' ? 10.6 : 7.4) + sizeBoost;
    const height = (this.mode === 'far' ? 4.4 : 2.85) + Math.max(0, vehicle.config.halfHeight - 0.44) * 2.2;
    const lookAhead = this.mode === 'far' ? 4.5 : 3.8;

    const desiredPos: Vec3 = {
      x: interpPos.x - this.smoothedYawForward.x * dist,
      y: Math.max(1.2, interpPos.y + height),
      z: interpPos.z - this.smoothedYawForward.z * dist,
    };

    const desiredTarget: Vec3 = {
      x: interpPos.x + this.smoothedYawForward.x * lookAhead,
      y: interpPos.y + 1.05,
      z: interpPos.z + this.smoothedYawForward.z * lookAhead,
    };

    vec3.damp(camera.position, camera.position, desiredPos, 11.5, dt);
    vec3.damp(camera.target, camera.target, desiredTarget, 15.0, dt);

    const baseFov = (this.mode === 'far' ? 66 : 62) + fovBonus;
    const maxFov = (this.mode === 'far' ? 80 : 76) + fovBonus;
    camera.fovDeg = damp(camera.fovDeg, lerp(baseFov, maxFov, speedRatio), 7, dt);

    camera.updateMatrices();
  }
}

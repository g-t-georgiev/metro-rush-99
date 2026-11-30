import { clamp, damp, lerp, quat, vec3, Vec3 } from '../engine/math';
import { RaycastVehicle } from '../engine/physics';
import { Camera } from '../engine/scene';

export type CameraMode = 'chase' | 'far' | 'hood';

const CAMERA_MODES: readonly CameraMode[] = ['chase', 'far', 'hood'];

export class ChaseCameraController {
  public mode: CameraMode = 'chase';
  private smoothedYawForward = vec3.create(0, 0, -1);
  private initialized = false;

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
  }

  public update(camera: Camera, vehicle: RaycastVehicle, interpPos: Readonly<Vec3>, dt: number): void {
    if (!this.initialized) {
      this.snapToVehicle(camera, vehicle);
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

    // Blend chase direction slightly toward velocity vector when moving fast forward
    const horizSpeed = Math.hypot(vehicle.velocity.x, vehicle.velocity.z);
    if (vehicle.forwardSpeedMs > 5 && horizSpeed > 5) {
      const velDir = vec3.create(vehicle.velocity.x / horizSpeed, 0, vehicle.velocity.z / horizSpeed);
      vec3.lerp(flatFwd, flatFwd, velDir, 0.35);
      vec3.normalize(flatFwd, flatFwd);
    }

    const speedRatio = clamp(horizSpeed / vehicle.config.topSpeedMs, 0, 1);

    if (this.mode === 'hood') {
      const up = vec3.create();
      quat.getUp(up, vehicle.rotation);

      vec3.set(
        camera.position,
        interpPos.x + carFwd.x * 0.55 + up.x * 1.18,
        interpPos.y + carFwd.y * 0.55 + up.y * 1.18,
        interpPos.z + carFwd.z * 0.55 + up.z * 1.18,
      );
      vec3.set(
        camera.target,
        camera.position.x + carFwd.x * 18,
        camera.position.y + carFwd.y * 18 - 0.5,
        camera.position.z + carFwd.z * 18,
      );
      camera.fovDeg = damp(camera.fovDeg, lerp(68, 82, speedRatio), 8, dt);
      camera.updateMatrices();
      return;
    }

    // Smooth camera yaw follow
    vec3.damp(this.smoothedYawForward, this.smoothedYawForward, flatFwd, 7.5, dt);
    vec3.normalize(this.smoothedYawForward, this.smoothedYawForward);

    const dist = this.mode === 'far' ? 10.6 : 7.4;
    const height = this.mode === 'far' ? 4.4 : 2.85;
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

    const baseFov = this.mode === 'far' ? 66 : 62;
    const maxFov = this.mode === 'far' ? 80 : 76;
    camera.fovDeg = damp(camera.fovDeg, lerp(baseFov, maxFov, speedRatio), 7, dt);

    camera.updateMatrices();
  }
}

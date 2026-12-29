import type { DriveInputs } from '../engine/input/types';
import { vec3 } from '../engine/math';
import type { RaycastVehicle } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import { DAMAGE_HANDLING } from '../game/content/damageHandling';
import { SINK_DEPTH_M, SINK_SECONDS } from '../game/river';

export interface CarPose {
  x: number;
  y: number;
  z: number;
  yawRad: number;
}

/** What happened to the car in a step that presentation may want to show. */
export interface CarStepEvents {
  /** The car went into the river this step. */
  splashed: boolean;
  /** The car was put back on the bank this step. */
  backOnBank: boolean;
}

/**
 * A player's car and the rules around its physics: held still on a race grid,
 * sinking after a jump into the river and put back on the bank. The client's
 * `Simulation`, the game server's authoritative sim and the client's replay
 * of unacknowledged inputs all step a car through this one class, so they
 * agree on what a step does.
 */
export class PlayerCar {
  /** Seconds left of sinking after going into the river; 0 when on land. */
  private sinkTimer = 0;
  private readonly sinkAt = vec3.create();
  private heldAt: CarPose | null = null;
  /** The last pose the car was put on from outside physics (reset, mission start), until taken. */
  private teleported: CarPose | null = null;

  constructor(
    public readonly vehicle: RaycastVehicle,
    private readonly city: CitySim,
  ) {
    vehicle.dentPull = DAMAGE_HANDLING.pull;
  }

  public get sinking(): boolean {
    return this.sinkTimer > 0;
  }

  public get held(): CarPose | null {
    return this.heldAt;
  }

  /** Puts the car on `pose`, repaired and at rest, as a reset or a mission start does. */
  public teleport(pose: CarPose): void {
    this.sinkTimer = 0;
    this.vehicle.reset(pose.x, pose.y, pose.z, pose.yawRad);
    this.teleported = { ...pose };
  }

  /** The pose of a teleport since the last call, for the server to apply too; then forgets it. */
  public takeTeleport(): CarPose | null {
    const t = this.teleported;
    this.teleported = null;
    return t;
  }

  /** Holds the car still on `pose` whatever the inputs (a race grid before GO), or lets it go with null. */
  public holdAt(pose: CarPose | null): void {
    this.heldAt = pose ? { ...pose } : null;
    if (pose) this.teleport(pose);
  }

  /**
   * One physics step on its own, outside any ECS: the server's sim and the
   * client's input replay. `Simulation` steps the vehicle in its ECS instead
   * and then calls `afterPhysics` the same way.
   */
  public step(inputs: DriveInputs, dt: number): CarStepEvents {
    const c = this.city;
    this.vehicle.step(inputs, c.spatialGrid, c.propGrid, c.halfExtent, dt, c.getSurfaceAt, c.getSurfaceMaterialAt);
    return this.afterPhysics(dt);
  }

  /** The rules applied after each physics step: grid hold, river sinking. */
  public afterPhysics(dt: number): CarStepEvents {
    const events: CarStepEvents = { splashed: false, backOnBank: false };
    if (this.heldAt) {
      const p = this.heldAt;
      this.vehicle.reset(p.x, p.y, p.z, p.yawRad);
      return events;
    }
    // In the river (fell short of a drawbridge jump): sink dead in the water, then back to the bank road.
    if (this.sinkTimer > 0) {
      events.backOnBank = this.holdSinking(dt);
    } else if (this.vehicle.currentSurface === 'water' && this.vehicle.groundedCount > 0) {
      vec3.copy(this.sinkAt, this.vehicle.position);
      this.sinkTimer = SINK_SECONDS;
      this.holdSinking(0);
      events.splashed = true;
    }
    return events;
  }

  /** Everything a step depends on beyond the vehicle's own state, for a replay to start from. */
  public saveState(): { sinkTimer: number; sinkAt: { x: number; y: number; z: number } } {
    return { sinkTimer: this.sinkTimer, sinkAt: { ...this.sinkAt } };
  }

  public loadState(s: { sinkTimer: number; sinkAt: { x: number; y: number; z: number } }): void {
    this.sinkTimer = s.sinkTimer;
    vec3.copy(this.sinkAt, s.sinkAt);
  }

  /** Dead in the water: no speed, slowly going under. True once the car is back on the bank. */
  private holdSinking(dt: number): boolean {
    const v = this.vehicle;
    this.sinkTimer = Math.max(0, this.sinkTimer - dt);
    const progress = 1 - this.sinkTimer / SINK_SECONDS;
    vec3.set(v.position, this.sinkAt.x, this.sinkAt.y - progress * SINK_DEPTH_M, this.sinkAt.z);
    vec3.set(v.velocity, 0, 0, 0);
    vec3.set(v.angularVelocity, 0, 0, 0);
    v.forwardSpeedMs = 0;
    if (this.sinkTimer > 0) return false;
    this.backToBank();
    return true;
  }

  /** Put the car back on the nearest road beside the water. Damage stays: the river is no repair shop. */
  private backToBank(): void {
    const v = this.vehicle;
    const pose = this.city.respawnFromWater(this.sinkAt.x, this.sinkAt.z);
    const health = v.health;
    const deform: typeof v.deformLevels = [...v.deformLevels];
    v.reset(pose.x, 0.85, pose.z, pose.yawRad);
    v.health = health;
    v.deformLevels = deform;
  }
}

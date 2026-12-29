import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, lerp, mat4, quat, vec3, Vec3 } from '@metro/sim/engine/math';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, PedestrianBrainComponent, PoliceBrainComponent, SteeringComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { PedestrianBodyComponent, RenderableComponent, ShadowCasterComponent } from './presentationComponents';
import { beaconFlashes } from '@metro/sim/ecs/police/beacon';
import { CAR_LAMPS } from '@metro/sim/game/content/carLamps';
import type { RenderItem } from '../engine/renderer';
import { beaconState, SignalFlasher } from '../game/carSignals';
import { dent, TINT_WRECK } from './wreckLook';

/*
 * Presentation systems for AI bodies: they copy the simulated poses into
 * render items and flash police lights. Client-only; the simulation runs
 * without them.
 */

function isActive(world: ECSWorld, id: number): boolean {
  return world.getComponent(id, ActiveComponent)?.active !== false;
}

function angleDiff(from: number, to: number): number {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

const tmpAgentQuat = quat.identity();

/** Past this, a jump between steps is a teleport (reset, roadblock call-in): snap, don't glide. */
const SNAP_DISTANCE_M = 20;
const UNIT_SCALE: Readonly<Vec3> = { x: 1, y: 1, z: 1 };
const tmpPos = vec3.create();
/** Pedestrian animation: bob of a walking step, and a standing person's sway and breathing. */
const WALK_BOB_M = 0.05;
const IDLE_SWAY_RAD = 0.14;
const IDLE_BREATH_M = 0.012;
const tmpShadowPos = vec3.create();
const tmpShadowScale = vec3.create();

/** Blend two headings the short way round. */
function lerpAngle(from: number, to: number, t: number): number {
  return from + angleDiff(from, to) * t;
}

/**
 * Render system: places each AI body's render item and blob shadow between its
 * last two fixed-step poses (ctx.alpha), so traffic moves smoothly on displays
 * faster than the 60 Hz simulation.
 */
export class AgentVisualSyncSystem extends System {
  public readonly name = 'AgentVisualSyncSystem';
  public override readonly phase = 'presentation';
  /** Each car's turn signals. */
  private readonly flashers = new WeakMap<RenderItem, SignalFlasher>();

  public update(world: ECSWorld, ctx: SystemContext): void {
    const agents = world.query(KinematicBodyComponent, RenderableComponent);
    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!isActive(world, id)) continue;
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body } = kin;
      const item = world.requireComponent(id, RenderableComponent).items[0];

      const jump = Math.hypot(body.position.x - kin.prevX, body.position.z - kin.prevZ);
      const t = jump > SNAP_DISTANCE_M ? 1 : ctx.alpha;
      vec3.set(tmpPos, lerp(kin.prevX, body.position.x, t), body.position.y, lerp(kin.prevZ, body.position.z, t));
      const car = kin.vehicle;
      if (car && t < 1) {
        // The car's own pose: it pitches under braking and leans in corners like the player's.
        quat.slerp(tmpAgentQuat, car.prevRotation, car.rotation, t);
        tmpPos.y = lerp(car.prevPosition.y, car.position.y, t);
      } else if (car) {
        quat.copy(tmpAgentQuat, car.rotation);
      } else {
        quat.fromEulerYXZ(tmpAgentQuat, lerpAngle(kin.prevHeadingRad, body.headingRad, t), 0, 0);
      }
      mat4.fromPositionQuatScale(item.worldMatrix, tmpPos, tmpAgentQuat, UNIT_SCALE);
      vec3.copy(item.boundingCenter, tmpPos);

      const traffic = world.getComponent(id, TrafficBrainComponent);
      if (traffic) {
        item.tint[0] = traffic.paintTint[0];
        item.tint[1] = traffic.paintTint[1];
        item.tint[2] = traffic.paintTint[2];
        item.tint[3] = traffic.paintTint[3];
      }

      const steer = world.getComponent(id, SteeringComponent);
      let flasher = this.flashers.get(item);
      if (!flasher) this.flashers.set(item, (flasher = new SignalFlasher()));
      const wanted = traffic ? traffic.signalDir : world.getComponent(id, PoliceBrainComponent)?.chasing ? 0 : (steer?.signal ?? 0);
      item.signalState = flasher.lit(wanted, ctx.elapsedTime, CAR_LAMPS.signals);
      const speedNow = Math.hypot(body.velocity.x, body.velocity.z);
      if (world.getComponent(id, ParkedCarComponent)?.parked) {
        item.braking = 0;
      } else if (body.stunTimer > 0 || kin.reverseSec > 0) {
        item.braking = 0.85;
      } else if (steer && (!steer.hasTarget || steer.targetSpeed < 0.8)) {
        item.braking = speedNow < 1.2 ? 0.85 : 1.0;
      } else if (steer && speedNow > steer.targetSpeed + 1.8) {
        item.braking = clamp((speedNow - steer.targetSpeed) / 5.0, 0.3, 1.0);
      } else {
        item.braking = 0;
      }

      const shadow = world.getComponent(id, ShadowCasterComponent);
      if (!shadow) continue;
      // On the ground under the car (a bridge deck stands above the street).
      const groundY = car && body.rideHeight !== undefined ? Math.max(0, tmpPos.y - body.rideHeight) : 0;
      vec3.set(tmpShadowPos, tmpPos.x, groundY + 0.048, tmpPos.z);
      vec3.set(tmpShadowScale, shadow.scaleX, 1, shadow.scaleZ);
      if (car) quat.fromEulerYXZ(tmpAgentQuat, lerpAngle(kin.prevHeadingRad, body.headingRad, t), 0, 0);
      mat4.fromPositionQuatScale(shadow.item.worldMatrix, tmpShadowPos, tmpAgentQuat, tmpShadowScale);
      vec3.set(shadow.item.boundingCenter, tmpPos.x, 0.05, tmpPos.z);
    }

    // Pedestrians: same blend between their last two steps.
    const peds = world.query(PedestrianBrainComponent, RenderableComponent);
    for (let i = 0; i < peds.length; i++) {
      const ped = world.requireComponent(peds[i], PedestrianBrainComponent);
      const item = world.requireComponent(peds[i], RenderableComponent).items[0];
      vec3.lerp(tmpPos, ped.prevPosition, ped.position, ctx.alpha);
      let heading = lerpAngle(ped.prevHeadingRad, ped.headingRad, ctx.alpha);
      let pitch = 0;
      let roll = 0;
      if (ped.diveTimer > 0) {
        const p = 1 - ped.diveTimer / ped.diveDuration;
        const arc = Math.sin(p * Math.PI);
        pitch = 0.85 * arc;
        roll = 0.35 * arc;
      } else if (ped.hopTimer > 0) {
        const p = 1 - ped.hopTimer / ped.hopDuration;
        pitch = -0.18 * Math.sin(p * Math.PI);
      } else {
        // Idle and walk animation: a bob in step while walking, a slow weight shift while standing.
        const phase = peds[i] * 1.7;
        const stepped = Math.hypot(ped.position.x - ped.prevPosition.x, ped.position.z - ped.prevPosition.z);
        if (stepped > 0.002) {
          tmpPos.y += Math.abs(Math.sin(ctx.elapsedTime * 2 * ped.walkSpeed + phase)) * WALK_BOB_M;
        } else {
          heading += Math.sin(ctx.elapsedTime * 0.9 + phase) * IDLE_SWAY_RAD;
          tmpPos.y += Math.sin(ctx.elapsedTime * 1.6 + phase) * IDLE_BREATH_M;
        }
      }
      quat.fromEulerYXZ(tmpAgentQuat, heading, pitch, roll);
      const scale = world.getComponent(peds[i], PedestrianBodyComponent)?.scale ?? UNIT_SCALE;
      mat4.fromPositionQuatScale(item.worldMatrix, tmpPos, tmpAgentQuat, scale);
      vec3.copy(item.boundingCenter, tmpPos);
    }
  }
}

// Shared, never mutated: assigning one of these allocates nothing.
const TINT_PLAIN: [number, number, number, number] = [1, 1, 1, 1];

/** Police lights and damage: a chasing car's or a roadblock's roof bar flashes, dents show, and a wreck is dark. */
export class PoliceLightsSystem extends System {
  public readonly name = 'PoliceLightsSystem';
  public override readonly phase = 'presentation';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const police = world.query(PoliceBrainComponent, RenderableComponent);
    for (let i = 0; i < police.length; i++) {
      const id = police[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      const item = world.requireComponent(id, RenderableComponent).items[0];
      item.beacon = isActive(world, id) && beaconFlashes(p) ? beaconState(ctx.elapsedTime, CAR_LAMPS.beacon) : 0;
      item.tint = p.wrecked ? TINT_WRECK : TINT_PLAIN;
      if (p.wrecked) item.braking = 0;
      const dents = world.getComponent(id, KinematicBodyComponent)?.vehicle?.deformLevels;
      if (dents) dent(item, dents, p.wrecked);
    }
  }
}

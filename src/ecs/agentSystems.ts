import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, lerp, mat4, quat, vec3, Vec3 } from '../engine/math';
import {
  AgentPhysicsBody,
  DynamicPropBody,
  raycastWorld,
  resolveAgentAgentCollision,
  resolveAgentPropCollision,
  resolveAgentStaticCollision,
  resolveVehicleAgentCollision,
  StaticCollider,
} from '../engine/physics';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PlayerVehicleComponent,
  RenderableComponent,
  ShadowCasterComponent,
  SteeringComponent,
} from './components';
import { AgentImpactEvent } from './events';
import { CityResource } from './resources';

/*
 * Single-job systems shared by every AI body. Brains (aiSystems.ts) only fill
 * in SteeringComponent; these move the bodies, keep them out of buildings,
 * resolve hits with the player and copy poses into render items.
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

/** Pinned this long (asked to drive, barely moving) before backing out. */
const WEDGED_AFTER_SEC = 0.8;
/** How long a pinned body reverses, swinging its nose toward the target. */
const REVERSE_SEC = 1.1;
const REVERSE_SPEED = 7;

/**
 * Counts how long a body has been asked to drive somewhere but is barely
 * moving: nose against a wall, or caught mid U-turn between the wall the
 * whisker avoids and the target behind it. Brains that mean to wait (red
 * lights, queues, roadblocks) ask for no speed, so they never count.
 * Reads the velocity left by last step's collisions.
 */
function watchForWedge(kin: KinematicBodyComponent, steer: SteeringComponent, dt: number): void {
  const { body } = kin;
  const speed = Math.hypot(body.velocity.x, body.velocity.z);
  const toTarget = Math.hypot(steer.targetX - body.position.x, steer.targetZ - body.position.z);
  const pinned = steer.targetSpeed > 4 && toTarget > 6 && speed < Math.max(1.5, steer.targetSpeed * 0.12);
  kin.wedgedSec = pinned ? kin.wedgedSec + dt : 0;
  if (kin.wedgedSec >= WEDGED_AFTER_SEC) {
    kin.wedgedSec = 0;
    kin.reverseSec = REVERSE_SEC;
  }
}

/** Reverse away from whatever pinned the body, turning so it faces the target when done. */
function backOut(body: AgentPhysicsBody, steer: SteeringComponent, dt: number): void {
  const desiredHeading = Math.atan2(-(steer.targetX - body.position.x), -(steer.targetZ - body.position.z));
  const turn = steer.turnRate * dt;
  body.headingRad += clamp(angleDiff(body.headingRad, desiredHeading), -turn, turn);
  const vx = Math.sin(body.headingRad) * REVERSE_SPEED;
  const vz = Math.cos(body.headingRad) * REVERSE_SPEED;
  const k = 1 - Math.exp(-8 * dt);
  body.velocity.x = lerp(body.velocity.x, vx, k);
  body.velocity.z = lerp(body.velocity.z, vz, k);
}

/** Turns toward the steering target, eases speed, feels ahead for walls, and integrates. */
export class AgentLocomotionSystem extends System {
  public readonly name = 'AgentLocomotionSystem';
  public override readonly phase = 'simulation';
  private readonly nearby: StaticCollider[] = [];
  private readonly probeOrigin: Vec3 = vec3.create();
  private readonly probeDir: Vec3 = vec3.create();

  public update(world: ECSWorld, ctx: SystemContext): void {
    const city = world.getResource(CityResource)?.city;
    const agents = world.query(KinematicBodyComponent, SteeringComponent);
    const dt = ctx.dt;

    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      const kin = world.requireComponent(id, KinematicBodyComponent);
      // The step starts here for every AI body: remember where it was, for render interpolation.
      kin.capturePrev();
      if (!isActive(world, id)) continue;
      const { body } = kin;
      const steer = world.requireComponent(id, SteeringComponent);

      if (body.stunTimer > 0) {
        // Knocked loose: skid freely until the stun wears off.
        body.stunTimer = Math.max(0, body.stunTimer - dt);
        body.velocity.x *= Math.pow(0.18, dt);
        body.velocity.z *= Math.pow(0.18, dt);
      } else if (!steer.hasTarget) {
        body.velocity.x *= Math.pow(0.2, dt);
        body.velocity.z *= Math.pow(0.2, dt);
      } else if (kin.reverseSec > 0) {
        kin.reverseSec = Math.max(0, kin.reverseSec - dt);
        backOut(body, steer, dt);
      } else {
        watchForWedge(kin, steer, dt);
        this.steerToward(body, steer, city?.spatialGrid, dt);
      }

      body.position.x += body.velocity.x * dt;
      body.position.z += body.velocity.z * dt;
      // On the ground under it: a bridge deck stands above the street.
      if (city && body.rideHeight !== undefined) body.position.y = body.rideHeight + city.groundHeightAt(body.position.x, body.position.z);
    }
  }

  private steerToward(
    body: AgentPhysicsBody,
    steer: SteeringComponent,
    grid: { queryRadius(x: number, z: number, r: number, out: StaticCollider[]): StaticCollider[] } | undefined,
    dt: number,
  ): void {
    const dx = steer.targetX - body.position.x;
    const dz = steer.targetZ - body.position.z;
    const desiredHeading = Math.atan2(-dx, -dz);
    const turn = steer.turnRate * dt;
    body.headingRad += clamp(angleDiff(body.headingRad, desiredHeading), -turn, turn);

    const fx = -Math.sin(body.headingRad);
    const fz = -Math.cos(body.headingRad);

    // Forward whisker: steer away from walls before touching them.
    let speedMul = 1.0;
    if (grid) {
      this.nearby.length = 0;
      const cols = grid.queryRadius(body.position.x, body.position.z, 16, this.nearby);
      vec3.set(this.probeOrigin, body.position.x, 0.7, body.position.z);
      vec3.set(this.probeDir, fx, 0, fz);
      const hit = raycastWorld(this.probeOrigin, this.probeDir, 7.5, cols);
      if (hit && hit.distance < 7.2) {
        // cross is -d(forward·normal)/dheading, so turning against its sign swings the
        // nose off the wall. (Turning with it steered cars square into walls, where
        // they stayed pinned.) Head-on, turn toward the side the target is on.
        const cross = fx * hit.normal.z - fz * hit.normal.x;
        const side = angleDiff(body.headingRad, desiredHeading);
        const away = cross > 0.05 ? -1 : cross < -0.05 ? 1 : side >= 0 ? 1 : -1;
        body.headingRad += away * steer.turnRate * 1.4 * dt;
        speedMul = hit.distance < 3.5 ? 0.25 : 0.6;
      }
    }

    const vx = -Math.sin(body.headingRad) * steer.targetSpeed * speedMul;
    const vz = -Math.cos(body.headingRad) * steer.targetSpeed * speedMul;
    const k = 1 - Math.exp(-6 * dt);
    body.velocity.x = lerp(body.velocity.x, vx, k);
    body.velocity.z = lerp(body.velocity.z, vz, k);
  }
}

/**
 * Keeps AI bodies out of buildings and inside the city. The whisker in
 * locomotion only steers; without this pass a body that was shoved or turned
 * too late drove straight through walls.
 */
/**
 * AI vehicles bumping into each other and knocking street props over.
 * Runs before AgentStaticCollisionSystem so walls get the last word.
 */
export class AgentTrafficCollisionSystem extends System {
  public readonly name = 'AgentTrafficCollisionSystem';
  public override readonly phase = 'collision';
  private readonly bodies: AgentPhysicsBody[] = [];
  private readonly nearbyProps: DynamicPropBody[] = [];

  public update(world: ECSWorld): void {
    const bodies = this.bodies;
    bodies.length = 0;
    const agents = world.query(KinematicBodyComponent);
    for (let i = 0; i < agents.length; i++) {
      if (isActive(world, agents[i])) bodies.push(world.requireComponent(agents[i], KinematicBodyComponent).body);
    }

    // Every pair once. A few dozen cars, so the plain double loop with a cheap
    // bounding check costs less than keeping a broadphase up to date.
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        const reach = a.radius + b.radius;
        if (Math.abs(a.position.x - b.position.x) >= reach || Math.abs(a.position.z - b.position.z) >= reach) continue;
        resolveAgentAgentCollision(a, b);
      }
    }

    const grid = world.getResource(CityResource)?.city.propGrid;
    if (!grid) return;
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      const near = grid.query(a.position.x, a.position.z, a.radius + 1.5, this.nearbyProps);
      for (let k = 0; k < near.length; k++) resolveAgentPropCollision(a, near[k]);
    }
  }
}

export class AgentStaticCollisionSystem extends System {
  public readonly name = 'AgentStaticCollisionSystem';
  public override readonly phase = 'collision';
  private readonly nearby: StaticCollider[] = [];

  public update(world: ECSWorld): void {
    const city = world.getResource(CityResource)?.city;
    if (!city) return;
    const agents = world.query(KinematicBodyComponent);
    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!isActive(world, id)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      this.nearby.length = 0;
      const cols = city.spatialGrid.queryRadius(body.position.x, body.position.z, body.radius + 4, this.nearby);
      resolveAgentStaticCollision(body, cols);

      // The city edge stops the body like a wall would: no speed left into it, so
      // a car pressing on the edge reads as pinned (see watchForWedge).
      const bound = city.halfExtent - body.radius - 2;
      if (Math.abs(body.position.x) > bound) {
        body.position.x = clamp(body.position.x, -bound, bound);
        if (body.velocity.x * body.position.x > 0) body.velocity.x = 0;
      }
      if (Math.abs(body.position.z) > bound) {
        body.position.z = clamp(body.position.z, -bound, bound);
        if (body.velocity.z * body.position.z > 0) body.velocity.z = 0;
      }
    }
  }
}

/** Mass-weighted bumps between the player's car and AI bodies; sends AgentImpactEvent. */
export class AgentPlayerCollisionSystem extends System {
  public readonly name = 'AgentPlayerCollisionSystem';
  public override readonly phase = 'collision';
  /** Off when the server owns the player's car (see `Simulation.agentCollisions`). */
  public enabled = true;

  public update(world: ECSWorld): void {
    if (!this.enabled) return;
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return;
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const agents = world.query(KinematicBodyComponent);
    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!isActive(world, id)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const hit = resolveVehicleAgentCollision(player, body);
      if (hit.collided) world.events.send(AgentImpactEvent, new AgentImpactEvent(id, hit.deltaV));
    }
  }
}

const tmpAgentQuat = quat.identity();

/** Past this, a jump between steps is a teleport (reset, roadblock call-in): snap, don't glide. */
const SNAP_DISTANCE_M = 20;
const UNIT_SCALE: Readonly<Vec3> = { x: 1, y: 1, z: 1 };
const tmpPos = vec3.create();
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
      quat.fromEulerYXZ(tmpAgentQuat, lerpAngle(kin.prevHeadingRad, body.headingRad, t), 0, 0);
      mat4.fromPositionQuatScale(item.worldMatrix, tmpPos, tmpAgentQuat, UNIT_SCALE);
      vec3.copy(item.boundingCenter, tmpPos);

      const shadow = world.getComponent(id, ShadowCasterComponent);
      if (!shadow) continue;
      vec3.set(tmpShadowPos, tmpPos.x, 0.048, tmpPos.z);
      vec3.set(tmpShadowScale, shadow.scaleX, 1, shadow.scaleZ);
      mat4.fromPositionQuatScale(shadow.item.worldMatrix, tmpShadowPos, tmpAgentQuat, tmpShadowScale);
      vec3.set(shadow.item.boundingCenter, tmpPos.x, 0.05, tmpPos.z);
    }

    // Pedestrians: same blend between their last two steps.
    const peds = world.query(PedestrianBrainComponent, RenderableComponent);
    for (let i = 0; i < peds.length; i++) {
      const ped = world.requireComponent(peds[i], PedestrianBrainComponent);
      const item = world.requireComponent(peds[i], RenderableComponent).items[0];
      vec3.lerp(tmpPos, ped.prevPosition, ped.position, ctx.alpha);
      quat.fromEulerYXZ(tmpAgentQuat, lerpAngle(ped.prevHeadingRad, ped.headingRad, ctx.alpha), 0, 0);
      mat4.fromPositionQuatScale(item.worldMatrix, tmpPos, tmpAgentQuat, UNIT_SCALE);
      vec3.copy(item.boundingCenter, tmpPos);
    }
  }
}

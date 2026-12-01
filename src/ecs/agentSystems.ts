import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, lerp, mat4, quat, vec3, Vec3 } from '../engine/math';
import {
  AgentPhysicsBody,
  raycastWorld,
  resolveAgentStaticCollision,
  resolveVehicleAgentCollision,
  StaticCollider,
} from '../engine/physics';
import {
  ActiveComponent,
  KinematicBodyComponent,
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
      if (!isActive(world, id)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const steer = world.requireComponent(id, SteeringComponent);

      if (body.stunTimer > 0) {
        // Knocked loose: skid freely until the stun wears off.
        body.stunTimer = Math.max(0, body.stunTimer - dt);
        body.velocity.x *= Math.pow(0.18, dt);
        body.velocity.z *= Math.pow(0.18, dt);
      } else if (!steer.hasTarget) {
        body.velocity.x *= Math.pow(0.2, dt);
        body.velocity.z *= Math.pow(0.2, dt);
      } else {
        this.steerToward(body, steer, city?.spatialGrid, dt);
      }

      body.position.x += body.velocity.x * dt;
      body.position.z += body.velocity.z * dt;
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
        const cross = fx * hit.normal.z - fz * hit.normal.x;
        body.headingRad += (cross >= 0 ? 1 : -1) * steer.turnRate * 1.4 * dt;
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

      const bound = city.halfExtent - body.radius - 2;
      body.position.x = clamp(body.position.x, -bound, bound);
      body.position.z = clamp(body.position.z, -bound, bound);
    }
  }
}

/** Mass-weighted bumps between the player's car and AI bodies; sends AgentImpactEvent. */
export class AgentPlayerCollisionSystem extends System {
  public readonly name = 'AgentPlayerCollisionSystem';
  public override readonly phase = 'collision';

  public update(world: ECSWorld): void {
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

/** Copies each AI body's pose into its first render item and its blob shadow. */
export class AgentVisualSyncSystem extends System {
  public readonly name = 'AgentVisualSyncSystem';
  public override readonly phase = 'presentation';

  public update(world: ECSWorld): void {
    const agents = world.query(KinematicBodyComponent, RenderableComponent);
    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!isActive(world, id)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const item = world.requireComponent(id, RenderableComponent).items[0];
      quat.fromEulerYXZ(tmpAgentQuat, body.headingRad, 0, 0);
      mat4.fromPositionQuatScale(item.worldMatrix, body.position, tmpAgentQuat, { x: 1, y: 1, z: 1 });
      vec3.copy(item.boundingCenter, body.position);

      const shadow = world.getComponent(id, ShadowCasterComponent);
      if (!shadow) continue;
      mat4.fromPositionQuatScale(
        shadow.item.worldMatrix,
        { x: body.position.x, y: 0.048, z: body.position.z },
        tmpAgentQuat,
        { x: shadow.scaleX, y: 1, z: shadow.scaleZ },
      );
      vec3.set(shadow.item.boundingCenter, body.position.x, 0.05, body.position.z);
    }
  }
}

import { setupGrip } from '../game/raceSetup';
import { ECSWorld, type EntityId, System, SystemContext } from '@metro/shared';
import { clamp, flatLength, lerp, vec3, Vec3 } from '../engine/math';
import {
  AgentPhysicsBody,
  DynamicPropBody,
  raycastWorld,
  resolveAgentAgentCollision,
  resolveAgentPropCollision,
  resolveAgentStaticCollision,
  resolveVehicleAgentCollision,
  RaycastVehicle,
  StaticCollider,
  type SpatialHashGrid,
} from '../engine/physics';
import { PropGrid } from '../engine/propGrid';
import { CAR_CLIMB_M } from '../game/deckWalls';
import type { CitySim } from '../game/citySim';
import {
  AiDriveInputs,
  AiDriveTarget,
  AiLookAhead,
  angleDiff as aiAngleDiff,
  applyAssistedStabilization,
  backOutInputs,
  coastInputs,
  cornerSpeed,
  driveToward,
  vehicleHeading,
} from '../sim/aiDriver';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  SteeringComponent,
  REVERSE_MS,
  TrafficBrainComponent,
} from './components';
import { AgentCrashEvent, AgentImpactEvent, AgentPropSmashEvent } from './events';
import { CityResource, MissionResource } from './resources';

/** Two AI cars closing faster than this, m/s, make a crash sound. */
export const AUDIBLE_CRASH_MS = 3;

/*
 * Single-job systems shared by every AI body. Brains (aiSystems.ts) only fill
 * in SteeringComponent; these move the bodies, keep them out of buildings,
 * and resolve hits with the player. Drawing them is
 * agentVisualSystems.ts.
 */

/** How far ahead a driver feels for walls. */
const WHISKER_M = 7.5;

function isActive(world: ECSWorld, id: number): boolean {
  return world.getComponent(id, ActiveComponent)?.active !== false;
}

function angleDiff(from: number, to: number): number {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** A body moved further than this between steps was put there on purpose (collisions never move it so far). */
const TELEPORT_M = 3;
/** Pinned this long (asked to drive, barely moving) before backing out. */
const WEDGED_AFTER_SEC = 0.8;
/** How long a pinned body reverses, swinging its nose toward the target. */
const REVERSE_SEC = 1.1;
/** Sideways grip of a car knocked loose: it skids off instead of standing like a wall. */
const KNOCKED_GRIP = 0.25;
/** Asked to go faster than this to somewhere further off than this, a car means to get on: a bus takes a turn at 4 m/s. */
const WANTS_ON_MS = 2;
const WANTS_ON_M = 3;
/** How long an AI car holds the brake to back out: stop, the pause before reverse, then about a second rolling back. */
const CAR_REVERSE_SEC = 2;

/**
 * Counts how long a body has been asked to drive somewhere but is barely
 * moving: nose against a wall, or caught mid U-turn between the wall the
 * whisker avoids and the target behind it. Brains that mean to wait (red
 * lights, queues, roadblocks) ask for no speed, so they never count.
 * Reads the velocity left by last step's collisions. A car `grinding` along a
 * wall it can't get past counts, too.
 */
function watchForWedge(kin: KinematicBodyComponent, steer: SteeringComponent, dt: number, reverseFor = REVERSE_SEC, grinding = false): void {
  const { body } = kin;
  const speed = flatLength(body.velocity.x, body.velocity.z);
  const toTarget = flatLength(steer.targetX - body.position.x, steer.targetZ - body.position.z);
  const pinned = steer.targetSpeed > WANTS_ON_MS && toTarget > WANTS_ON_M && (grinding || speed < Math.max(1.5, steer.targetSpeed * 0.12));
  kin.wedgedSec = pinned ? kin.wedgedSec + dt : 0;
  if (kin.wedgedSec >= WEDGED_AFTER_SEC) {
    kin.wedgedSec = 0;
    kin.reverseSec = reverseFor;
    kin.reverseMs = REVERSE_MS;
  }
}

/** Minimum turning radius (m) for Ackermann/bicycle kinematics; scales slightly with vehicle length. */
export function minTurnRadiusFor(body: Readonly<AgentPhysicsBody>): number {
  return Math.max(4.0, (body.halfLength ?? 2.2) * 2.0);
}

/** A car that is to hold still has its handbrake on below this, m/s: any faster it would slide. */
const HOLD_BELOW_MS = 3;

/** Reverse away from whatever pinned the body, turning proportionally to reverse speed so it never pivots in place. */
function backOut(body: AgentPhysicsBody, steer: SteeringComponent, backMs: number, dt: number): void {
  const speedNow = flatLength(body.velocity.x, body.velocity.z);
  const desiredHeading = Math.atan2(-(steer.targetX - body.position.x), -(steer.targetZ - body.position.z));
  const turn = Math.min(steer.turnRate, speedNow / minTurnRadiusFor(body)) * dt;
  body.headingRad += clamp(angleDiff(body.headingRad, desiredHeading), -turn, turn);
  const vx = Math.sin(body.headingRad) * backMs;
  const vz = Math.cos(body.headingRad) * backMs;
  const k = 1 - Math.exp(-8 * dt);
  body.velocity.x = lerp(body.velocity.x, vx, k);
  body.velocity.z = lerp(body.velocity.z, vz, k);
}

/** Turns toward the steering target, eases speed, feels ahead for walls, and integrates. */
/** How fast a kinematic car may come down onto the ground below it (m/s). */
const MAX_SETTLE_MS = 5;

export class AgentLocomotionSystem extends System {
  public readonly name = 'AgentLocomotionSystem';
  public override readonly phase = 'simulation';
  private readonly nearby: StaticCollider[] = [];
  private readonly probeOrigin: Vec3 = vec3.create();
  private readonly probeDir: Vec3 = vec3.create();
  private readonly inputs: AiDriveInputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private readonly nextPoint = { x: 0, z: 0 };
  private readonly eyes = new AiLookAhead();
  private readonly emptyProps = new PropGrid([]);
  private readonly target: AiDriveTarget = { x: 0, z: 0, speed: 0, next: null, cornerAccel: 6.5 };

  public update(world: ECSWorld, ctx: SystemContext): void {
    const city = world.getResource(CityResource)?.city;
    const agents = world.query(KinematicBodyComponent, SteeringComponent);
    const players = world.query(PlayerVehicleComponent);
    const playerPos = players.length > 0 ? world.requireComponent(players[0], PlayerVehicleComponent).vehicle.position : null;
    const dt = ctx.dt;
    // A race's own weather slows its drivers and the police like the player; the rest drive slowly enough.
    const race = world.getResource(MissionResource)?.manager.getCurrentMission();
    const grip = race ? setupGrip(race) : 1;

    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      const kin = world.requireComponent(id, KinematicBodyComponent);
      // The step starts here for every AI body: remember where it was, for render interpolation.
      kin.capturePrev();
      if (!isActive(world, id)) continue;
      const { body } = kin;
      const steer = world.requireComponent(id, SteeringComponent);

      if (kin.vehicle && city) {
        kin.vehicle.weatherGripMultiplier = grip !== 1 && (world.hasComponent(id, RivalBrainComponent) || world.hasComponent(id, PoliceBrainComponent)) ? grip : 1;
        this.driveCar(kin, kin.vehicle, steer, city, dt, playerPos);
        continue;
      }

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
        backOut(body, steer, kin.reverseMs, dt);
      } else {
        watchForWedge(kin, steer, dt);
        this.steerToward(body, steer, city?.spatialGrid, dt);
      }

      body.position.x += body.velocity.x * dt;
      body.position.z += body.velocity.z * dt;
      // Ground-clamp kinematic agents onto bridge decks, freeway ramps, and hills (passing current Y so decks resolve cleanly).
      // Past the edge of the map there is only the road it drives out on, as high as where it left.
      if (city?.groundHeightAt && !(isPast(body, city.halfExtent) && leavesTown(world, id))) {
        const ride = body.rideHeight ?? 0.65;
        const prevGround = body.position.y - ride;
        const nextGround = city.groundHeightAt(body.position.x, body.position.z, prevGround, CAR_CLIMB_M);
        if (prevGround > 2.0 && nextGround < prevGround - 2.0) {
          // Stay gently airborne/supported briefly while steering back inside the guardrails instead of snapping down through the deck.
          body.position.y = Math.max(ride + nextGround, body.position.y - 2.2 * dt);
        } else {
          // Up at once, down no faster than a car settles: a ramp's lip is a dip, not a jolt.
          body.position.y = Math.max(ride + nextGround, body.position.y - MAX_SETTLE_MS * dt);
        }
      }
    }
  }

  /**
   * One step of an AI car on the player's physics: take in what collisions did
   * to the body since the last step, work out the driver's inputs, step the car
   * and hand its pose back to the body.
   */
  private driveCar(
    kin: KinematicBodyComponent,
    v: RaycastVehicle,
    steer: SteeringComponent,
    city: CitySim,
    dt: number,
    playerPos: Readonly<Vec3> | null,
  ): void {
    const { body } = kin;
    const moved = flatLength(body.position.x - kin.syncedX, body.position.z - kin.syncedZ);
    if (moved > TELEPORT_M || body.headingRad !== kin.syncedHeadingRad) {
      // Put somewhere on purpose (respawn, roadblock, race grid): the car goes there, at rest.
      const { health, deformLevels } = v;
      const gY = city.groundHeightAt ? city.groundHeightAt(body.position.x, body.position.z, body.position.y) : 0;
      v.reset(body.position.x, gY + (body.rideHeight ?? 0.6), body.position.z, body.headingRad);
      v.health = health;
      v.deformLevels = deformLevels;
      kin.prevX = body.position.x;
      kin.prevZ = body.position.z;
      kin.prevHeadingRad = body.headingRad;
    } else {
      // Bumps with other cars and the player moved the body: the car feels them too.
      v.position.x = body.position.x;
      v.position.z = body.position.z;
    }
    v.velocity.x = body.velocity.x;
    v.velocity.z = body.velocity.z;

    const inputs = this.inputs;
    if (body.stunTimer > 0) {
      // Knocked loose: nobody at the wheel until the driver catches the car.
      body.stunTimer = Math.max(0, body.stunTimer - dt);
      coastInputs(inputs);
    } else if (!steer.hasTarget) {
      this.target.x = v.position.x;
      this.target.z = v.position.z;
      this.target.speed = 0;
      this.target.next = null;
      this.target.onLine = false;
      driveToward(v, this.target, inputs);
    } else if (kin.reverseSec > 0) {
      kin.reverseSec = Math.max(0, kin.reverseSec - dt);
      backOutInputs(v, steer.targetX, steer.targetZ, inputs);
    } else {
      // A car needs its stop and the pause before reverse engages, then room to swing round.
      watchForWedge(kin, steer, dt, CAR_REVERSE_SEC, v.grindsOnWall);
      const t = this.target;
      t.x = steer.targetX;
      t.z = steer.targetZ;
      t.speed = steer.targetSpeed;
      t.cornerAccel = steer.cornerAccel;
      t.onLine = steer.onLine;
      if (steer.hasNext) {
        this.nextPoint.x = steer.nextX;
        this.nextPoint.z = steer.nextZ;
        t.next = this.nextPoint;
      } else {
        t.next = null;
      }
      driveToward(v, t, inputs);
      this.eyes.apply(v, city.spatialGrid, steer.targetX, steer.targetZ, inputs, steer.postsClear);
      if (steer.hold && Math.abs(v.forwardSpeedMs) < HOLD_BELOW_MS) inputs.handbrake = true;
      if (steer.throttleScale !== 1 && inputs.throttle > 0) {
        inputs.throttle = clamp(inputs.throttle * steer.throttleScale, 0, 1);
      }
    }

    // Hero-bubble LOD physics: full 180 Hz sub-stepping near player, 60 Hz for distant AI.
    let aiSubSteps = 1;
    if (playerPos) {
      const dx = body.position.x - playerPos.x;
      const dz = body.position.z - playerPos.z;
      if (dx * dx + dz * dz < 80 * 80) aiSubSteps = 3;
    }

    const origForce = v.config.engineForce;
    const origGrip = v.config.lateralGrip;
    v.config.engineForce = origForce * clamp(steer.engineBoost, 0.8, 1.35);
    v.config.lateralGrip = origGrip * (body.stunTimer > 0 ? KNOCKED_GRIP : clamp(steer.gripBoost, 0.85, 1.25));
    try {
      v.step(
        inputs,
        city.spatialGrid,
        city.propGrid ?? this.emptyProps,
        city.halfExtent ?? 400,
        dt,
        city.getSurfaceAt,
        undefined,
        aiSubSteps,
      );
    } finally {
      v.config.engineForce = origForce;
      v.config.lateralGrip = origGrip;
    }

    if (
      steer.steeringMode === 'assisted' &&
      steer.hasTarget &&
      body.stunTimer <= 0 &&
      kin.reverseSec <= 0
    ) {
      applyAssistedStabilization(
        v,
        steer.targetX,
        steer.targetZ,
        dt,
        0.5,
      );
    }

    // Drove into the water: fished out onto the nearest road, as the player's car is.
    if (v.currentSurface === 'water' && v.groundedCount > 0 && city.respawnFromWater) {
      const pose = city.respawnFromWater(v.position.x, v.position.z);
      v.reset(pose.x, body.rideHeight ?? 0.6, pose.z, pose.yawRad);
    }

    body.position.x = v.position.x;
    body.position.y = v.position.y;
    body.position.z = v.position.z;
    body.velocity.x = v.velocity.x;
    body.velocity.z = v.velocity.z;
    body.headingRad = vehicleHeading(v);
    kin.syncedX = body.position.x;
    kin.syncedZ = body.position.z;
    kin.syncedHeadingRad = body.headingRad;
  }

  private steerToward(
    body: AgentPhysicsBody,
    steer: SteeringComponent,
    grid: Pick<SpatialHashGrid, 'near'> | undefined,
    dt: number,
  ): void {
    const dx = steer.targetX - body.position.x;
    const dz = steer.targetZ - body.position.z;
    const desiredHeading = Math.atan2(-dx, -dz);
    const speedNow = flatLength(body.velocity.x, body.velocity.z);
    // Ackermann/bicycle kinematics + lateral-G tire grip ceiling: a stopped car cannot rotate in place.
    const kinematicYawLimit = speedNow / minTurnRadiusFor(body);
    const gripYawLimit = speedNow > 0.5 ? steer.cornerAccel / speedNow : kinematicYawLimit;
    const maxYawRate = Math.min(steer.turnRate, kinematicYawLimit, gripYawLimit);
    const turn = maxYawRate * dt;
    const towardTarget = clamp(aiAngleDiff(body.headingRad, desiredHeading), -turn, turn);
    body.headingRad += towardTarget;

    const fx = -Math.sin(body.headingRad);
    const fz = -Math.cos(body.headingRad);

    // Slow ahead of sharp corners just like full-physics drivers when next waypoint is known.
    let targetSpd = steer.targetSpeed;
    const headingErr = Math.abs(aiAngleDiff(body.headingRad, desiredHeading));
    if (headingErr > 0.25) {
      targetSpd = Math.min(targetSpd, Math.max(4.5, cornerSpeed(headingErr, steer.cornerAccel)));
    }
    if (steer.hasNext) {
      const distTgt = flatLength(dx, dz);
      const turnAngle = Math.abs(aiAngleDiff(desiredHeading, Math.atan2(-(steer.nextX - steer.targetX), -(steer.nextZ - steer.targetZ))));
      const cap = cornerSpeed(turnAngle, steer.cornerAccel);
      if (Number.isFinite(cap) && distTgt < 42) {
        targetSpd = Math.min(targetSpd, lerp(cap, steer.targetSpeed, clamp((distTgt - 10) / 32, 0, 1)));
      }
    }

    // Forward whisker: steer away from walls before touching them, only as the car actually rolls.
    let speedMul = 1.0;
    if (grid) {
      this.nearby.length = 0;
      const cols = grid.near(body.position.x + fx * WHISKER_M * 0.5, body.position.z + fz * WHISKER_M * 0.5, WHISKER_M * 0.5 + 0.1, this.nearby);
      vec3.set(this.probeOrigin, body.position.x, Math.max(0.7, body.position.y), body.position.z);
      vec3.set(this.probeDir, fx, 0, fz);
      const hit = raycastWorld(this.probeOrigin, this.probeDir, WHISKER_M, cols);
      if (hit && hit.distance < 7.2) {
        const cross = fx * hit.normal.z - fz * hit.normal.x;
        const side = angleDiff(body.headingRad, desiredHeading);
        // cross is -d(forward·normal)/dheading, so turning against its sign swings the
        // nose off the wall. Head-on, turn toward the side the target is on. The turn
        // toward the target is taken back first: the two would cancel out.
        const normalSide = cross > 0.05 ? -1 : cross < -0.05 ? 1 : 0;
        // In a tight turn already, keep turning: the wall is on the way round.
        const away = normalSide === 0 || Math.abs(side) > 0.7 ? (side >= 0 ? 1 : -1) : normalSide;
        body.headingRad += away * Math.min(kinematicYawLimit, steer.turnRate * 1.4) * dt - towardTarget;
        speedMul = hit.distance < 3.5 ? 0.25 : 0.6;
      }
    }

    const vx = -Math.sin(body.headingRad) * targetSpd * speedMul;
    const vz = -Math.cos(body.headingRad) * targetSpd * speedMul;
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
/** Two cars further apart in height than this are on different levels (a deck and the street below). */
const LEVEL_APART_M = 2.5;

export class AgentTrafficCollisionSystem extends System {
  public readonly name = 'AgentTrafficCollisionSystem';
  public override readonly phase = 'collision';
  private readonly bodies: AgentPhysicsBody[] = [];
  private readonly onWheels: boolean[] = [];
  /** How far each body reaches from its middle. */
  private readonly spans: number[] = [];
  private readonly nearbyProps: DynamicPropBody[] = [];

  public update(world: ECSWorld): void {
    const bodies = this.bodies;
    const onWheels = this.onWheels;
    bodies.length = 0;
    onWheels.length = 0;
    const spans = this.spans;
    spans.length = 0;
    const agents = world.query(KinematicBodyComponent);
    for (let i = 0; i < agents.length; i++) {
      if (!isActive(world, agents[i])) continue;
      const kin = world.requireComponent(agents[i], KinematicBodyComponent);
      const { body } = kin;
      bodies.push(body);
      spans.push(body.halfLength !== undefined && body.halfWidth !== undefined ? flatLength(body.halfLength, body.halfWidth) : body.radius);
      onWheels.push(kin.vehicle !== null);
    }

    // Every pair once. A few dozen cars, so the plain double loop with a cheap
    // bounding check costs less than keeping a broadphase up to date.
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      const aSpan = spans[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        const reach = aSpan + spans[j];
        if (Math.abs(a.position.x - b.position.x) >= reach || Math.abs(a.position.z - b.position.z) >= reach) continue;
        // One on a freeway, the other on the street under it.
        if (Math.abs(a.position.y - b.position.y) > LEVEL_APART_M) continue;
        const closing = resolveAgentAgentCollision(a, b);
        if (closing >= AUDIBLE_CRASH_MS) {
          world.events.send(
            AgentCrashEvent,
            new AgentCrashEvent((a.position.x + b.position.x) / 2, (a.position.y + b.position.y) / 2 + 0.6, (a.position.z + b.position.z) / 2, closing),
          );
        }
      }
    }

    const grid = world.getResource(CityResource)?.city.propGrid;
    if (!grid) return;
    for (let i = 0; i < bodies.length; i++) {
      // A car on the player's physics knocks props over itself, as the player's car does.
      if (onWheels[i]) continue;
      const a = bodies[i];
      const near = grid.query(a.position.x, a.position.z, a.radius + 1.5, this.nearbyProps);
      for (let k = 0; k < near.length; k++) {
        if (resolveAgentPropCollision(a, near[k])) {
          world.events.send(AgentPropSmashEvent, new AgentPropSmashEvent(near[k].position.x, near[k].position.y, near[k].position.z));
        }
      }
    }
  }
}

const isPast = ({ position }: Readonly<AgentPhysicsBody>, boundM: number): boolean => Math.abs(position.x) > boundM || Math.abs(position.z) > boundM;

/** Whether a car is on its way out of town, past the end of a road. */
const leavesTown = (world: ECSWorld, id: EntityId): boolean => (world.getComponent(id, TrafficBrainComponent)?.leavesBy ?? -1) >= 0;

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
      const cols = city.spatialGrid.near(body.position.x, body.position.z, body.radius + 4, this.nearby);
      resolveAgentStaticCollision(body, cols);

      // The city edge stops the body like a wall would: no speed left into it, so
      // a car pressing on the edge reads as pinned (see watchForWedge).
      const bound = city.halfExtent - body.radius - 2;
      if (!isPast(body, bound) || leavesTown(world, id)) continue;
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
      if (Math.abs(player.position.y - body.position.y) > LEVEL_APART_M) continue;
      const hit = resolveVehicleAgentCollision(player, body);
      if (hit.collided) world.events.send(AgentImpactEvent, new AgentImpactEvent(id, hit.deltaV));
    }
  }
}

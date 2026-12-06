import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, lerp, vec3 } from '../engine/math';
import { DifficultyTier } from '../game/missions';
import { mayStartCrossing } from '../game/crosswalks';
import { BlockReason, stepHonk } from '../game/honkRules';
import type { CitySim } from '../game/citySim';
import type { StaticCollider } from '../engine/physics';
import { drawbridgeGateClosed } from '../game/drawbridge';
import {
  distancePastRoadblock,
  pickRoadblockSite,
  RoadblockSite,
  roadblockSlots,
} from '../game/policeTactics';
import { isDiveThreat } from '../game/pedestrianRules';
import { lineOfSightClear, nearestRoadNode, planRoadRoute } from '../game/roadRoute';
import {
  barrierSpeedLimit,
  followSpeedLimit,
  laneClear,
  SWERVE_AFTER_SEC,
  SWERVE_DURATION_SEC,
  SWERVE_OFFSET_M,
  SWERVE_SPEED_FRACTION,
  signalLight,
  signalSpeedLimit,
  TrafficObstacle,
  travelAxis,
} from '../game/trafficRules';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TailTargetComponent,
  TrafficBrainComponent,
} from './components';
import { AgentImpactEvent, HonkEvent } from './events';
import { EdgeExit, reentryExit } from '../game/edgeExits';
import { CityResource, MissionResource } from './resources';

/** A chasing cop this close lunges straight at the player instead of leading them. */
const RAM_RANGE_M = 18;
/** Seconds a cop backs off after a ram before it lunges again. */
const RAM_RECOVER_SEC = 1.1;
/** Only cops this far from the player are called in to a roadblock (out of sight). */
const ROADBLOCK_CALL_IN_MIN_M = 110;
/** A roadblock is lifted once the player is this far past it, or after ROADBLOCK_MAX_SEC. */
const ROADBLOCK_CLEAR_PAST_M = 45;
const ROADBLOCK_MAX_SEC = 30;
/** How often a chasing cop checks whether a building stands between it and the player. */
const SIGHT_CHECK_SEC = 0.25;
/** Half the width a cop needs to drive straight at the player: the car plus a little room. */
const CAR_HALF_LANE_M = 1.6;
/** How often a cop with no line of sight replans its road route to the player. */
const CHASE_REPLAN_SEC = 1.0;
/** A cop counts a chase waypoint as reached inside this radius (metres). */
const CHASE_WAYPOINT_RADIUS = 10;

interface ActiveRoadblock {
  site: RoadblockSite;
  cops: number[];
  age: number;
}

/** Sideways grip drivers use in corners, m/s² (see aiDriver.ts): traffic is careful, cops and rivals push. */
const TRAFFIC_CORNER_ACCEL = 5.5;
const PATROL_CORNER_ACCEL = 6.5;
/** A cop on patrol cruises at about 58 km/h. */
const PATROL_SPEED_MS = 16;
const CHASE_CORNER_ACCEL = 10;
const RIVAL_CORNER_ACCEL = 9;

/** A rival counts a road waypoint as reached inside this radius (metres). */
const RIVAL_WAYPOINT_RADIUS = 9;
/** Pushed this far from its next waypoint, a rival plans a new route. */
const RIVAL_REPLAN_DISTANCE = 70;
/** Escape missions: seconds of heat a cop keeps after losing sight of the player. */
export const ESCAPE_HEAT_SEC = 8;
/** Escape missions: a chasing cop this close keeps its heat topped up. */
export const ESCAPE_SIGHT_M = 60;
/** Tail missions: seconds the target waits at each stop on its way. */
export const TAIL_STOP_WAIT_SEC = 2.5;
/** Tail missions: the target eases to this share of its speed while the player trails far behind. */
const TAIL_WAIT_FOR_PLAYER = 0.7;
const TAIL_CORNER_ACCEL = 6.5;
/** Traffic drives out of town only where the player is at least this far away... */
const LEAVE_UNSEEN_M = 90;
/** ...and comes back in where the player is at least this far away. */
const REENTER_UNSEEN_M = 160;

/*
 * Brains: each one decides where its agents want to go and writes that into
 * SteeringComponent. Moving, collisions and visuals live in agentSystems.ts.
 */

export class TrafficAISystem extends System {
  public readonly name = 'TrafficAISystem';
  public density = 0.75; // 0..1 fraction of spawned traffic active
  /** Reused per step: every active AI vehicle, for car-following. */
  private readonly obstacles: TrafficObstacle[] = [];
  private readonly obstacleOf = new Map<number, TrafficObstacle>();
  private readonly obstaclePool: TrafficObstacle[] = [];

  /** The city's roads out of town by dead-end node, for the bake they were read from. */
  private exitsFor: CitySim['bake'] | null = null;
  private readonly exitByNode = new Map<number, EdgeExit>();

  /**
   * A car about to reach a road out of town while the player is far from it
   * leaves: it is put on another road out of town, out of the player's sight,
   * heading back in. False (turn round as usual) when either end could be seen.
   */
  private driveOutOfTown(
    city: CitySim,
    route: RouteFollowerComponent,
    brain: TrafficBrainComponent,
    kin: KinematicBodyComponent,
    player: { x: number; z: number },
    seed: number,
  ): boolean {
    const exits = city.bake?.edgeExits; // absent in bare test cities
    if (!exits || exits.length < 2) return false;
    if (this.exitsFor !== city.bake) {
      this.exitsFor = city.bake;
      this.exitByNode.clear();
      for (const e of exits) this.exitByNode.set(e.node, e);
    }
    const out = this.exitByNode.get(route.targetNodeId);
    if (!out || Math.hypot(out.x - player.x, out.z - player.z) < LEAVE_UNSEEN_M) return false;
    const back = reentryExit(exits, out.node, player.x, player.z, REENTER_UNSEEN_M, seed);
    if (!back) return false;
    // In the right-hand lane at the edge, facing into town.
    const inX = -back.dirX;
    const inZ = -back.dirZ;
    const body = kin.body;
    body.position.x = back.x - inZ * route.laneOffset;
    body.position.z = back.z + inX * route.laneOffset;
    body.headingRad = Math.atan2(-inX, -inZ);
    vec3.set(body.velocity, 0, 0, 0);
    kin.capturePrev();
    route.currentNodeId = back.node;
    route.targetNodeId = back.inner;
    route.nextNodeId = -1;
    brain.stuckSec = 0;
    brain.swerveTimer = 0;
    return true;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    const players = world.query(PlayerVehicleComponent);
    if (!cityRes || players.length === 0) return;

    const { city } = cityRes;
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const nodes = city.roadGraph.nodes;
    if (nodes.length === 0) return;

    const agents = world.query(
      TrafficBrainComponent,
      RouteFollowerComponent,
      KinematicBodyComponent,
      SteeringComponent,
      ActiveComponent,
    );
    const activeQuota = Math.round(agents.length * clamp(this.density, 0, 1));
    for (let i = 0; i < agents.length; i++) {
      world.requireComponent(agents[i], ActiveComponent).active = i < activeQuota;
    }
    collectObstacles(world, this.obstacles, this.obstacleOf, this.obstaclePool);
    // Rammed by the player last step: an instant honk.
    const impacts = world.events.read(AgentImpactEvent);

    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;

      const brain = world.requireComponent(id, TrafficBrainComponent);
      const route = world.requireComponent(id, RouteFollowerComponent);
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const steer = world.requireComponent(id, SteeringComponent);

      const curNode = nodes[route.currentNodeId];
      const tgtNode = nodes[route.targetNodeId];
      if (!curNode || !tgtNode) continue;

      const segDx = tgtNode.x - curNode.x;
      const segDz = tgtNode.z - curNode.z;
      const segLen = Math.hypot(segDx, segDz) || 1;
      // Right-hand lane perpendicular vector
      const rightX = -segDz / segLen;
      const rightZ = segDx / segLen;

      const laneTgtX = tgtNode.x + rightX * route.laneOffset;
      const laneTgtZ = tgtNode.z + rightZ * route.laneOffset;

      const distToNode = Math.hypot(laneTgtX - body.position.x, laneTgtZ - body.position.z);
      const turnSeed = i + Math.floor(ctx.elapsedTime * 3 + route.targetNodeId);
      // A road out of town: drive out (unseen) and come back in at another, instead of turning round.
      if (distToNode < 10.5 && tgtNode.neighbors.length === 1 && this.driveOutOfTown(city, route, brain, world.requireComponent(id, KinematicBodyComponent), player.position, turnSeed)) {
        continue;
      }
      if (distToNode < 10.5 && tgtNode.neighbors.length > 0) advanceRoute(route, nodes, turnSeed);

      // Red lights at the junction ahead, then the cars in front.
      const segNode = nodes[route.targetNodeId];
      const sx = segNode.x - nodes[route.currentNodeId].x;
      const sz = segNode.z - nodes[route.currentNodeId].z;
      const sLen = Math.hypot(sx, sz) || 1;
      const distToCentre = ((segNode.x - body.position.x) * sx + (segNode.z - body.position.z) * sz) / sLen;
      const light = signalLight(segNode, travelAxis(sx, sz, segNode.axisRad), ctx.elapsedTime);
      const trafficLimit = followSpeedLimit(this.obstacleOf.get(id)!, this.obstacles, brain.cruiseSpeed);
      let desiredSpeed = Math.min(signalSpeedLimit(light, distToCentre, brain.cruiseSpeed), trafficLimit);
      // Hold short of the drawbridge while it is up or about to go up.
      const bridgeLimit = drawbridgeSpeedLimit(city, nodes[route.currentNodeId], segNode, body.position.x, brain.cruiseSpeed, ctx.elapsedTime);
      const waitingForBridge = bridgeLimit !== null;
      if (bridgeLimit !== null) desiredSpeed = Math.min(desiredSpeed, bridgeLimit);

      // Held up by traffic on a green light: worth a honk if it lasts (not at a red or the bridge).
      let blockedBy: BlockReason = null;
      if (
        !waitingForBridge &&
        light === 'green' &&
        trafficLimit < brain.cruiseSpeed * 0.2 &&
        desiredSpeed === trafficLimit
      ) {
        blockedBy = 'traffic';
      }

      // Yield if the player is directly in front
      const pdx = player.position.x - body.position.x;
      const pdz = player.position.z - body.position.z;
      const pDist = Math.hypot(pdx, pdz);
      if (pDist < 15) {
        const fx = -Math.sin(body.headingRad);
        const fz = -Math.cos(body.headingRad);
        const dot = (pdx / (pDist || 1)) * fx + (pdz / (pDist || 1)) * fz;
        if (dot > 0.65) {
          desiredSpeed = Math.min(desiredSpeed, pDist < 7 ? 0 : brain.cruiseSpeed * 0.35);
          if (pDist < 10) blockedBy = 'player';
        }
      }

      // Something parked in the lane: after a while, pull out into the next lane and go around it.
      const blockerStill =
        (blockedBy === 'player' && Math.hypot(player.velocity.x, player.velocity.z) < 1.5) || blockedBy === 'traffic';
      brain.stuckSec = blockerStill && brain.swerveTimer === 0 ? brain.stuckSec + ctx.dt : 0;
      const fwdX = -Math.sin(body.headingRad);
      const fwdZ = -Math.cos(body.headingRad);
      if (
        blockedBy &&
        brain.stuckSec >= SWERVE_AFTER_SEC[blockedBy] &&
        laneClear(body.position.x, body.position.z, fwdX, fwdZ, SWERVE_OFFSET_M, this.obstacles) &&
        laneClear(body.position.x, body.position.z, fwdX, fwdZ, SWERVE_OFFSET_M, [player.position])
      ) {
        brain.swerveTimer = SWERVE_DURATION_SEC;
        brain.stuckSec = 0;
      }
      // Where the car is across the road, and a point a little ahead along it.
      const along =
        (body.position.x - curNode.x) * (segDx / segLen) + (body.position.z - curNode.z) * (segDz / segLen);
      const across = (body.position.x - curNode.x) * rightX + (body.position.z - curNode.z) * rightZ;
      const aheadT = Math.min(along + 14, segLen);
      let steered = false;
      if (brain.swerveTimer > 0) {
        brain.swerveTimer = Math.max(0, brain.swerveTimer - ctx.dt);
        // Aim a little ahead along the road, one lane to the left of the car's own.
        const lateral = route.laneOffset - SWERVE_OFFSET_M;
        const pass = Math.min(
          signalSpeedLimit(light, distToCentre, brain.cruiseSpeed),
          brain.cruiseSpeed * SWERVE_SPEED_FRACTION,
        );
        steer.seek(
          curNode.x + (segDx / segLen) * aheadT + rightX * lateral,
          curNode.z + (segDz / segLen) * aheadT + rightZ * lateral,
          pass,
          2.8,
        );
        steered = true;
      } else if (Math.abs(across - route.laneOffset) > 0.8 && aheadT < segLen) {
        // Out of its lane (after pulling out, or knocked aside): merge back over a short distance.
        steer.seek(
          curNode.x + (segDx / segLen) * aheadT + rightX * route.laneOffset,
          curNode.z + (segDz / segLen) * aheadT + rightZ * route.laneOffset,
          desiredSpeed,
          2.8,
        );
        steered = true;
      }

      if (stepHonk(brain.honk, blockedBy, hasImpact(impacts, id), ctx.dt)) {
        const pitch = brain.hornPitch * (1 + ((id % 3) - 1) * 0.06);
        world.events.send(HonkEvent, new HonkEvent(id, body.position.x, body.position.z, pitch));
      }

      if (!steered) {
        steer.seek(laneTgtX, laneTgtZ, desiredSpeed, 2.8, TRAFFIC_CORNER_ACCEL);
        laneAfter(route, nodes, turnSeed, steer);
      }
    }
  }

}

/** Snapshots every active AI vehicle (traffic, police, rivals) as a car-following obstacle, into pooled objects. */
function collectObstacles(
  world: ECSWorld,
  obstacles: TrafficObstacle[],
  obstacleOf: Map<number, TrafficObstacle>,
  pool: TrafficObstacle[],
): void {
  obstacles.length = 0;
  obstacleOf.clear();
  const vehicles = world.query(KinematicBodyComponent, SteeringComponent, ActiveComponent);
  for (let i = 0; i < vehicles.length; i++) {
    const id = vehicles[i];
    if (!world.requireComponent(id, ActiveComponent).active) continue;
    if (world.hasComponent(id, PedestrianBrainComponent)) continue;
    const { body } = world.requireComponent(id, KinematicBodyComponent);
    let o = pool[obstacles.length];
    if (!o) {
      o = { x: 0, z: 0, headingRad: 0 };
      pool.push(o);
    }
    o.x = body.position.x;
    o.z = body.position.z;
    o.y = body.position.y;
    o.headingRad = body.headingRad;
    obstacles.push(o);
    obstacleOf.set(id, o);
  }
}

export class PolicePursuitSystem extends System {
  public readonly name = 'PolicePursuitSystem';
  public density = 0.75;
  public difficulty: DifficultyTier = 'amateur';
  public anyChasing = false;
  /** The roadblock currently set up ahead of the player, if any. */
  public roadblock: ActiveRoadblock | null = null;
  /**
   * Set while an escape mission is current: this many cops hunt the player
   * from the moment the mission starts, interceptor or not.
   */
  public escape: { copCount: number; started: boolean } | null = null;
  /** Seconds until the next roadblock may be set up. */
  private roadblockCooldown = 4;
  private readonly nearby: StaticCollider[] = [];
  /** Every active AI vehicle, for a patrolling cop to queue behind (see followSpeedLimit). */
  private readonly obstacles: TrafficObstacle[] = [];
  private readonly obstacleOf = new Map<number, TrafficObstacle>();
  private readonly obstaclePool: TrafficObstacle[] = [];
  /** Reused for the direct-seek waypoint, so a chase step allocates nothing. */
  private readonly leadPoint = { x: 0, z: 0 };

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    const players = world.query(PlayerVehicleComponent);
    if (!cityRes || players.length === 0) return;

    const { city } = cityRes;
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const escape = this.escape;
    const missionState = world.getResource(MissionResource)?.manager.state ?? 'active';
    const policeImmune = player.config.archetypeId === 'interceptor_gt' && !escape;
    const playerSpeed = Math.hypot(player.velocity.x, player.velocity.z);
    const pro = this.difficulty === 'professional';

    const cops = world.query(
      PoliceBrainComponent,
      RouteFollowerComponent,
      KinematicBodyComponent,
      SteeringComponent,
      ActiveComponent,
    );
    // Being rammed (last step) puts a cop on the player's tail.
    const impacts = world.events.read(AgentImpactEvent);
    const escapeCops = escape ? Math.min(cops.length, escape.copCount) : 0;
    const activeQuota = Math.max(escapeCops, Math.round(cops.length * clamp(this.density, 0, 1)));
    // The escape's cops wait behind the start line, then all set off at once.
    const escapeWaiting = escape !== null && missionState === 'idle';
    if (escape && !escape.started && missionState === 'active') {
      escape.started = true;
      for (let i = 0; i < escapeCops; i++) {
        const p = world.requireComponent(cops[i], PoliceBrainComponent);
        p.chasing = true;
        p.roadblock = false;
        p.heatTimer = ESCAPE_HEAT_SEC;
      }
    }
    let chasingNow = false;

    this.updateRoadblock(world, cops, player, ctx.dt);
    collectObstacles(world, this.obstacles, this.obstacleOf, this.obstaclePool);

    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      const state = world.requireComponent(id, ActiveComponent);
      state.active = i < activeQuota;
      if (!state.active) {
        p.chasing = false;
        continue;
      }
      const route = world.requireComponent(id, RouteFollowerComponent);
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const steer = world.requireComponent(id, SteeringComponent);

      const distToPlayer = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z);
      const hitPlayer = hasImpact(impacts, id);
      const wasChasing = p.chasing;
      p.ramCooldown = Math.max(0, p.ramCooldown - ctx.dt);

      if (escapeWaiting && i < escapeCops) {
        steer.stop();
        continue;
      }
      // In an escape, a cop close on the player's tail does not cool off.
      if (escape && p.chasing && distToPlayer < ESCAPE_SIGHT_M && p.playerInSight) {
        p.heatTimer = Math.max(p.heatTimer, ESCAPE_HEAT_SEC);
      }

      if (policeImmune) {
        p.chasing = false;
        p.heatTimer = 0;
      } else {
        if (hitPlayer) {
          // A ram (or being rammed, or crashing the roadblock) starts or feeds the chase.
          if (p.chasing) p.ramCooldown = RAM_RECOVER_SEC;
          p.chasing = true;
          p.roadblock = false;
          p.heatTimer = 12;
        }
        const triggerSpeed = pro ? 27 : 34;
        if (!p.roadblock && distToPlayer < 48 && (playerSpeed > triggerSpeed || player.lastImpactDeltaV > 6.5)) {
          p.chasing = true;
          p.heatTimer = pro ? 14 : 9;
        }
        if (p.heatTimer > 0) {
          p.heatTimer = Math.max(0, p.heatTimer - ctx.dt);
          if (p.heatTimer <= 0 || distToPlayer > 175) {
            p.chasing = false;
          }
        }
      }

      if (p.roadblock) {
        // Parked across the street with the lights going: hold position.
        steer.stop();
      } else if (p.chasing) {
        chasingNow = true;
        const chaseSpeed = pro ? 43 : 34;
        // Straight at the player across pavement and grass is fine; across the river is not.
        const ramX = player.position.x + player.velocity.x * 0.12;
        const ramZ = player.position.z + player.velocity.z * 0.12;
        const closeIn = distToPlayer < RAM_RANGE_M && !crossesWater(city, body.position.x, body.position.z, ramX, ramZ);
        if (closeIn && p.ramCooldown > 0) {
          // Just rammed: ease off and stay on the player's tail.
          steer.seek(
            player.position.x + player.velocity.x * 0.4,
            player.position.z + player.velocity.z * 0.4,
            chaseSpeed * 0.55,
            3.0,
            CHASE_CORNER_ACCEL,
          );
        } else if (closeIn) {
          // Close enough to ram: aim at where the car is, not where it's going, and floor it.
          steer.seek(ramX, ramZ, chaseSpeed * (pro ? 1.3 : 1.15), 4.6, CHASE_CORNER_ACCEL);
        } else {
          const leadX = player.position.x + player.velocity.x * 0.4;
          const leadZ = player.position.z + player.velocity.z * 0.4;
          const wp = this.chaseWaypoint(city, p, body.position.x, body.position.z, Math.hypot(body.velocity.x, body.velocity.z), leadX, leadZ, ctx.dt);
          steer.seek(wp.x, wp.z, chaseSpeed, 3.6, CHASE_CORNER_ACCEL);
          const after = p.route.length > 0 ? p.route[p.routeIndex + 1] : undefined;
          if (after) steer.then(after.x, after.z);
        }
      } else {
        if (wasChasing) resumePatrol(city.roadGraph, route, body.position.x, body.position.z);
        this.patrol(id, city, route, body.position.x, body.position.z, i, ctx.elapsedTime, steer);
      }
    }

    this.anyChasing = chasingNow;
  }

  /**
   * A cop on patrol drives like traffic: in its lane, junction to junction,
   * stopping at red lights and for the drawbridge.
   */
  private patrol(
    id: number,
    city: CitySim,
    route: RouteFollowerComponent,
    x: number,
    z: number,
    index: number,
    elapsedTime: number,
    steer: SteeringComponent,
    depth = 0,
  ): void {
    const nodes = city.roadGraph.nodes;
    let tgt = nodes[route.targetNodeId];
    const self = this.obstacleOf.get(id);
    const seed = index + Math.floor(elapsedTime * 2) + route.targetNodeId;
    if (!tgt) {
      steer.stop();
      return;
    }
    if (route.currentNodeId === route.targetNodeId) {
      // Just back from a chase: first to the middle of the nearest junction, then on from there.
      if (Math.hypot(tgt.x - x, tgt.z - z) < 11 && tgt.neighbors.length > 0) {
        route.targetNodeId = pickNextNode(tgt.neighbors, -1, seed);
        route.nextNodeId = -1;
        tgt = nodes[route.targetNodeId];
      } else {
        steer.seek(tgt.x, tgt.z, PATROL_SPEED_MS, 2.6, PATROL_CORNER_ACCEL);
        return;
      }
    }
    const from = nodes[route.currentNodeId];
    const sx = tgt.x - from.x;
    const sz = tgt.z - from.z;
    const sLen = Math.hypot(sx, sz) || 1;
    const laneX = tgt.x - (sz / sLen) * route.laneOffset;
    const laneZ = tgt.z + (sx / sLen) * route.laneOffset;
    if (Math.hypot(laneX - x, laneZ - z) < 11 && tgt.neighbors.length > 0 && depth < 2) {
      advanceRoute(route, nodes, seed);
      this.patrol(id, city, route, x, z, index, elapsedTime, steer, depth + 1);
      return;
    }
    const distToCentre = ((tgt.x - x) * sx + (tgt.z - z) * sz) / sLen;
    const light = signalLight(tgt, travelAxis(sx, sz, tgt.axisRad), elapsedTime);
    let speed = signalSpeedLimit(light, distToCentre, PATROL_SPEED_MS);
    const bridgeLimit = drawbridgeSpeedLimit(city, from, tgt, x, PATROL_SPEED_MS, elapsedTime);
    if (bridgeLimit !== null) speed = Math.min(speed, bridgeLimit);
    // Queue behind the cars ahead, as traffic does.
    if (self) speed = Math.min(speed, followSpeedLimit(self, this.obstacles, PATROL_SPEED_MS));
    steer.seek(laneX, laneZ, speed, 2.6, PATROL_CORNER_ACCEL);
    laneAfter(route, nodes, seed, steer);
  }

  /**
   * Where a chasing cop steers: straight at the player while nothing stands
   * in between, otherwise along the roads. Seeking the player through a
   * block drove cops nose-first into the buildings in the way.
   */
  private chaseWaypoint(
    city: CitySim,
    p: PoliceBrainComponent,
    x: number,
    z: number,
    speed: number,
    leadX: number,
    leadZ: number,
    dt: number,
  ): { x: number; z: number } {
    p.sightCheckSec -= dt;
    if (p.sightCheckSec <= 0) {
      p.sightCheckSec = SIGHT_CHECK_SEC;
      const midX = (x + leadX) / 2;
      const midZ = (z + leadZ) / 2;
      const reach = Math.hypot(leadX - x, leadZ - z) / 2 + 4;
      const cols = city.spatialGrid.queryRadius(midX, midZ, reach, this.nearby);
      // A lane as wide as the car, not a thin line: a line that grazes a building's
      // corner put the car's own corner into it.
      const len = Math.hypot(leadX - x, leadZ - z) || 1;
      const ox = (-(leadZ - z) / len) * CAR_HALF_LANE_M;
      const oz = ((leadX - x) / len) * CAR_HALF_LANE_M;
      const inSight =
        lineOfSightClear(cols, x, z, leadX, leadZ) &&
        lineOfSightClear(cols, x + ox, z + oz, leadX + ox, leadZ + oz) &&
        lineOfSightClear(cols, x - ox, z - oz, leadX - ox, leadZ - oz) &&
        !crossesWater(city, x, z, leadX, leadZ);
      if (!inSight && p.playerInSight) p.replanSec = 0;
      p.playerInSight = inSight;
    }
    this.leadPoint.x = leadX;
    this.leadPoint.z = leadZ;
    if (p.playerInSight) {
      p.route.length = 0;
      return this.leadPoint;
    }
    p.replanSec -= dt;
    if (p.replanSec <= 0 || p.routeIndex >= p.route.length) {
      p.replanSec = CHASE_REPLAN_SEC;
      p.route = planRoadRoute(city.roadGraph, x, z, leadX, leadZ);
      p.routeIndex = 0;
    }
    let wp = p.route[p.routeIndex];
    while (p.routeIndex < p.route.length - 1 && Math.hypot(wp.x - x, wp.z - z) < waypointRadius(CHASE_WAYPOINT_RADIUS, speed)) {
      wp = p.route[++p.routeIndex];
    }
    return wp ?? this.leadPoint;
  }

  /**
   * Roadblocks: while a chase is on, call two out-of-sight patrol cars to park
   * across the street the player is fleeing down, short of the next junction.
   * Lifted once the player is past it, the chase ends, or it times out.
   */
  private updateRoadblock(
    world: ECSWorld,
    cops: readonly number[],
    player: { position: { x: number; z: number }; velocity: { x: number; z: number } },
    dt: number,
  ): void {
    const nodes = world.requireResource(CityResource).city.roadGraph.nodes;
    this.roadblockCooldown = Math.max(0, this.roadblockCooldown - dt);

    const block = this.roadblock;
    if (block) {
      block.age += dt;
      let manned = 0;
      for (const id of block.cops) if (world.getComponent(id, PoliceBrainComponent)?.roadblock) manned++;
      if (
        !this.anyChasing ||
        manned === 0 ||
        block.age > ROADBLOCK_MAX_SEC ||
        distancePastRoadblock(block.site, player.position.x, player.position.z) > ROADBLOCK_CLEAR_PAST_M
      ) {
        this.liftRoadblock(world);
      }
      return;
    }

    if (!this.anyChasing || this.roadblockCooldown > 0) return;
    // Try again shortly if there's nowhere to put one right now.
    this.roadblockCooldown = 2;
    const speed = Math.hypot(player.velocity.x, player.velocity.z);
    if (speed < 8) return;
    const site = pickRoadblockSite(nodes, player.position.x, player.position.z, player.velocity.x, player.velocity.z);
    if (!site) return;

    const available: number[] = [];
    for (const id of cops) {
      if (available.length === 2) break;
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const brain = world.requireComponent(id, PoliceBrainComponent);
      if (brain.chasing || brain.roadblock) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      if (Math.hypot(position.x - player.position.x, position.z - player.position.z) < ROADBLOCK_CALL_IN_MIN_M) continue;
      available.push(id);
    }
    if (available.length === 0) return;

    const slots = roadblockSlots(site, available.length);
    for (let i = 0; i < available.length; i++) {
      const id = available[i];
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      body.position.x = slots[i].x;
      body.position.z = slots[i].z;
      body.headingRad = slots[i].headingRad;
      vec3.set(body.velocity, 0, 0, 0);
      body.stunTimer = 0;
      world.requireComponent(id, PoliceBrainComponent).roadblock = true;
    }
    this.roadblock = { site, cops: available, age: 0 };
    this.roadblockCooldown = this.difficulty === 'professional' ? 12 : 20;
  }

  /** Send the roadblock's cars back to patrolling from the nearest junction. */
  private liftRoadblock(world: ECSWorld): void {
    const block = this.roadblock;
    this.roadblock = null;
    if (!block) return;
    const graph = world.requireResource(CityResource).city.roadGraph;
    for (const id of block.cops) {
      const brain = world.getComponent(id, PoliceBrainComponent);
      if (!brain?.roadblock) continue;
      brain.roadblock = false;
      const route = world.getComponent(id, RouteFollowerComponent);
      const body = world.getComponent(id, KinematicBodyComponent)?.body;
      if (!route || !body) continue;
      resumePatrol(graph, route, body.position.x, body.position.z);
    }
  }
}

/**
 * Points a cop coming off a chase (or a roadblock) at the junction nearest to
 * where it is now. Its old patrol target could be blocks away, and heading
 * straight for it drove the car into the buildings in between.
 */
function resumePatrol(
  graph: CitySim['roadGraph'],
  route: RouteFollowerComponent,
  x: number,
  z: number,
): void {
  const nearest = nearestRoadNode(graph, x, z);
  if (nearest < 0) return;
  route.currentNodeId = nearest;
  route.targetNodeId = nearest;
}

/**
 * The next junction to head for from `neighbors`: any but the one just left
 * (unless it's a dead end), chosen by `seed`. Allocation-free.
 */
function pickNextNode(neighbors: readonly number[], cameFrom: number, seed: number): number {
  let choices = 0;
  for (const n of neighbors) if (n !== cameFrom) choices++;
  if (choices === 0) return neighbors[seed % neighbors.length];
  let k = seed % choices;
  for (const n of neighbors) {
    if (n === cameFrom) continue;
    if (k-- === 0) return n;
  }
  return neighbors[0];
}

/**
 * The speed that stops a car short of the drawbridge while it is up or about
 * to go up, when the street from `from` to `to` crosses it; null otherwise.
 */
function drawbridgeSpeedLimit(
  city: CitySim,
  from: { x: number; z: number },
  to: { x: number; z: number },
  x: number,
  cruise: number,
  elapsedTime: number,
): number | null {
  const bridge = city.drawbridge as CitySim['drawbridge'] | undefined; // absent in bare test cities
  if (
    !bridge ||
    Math.abs(from.z - bridge.z) >= 1 ||
    Math.abs(to.z - bridge.z) >= 1 ||
    (from.x - bridge.x) * (to.x - bridge.x) >= 0 ||
    !drawbridgeGateClosed(elapsedTime)
  ) {
    return null;
  }
  const dir = Math.sign(to.x - from.x);
  const hingeX = bridge.x - dir * bridge.halfSpan;
  return barrierSpeedLimit((hingeX - x) * dir, cruise);
}

/** Moves a route on to its next junction (the one picked ahead, if any). */
function advanceRoute(route: RouteFollowerComponent, nodes: CitySim['roadGraph']['nodes'], seed: number): void {
  const tgt = nodes[route.targetNodeId];
  const next = route.nextNodeId >= 0 && tgt.neighbors.includes(route.nextNodeId)
    ? route.nextNodeId
    : pickNextNode(tgt.neighbors, route.currentNodeId, seed);
  route.currentNodeId = route.targetNodeId;
  route.targetNodeId = next;
  route.nextNodeId = -1;
}

/**
 * Tells the driver where the road goes after the junction ahead (the lane
 * point at the far end of the next street), picking that turn now if it
 * hasn't been yet, so the car slows down for it in time.
 */
function laneAfter(
  route: RouteFollowerComponent,
  nodes: CitySim['roadGraph']['nodes'],
  seed: number,
  steer: SteeringComponent,
): void {
  const tgt = nodes[route.targetNodeId];
  if (!tgt || tgt.neighbors.length === 0) return;
  if (route.nextNodeId < 0 || !tgt.neighbors.includes(route.nextNodeId)) {
    route.nextNodeId = pickNextNode(tgt.neighbors, route.currentNodeId, seed);
  }
  const nxt = nodes[route.nextNodeId];
  if (!nxt) return;
  const dx = nxt.x - tgt.x;
  const dz = nxt.z - tgt.z;
  const len = Math.hypot(dx, dz) || 1;
  // A point a little way into the next street, in its right-hand lane.
  const into = Math.min(20, len);
  steer.then(
    tgt.x + (dx / len) * into - (dz / len) * route.laneOffset,
    tgt.z + (dz / len) * into + (dx / len) * route.laneOffset,
  );
}

/** True when the straight line between two points runs over open water (the river, away from its bridges). */
export function crossesWater(city: Partial<Pick<CitySim, 'getSurfaceAt'>>, x0: number, z0: number, x1: number, z1: number): boolean {
  if (!city.getSurfaceAt) return false; // bare test cities have no surfaces
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.ceil(len / 3));
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    if (city.getSurfaceAt(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t) === 'water') return true;
  }
  return false;
}

/** A corner counts as reached sooner the faster the car comes at it, so it starts turning in time. */
function waypointRadius(base: number, speed: number): number {
  return Math.max(base, speed * 0.75);
}

function hasImpact(impacts: readonly AgentImpactEvent[], entity: number): boolean {
  for (let i = 0; i < impacts.length; i++) if (impacts[i].entity === entity) return true;
  return false;
}

export class RivalRaceSystem extends System {
  public readonly name = 'RivalRaceSystem';
  public difficulty: DifficultyTier = 'amateur';
  /** Off during an online race: the other cars are people, not AI. */
  public enabled = true;

  public update(world: ECSWorld): void {
    const missionRes = world.getResource(MissionResource);
    const graph = world.getResource(CityResource)?.city.roadGraph;
    const players = world.query(PlayerVehicleComponent);
    if (!missionRes || players.length === 0) return;

    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const { manager } = missionRes;

    const mission = manager.getCurrentMission();
    const rivals = world.query(RivalBrainComponent, KinematicBodyComponent, SteeringComponent, ActiveComponent);

    if (!this.enabled || !mission.hasRivals || mission.checkpoints.length === 0) {
      for (let i = 0; i < rivals.length; i++) {
        world.requireComponent(rivals[i], ActiveComponent).active = false;
      }
      manager.setRaceStandings(1, 1);
      return;
    }
    // Only the rivals of the race's class (or the open-race rivals) take part.
    let racing = 0;

    const totalCps = mission.checkpoints.length;
    const totalLaps = mission.laps ?? 1;
    const hud = manager.getHudState(player.position, { x: 0, y: 0, z: -1 });
    const playerScore = manager.getPlayerRaceProgress() * 10000 - (hud.targetPosition ? hud.distanceMeters : 0);

    let aheadCount = 0;

    for (let i = 0; i < rivals.length; i++) {
      const id = rivals[i];
      const r = world.requireComponent(id, RivalBrainComponent);
      const steer = world.requireComponent(id, SteeringComponent);
      if (!r.racesIn(mission.carClass)) {
        world.requireComponent(id, ActiveComponent).active = false;
        steer.stop();
        continue;
      }
      racing++;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      world.requireComponent(id, ActiveComponent).active = true;
      steer.stop();

      if (!r.finished && hud.status === 'active') {
        const cp = mission.checkpoints[r.checkpointIndex];
        if (cp) {
          const dist = Math.hypot(cp.x - body.position.x, cp.z - body.position.z);
          if (dist <= cp.radius + 3.5) {
            r.checkpointIndex++;
            if (r.checkpointIndex >= totalCps) {
              if (r.lap < totalLaps) {
                r.lap++;
                r.checkpointIndex = 0;
              } else {
                r.finished = true;
              }
            }
          }

          const target = mission.checkpoints[r.checkpointIndex];
          if (target) {
            const wp = this.nextWaypoint(r, body.position.x, body.position.z, Math.hypot(body.velocity.x, body.velocity.z), target, graph);
            const diffBoost = this.difficulty === 'professional' ? 1.18 : 0.9;
            steer.seek(wp.x, wp.z, r.baseSpeed * diffBoost, 3.6, RIVAL_CORNER_ACCEL);
            const after = r.route[r.routeIndex + 1];
            if (after) steer.then(after.x, after.z);
          }
        }
      }

      const nextCp = mission.checkpoints[r.checkpointIndex];
      const distToNext = nextCp ? Math.hypot(nextCp.x - body.position.x, nextCp.z - body.position.z) : 0;
      const rivalScore = r.finished
        ? (totalLaps * totalCps + 1) * 10000
        : ((r.lap - 1) * totalCps + r.checkpointIndex) * 10000 - distToNext;

      if (rivalScore > playerScore) {
        aheadCount++;
      }
    }

    manager.setRaceStandings(1 + aheadCount, 1 + racing);
  }

  /**
   * Where a rival steers this step: along the roads toward `target`, planning
   * a route when the checkpoint changes or the rival is knocked off course.
   */
  private nextWaypoint(
    r: RivalBrainComponent,
    x: number,
    z: number,
    speed: number,
    target: { x: number; z: number },
    graph: CityResource['city']['roadGraph'] | undefined,
  ): { x: number; z: number } {
    if (!graph) return target;
    const key = r.lap * 1000 + r.checkpointIndex;
    let wp = r.route[r.routeIndex];
    if (r.routeKey !== key || !wp || Math.hypot(wp.x - x, wp.z - z) > RIVAL_REPLAN_DISTANCE) {
      r.route = planRoadRoute(graph, x, z, target.x, target.z);
      r.routeIndex = 0;
      r.routeKey = key;
      wp = r.route[0];
    }
    // Advance past reached corners; the last point is the checkpoint itself.
    while (r.routeIndex < r.route.length - 1 && Math.hypot(wp.x - x, wp.z - z) < waypointRadius(RIVAL_WAYPOINT_RADIUS, speed)) {
      wp = r.route[++r.routeIndex];
    }
    return wp ?? target;
  }
}

/**
 * Drives the car of the current `tail` mission: still on its start until the
 * mission runs, then along the roads to each stop in turn, waiting a moment
 * at each, and easing off while the player trails far behind.
 */
export class TailTargetSystem extends System {
  public readonly name = 'TailTargetSystem';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const missionRes = world.getResource(MissionResource);
    const graph = world.getResource(CityResource)?.city.roadGraph;
    const players = world.query(PlayerVehicleComponent);
    if (!missionRes || players.length === 0) return;
    const { manager } = missionRes;
    const mission = manager.getCurrentMission();
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const targets = world.query(TailTargetComponent, KinematicBodyComponent, SteeringComponent, ActiveComponent);

    for (let i = 0; i < targets.length; i++) {
      const id = targets[i];
      const t = world.requireComponent(id, TailTargetComponent);
      const steer = world.requireComponent(id, SteeringComponent);
      const mine = t.missionId === mission.id && mission.tail !== undefined;
      world.requireComponent(id, ActiveComponent).active = mine;
      steer.stop();
      if (!mine || !mission.tail || manager.state !== 'active' || t.arrived) continue;

      const { body } = world.requireComponent(id, KinematicBodyComponent);
      if (t.waitSec > 0) {
        t.waitSec = Math.max(0, t.waitSec - ctx.dt);
        continue;
      }
      const stop = mission.checkpoints[t.stopIndex];
      if (!stop) {
        t.arrived = true;
        continue;
      }
      if (Math.hypot(stop.x - body.position.x, stop.z - body.position.z) <= stop.radius) {
        t.stopIndex++;
        if (t.stopIndex >= mission.checkpoints.length) t.arrived = true;
        else t.waitSec = TAIL_STOP_WAIT_SEC;
        continue;
      }
      const wp = this.nextWaypoint(t, body.position.x, body.position.z, Math.hypot(body.velocity.x, body.velocity.z), stop, graph);
      const trailing = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z) > mission.tail.maxDistanceM * 0.75;
      steer.seek(wp.x, wp.z, mission.tail.speedMs * (trailing ? TAIL_WAIT_FOR_PLAYER : 1), 3.2, TAIL_CORNER_ACCEL);
      const after = t.route[t.routeIndex + 1];
      if (after) steer.then(after.x, after.z);
    }
  }

  private nextWaypoint(
    t: TailTargetComponent,
    x: number,
    z: number,
    speed: number,
    target: { x: number; z: number },
    graph: CityResource['city']['roadGraph'] | undefined,
  ): { x: number; z: number } {
    if (!graph) return target;
    let wp = t.route[t.routeIndex];
    if (t.routeKey !== t.stopIndex || !wp || Math.hypot(wp.x - x, wp.z - z) > RIVAL_REPLAN_DISTANCE) {
      t.route = planRoadRoute(graph, x, z, target.x, target.z);
      t.routeIndex = 0;
      t.routeKey = t.stopIndex;
      wp = t.route[0];
    }
    while (t.routeIndex < t.route.length - 1 && Math.hypot(wp.x - x, wp.z - z) < waypointRadius(RIVAL_WAYPOINT_RADIUS, speed)) {
      wp = t.route[++t.routeIndex];
    }
    return wp ?? target;
  }
}

/** A pedestrian who stands at the ends of their walk (a crowd) stops for a while there. */
function startPause(ped: PedestrianBrainComponent): void {
  if (ped.pauseMaxSec <= 0) return;
  ped.pauseSeed = (ped.pauseSeed * 1103515245 + 12345) % 2147483648;
  ped.pauseSec = ped.pauseMaxSec * (0.3 + 0.7 * (ped.pauseSeed / 2147483648));
}

export class PedestrianAISystem extends System {
  public readonly name = 'PedestrianAISystem';
  /** Pooled: a step reuses these objects, so it allocates nothing once warm. */
  private readonly hazards: Array<{ x: number; z: number; vx: number; vz: number }> = [];
  private hazardCount = 0;

  private addHazard(x: number, z: number, vx: number, vz: number): void {
    let h = this.hazards[this.hazardCount];
    if (!h) {
      h = { x: 0, z: 0, vx: 0, vz: 0 };
      this.hazards.push(h);
    }
    h.x = x;
    h.z = z;
    h.vx = vx;
    h.vz = vz;
    this.hazardCount++;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return;

    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);

    // Gather every moving vehicle for ESRB "E" proactive jump-away evasion
    const hazards = this.hazards;
    this.hazardCount = 0;
    this.addHazard(player.position.x, player.position.z, player.velocity.x, player.velocity.z);
    const agents = world.query(KinematicBodyComponent, ActiveComponent);
    for (let i = 0; i < agents.length; i++) {
      if (!world.requireComponent(agents[i], ActiveComponent).active) continue;
      const { body } = world.requireComponent(agents[i], KinematicBodyComponent);
      this.addHazard(body.position.x, body.position.z, body.velocity.x, body.velocity.z);
    }

    const peds = world.query(PedestrianBrainComponent);

    for (let i = 0; i < peds.length; i++) {
      const ped = world.requireComponent(peds[i], PedestrianBrainComponent);
      // Start of this step's pose, for render interpolation (AgentVisualSyncSystem).
      vec3.copy(ped.prevPosition, ped.position);
      ped.prevHeadingRad = ped.headingRad;

      // A vehicle bearing down on them: leap sideways out of its path
      if (ped.diveTimer <= 0) {
        for (let h = 0; h < this.hazardCount; h++) {
          const hz = hazards[h];
          const dx = ped.position.x - hz.x;
          const dz = ped.position.z - hz.z;
          const dist = Math.hypot(dx, dz);
          if (isDiveThreat(ped.position.x, ped.position.z, hz)) {
            ped.diveTimer = ped.diveDuration;
            // Choose vector perpendicular + away from vehicle velocity
            const nx = dist > 0.01 ? dx / dist : 1;
            const nz = dist > 0.01 ? dz / dist : 0;
            const px = -hz.vz;
            const pz = hz.vx;
            const pLen = Math.hypot(px, pz) || 1;
            const sideSign = px * nx + pz * nz >= 0 ? 1 : -1;
            const leapX = (px / pLen) * sideSign * 0.7 + nx * 0.65;
            const leapZ = (pz / pLen) * sideSign * 0.7 + nz * 0.65;
            const lMag = Math.hypot(leapX, leapZ) || 1;
            ped.diveVel.x = (leapX / lMag) * 9.5;
            ped.diveVel.z = (leapZ / lMag) * 9.5;
            ped.headingRad = Math.atan2(-ped.diveVel.x, -ped.diveVel.z);
            break;
          }
        }
      }

      if (ped.diveTimer > 0) {
        ped.diveTimer = Math.max(0, ped.diveTimer - ctx.dt);
        ped.position.x += ped.diveVel.x * ctx.dt;
        ped.position.z += ped.diveVel.z * ctx.dt;
        const progress = 1 - ped.diveTimer / ped.diveDuration;
        ped.position.y = Math.sin(progress * Math.PI) * 1.45;
      } else {
        ped.position.y = 0;
        if (ped.pauseSec > 0) {
          // Standing about: turn to face what the crowd is looking at.
          ped.pauseSec = Math.max(0, ped.pauseSec - ctx.dt);
          if (ped.facing) {
            const want = Math.atan2(-(ped.facing.x - ped.position.x), -(ped.facing.z - ped.position.z));
            let diff = want - ped.headingRad;
            diff = Math.atan2(Math.sin(diff), Math.cos(diff));
            ped.headingRad += diff * Math.min(1, 3 * ctx.dt);
          }
          continue;
        }
        const segLen = Math.hypot(ped.homeB.x - ped.homeA.x, ped.homeB.z - ped.homeA.z) || 1;
        // A crosser at the curb waits for the traffic they cross to have a long enough red.
        const atCurb = (ped.walkT <= 0 && ped.walkDir > 0) || (ped.walkT >= 1 && ped.walkDir < 0);
        const waiting =
          ped.crossing !== null && atCurb && !mayStartCrossing(ped.crossing.node, ped.crossing.span, ctx.elapsedTime);
        if (!waiting) ped.walkT += (ped.walkSpeed / segLen) * ped.walkDir * ctx.dt;
        if (ped.walkT >= 1) {
          ped.walkT = 1;
          ped.walkDir = -1;
          startPause(ped);
        } else if (ped.walkT <= 0) {
          ped.walkT = 0;
          ped.walkDir = 1;
          startPause(ped);
        }
        const targetX = lerp(ped.homeA.x, ped.homeB.x, ped.walkT);
        const targetZ = lerp(ped.homeA.z, ped.homeB.z, ped.walkT);
        ped.position.x = lerp(ped.position.x, targetX, 4 * ctx.dt);
        ped.position.z = lerp(ped.position.z, targetZ, 4 * ctx.dt);
        const dirX = (ped.homeB.x - ped.homeA.x) * ped.walkDir;
        const dirZ = (ped.homeB.z - ped.homeA.z) * ped.walkDir;
        ped.headingRad = Math.atan2(-dirX, -dirZ);
      }
    }
  }
}

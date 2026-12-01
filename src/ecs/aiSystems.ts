import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, lerp, mat4, quat, vec3 } from '../engine/math';
import { DifficultyTier } from '../game/missions';
import { planRoadRoute } from '../game/roadRoute';
import {
  followSpeedLimit,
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
  RenderableComponent,
  RivalBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TrafficBrainComponent,
} from './components';
import { AgentImpactEvent } from './events';
import { CityResource, MissionResource } from './resources';

/** A rival counts a road waypoint as reached inside this radius (metres). */
const RIVAL_WAYPOINT_RADIUS = 9;
/** Pushed this far from its next waypoint, a rival plans a new route. */
const RIVAL_REPLAN_DISTANCE = 70;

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
    this.collectObstacles(world);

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
      if (distToNode < 10.5 && tgtNode.neighbors.length > 0) {
        const candidates = tgtNode.neighbors.filter((n) => n !== route.currentNodeId);
        const pickList = candidates.length > 0 ? candidates : tgtNode.neighbors;
        const nextId = pickList[(i + Math.floor(ctx.elapsedTime * 3 + route.targetNodeId)) % pickList.length];
        route.currentNodeId = route.targetNodeId;
        route.targetNodeId = nextId;
      }

      // Red lights at the junction ahead, then the cars in front.
      const segNode = nodes[route.targetNodeId];
      const sx = segNode.x - nodes[route.currentNodeId].x;
      const sz = segNode.z - nodes[route.currentNodeId].z;
      const sLen = Math.hypot(sx, sz) || 1;
      const distToCentre = ((segNode.x - body.position.x) * sx + (segNode.z - body.position.z) * sz) / sLen;
      const light = signalLight(segNode, travelAxis(sx, sz), ctx.elapsedTime);
      let desiredSpeed = Math.min(
        signalSpeedLimit(light, distToCentre, brain.cruiseSpeed),
        followSpeedLimit(this.obstacleOf.get(id)!, this.obstacles, brain.cruiseSpeed),
      );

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
        }
      }

      steer.seek(laneTgtX, laneTgtZ, desiredSpeed, 2.8);
    }
  }

  /** Snapshot every active AI vehicle (traffic, police, rivals) as a car-following obstacle. */
  private collectObstacles(world: ECSWorld): void {
    this.obstacles.length = 0;
    this.obstacleOf.clear();
    const vehicles = world.query(KinematicBodyComponent, SteeringComponent, ActiveComponent);
    for (let i = 0; i < vehicles.length; i++) {
      const id = vehicles[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      if (world.hasComponent(id, PedestrianBrainComponent)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const o = { x: body.position.x, z: body.position.z, headingRad: body.headingRad };
      this.obstacles.push(o);
      this.obstacleOf.set(id, o);
    }
  }
}

export class PolicePursuitSystem extends System {
  public readonly name = 'PolicePursuitSystem';
  public density = 0.75;
  public difficulty: DifficultyTier = 'amateur';
  public anyChasing = false;

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    const players = world.query(PlayerVehicleComponent);
    if (!cityRes || players.length === 0) return;

    const { city } = cityRes;
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const nodes = city.roadGraph.nodes;
    const policeImmune = player.config.archetypeId === 'interceptor_gt';
    const playerSpeed = Math.hypot(player.velocity.x, player.velocity.z);

    const cops = world.query(
      PoliceBrainComponent,
      RouteFollowerComponent,
      KinematicBodyComponent,
      SteeringComponent,
      ActiveComponent,
    );
    // Being rammed (last step) puts a cop on the player's tail.
    const impacts = world.events.read(AgentImpactEvent);
    const activeQuota = Math.round(cops.length * clamp(this.density, 0, 1));
    let chasingNow = false;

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
      const renderable = world.getComponent(id, RenderableComponent);

      const distToPlayer = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z);

      if (policeImmune) {
        p.chasing = false;
        p.heatTimer = 0;
      } else {
        if (impacts.some((e) => e.entity === id)) {
          p.chasing = true;
          p.heatTimer = 12;
        }
        const triggerSpeed = this.difficulty === 'professional' ? 27 : 34;
        if (distToPlayer < 48 && (playerSpeed > triggerSpeed || player.lastImpactDeltaV > 6.5)) {
          p.chasing = true;
          p.heatTimer = this.difficulty === 'professional' ? 14 : 9;
        }
        if (p.heatTimer > 0) {
          p.heatTimer = Math.max(0, p.heatTimer - ctx.dt);
          if (p.heatTimer <= 0 || distToPlayer > 175) {
            p.chasing = false;
          }
        }
      }

      if (p.chasing) {
        chasingNow = true;
        const interceptX = player.position.x + player.velocity.x * 0.4;
        const interceptZ = player.position.z + player.velocity.z * 0.4;
        const chaseSpeed = this.difficulty === 'professional' ? 43 : 34;
        steer.seek(interceptX, interceptZ, chaseSpeed, 3.6);

        // Flash red/blue tint cue during chase
        const flashPhase = Math.floor(ctx.elapsedTime * 8) % 2;
        if (renderable) renderable.items[0].tint = flashPhase === 0 ? [1.0, 0.86, 0.86, 1] : [0.86, 0.92, 1.0, 1];
      } else {
        if (renderable) renderable.items[0].tint = [1, 1, 1, 1];
        const tgtNode = nodes[route.targetNodeId];
        if (tgtNode) {
          const d = Math.hypot(tgtNode.x - body.position.x, tgtNode.z - body.position.z);
          if (d < 11 && tgtNode.neighbors.length > 0) {
            const cands = tgtNode.neighbors.filter((n) => n !== route.currentNodeId);
            const pool = cands.length > 0 ? cands : tgtNode.neighbors;
            const nextId = pool[(i + Math.floor(ctx.elapsedTime * 2)) % pool.length];
            route.currentNodeId = route.targetNodeId;
            route.targetNodeId = nextId;
          }
          steer.seek(tgtNode.x + 4, tgtNode.z + 4, 16, 2.6);
        } else {
          steer.stop();
        }
      }
    }

    this.anyChasing = chasingNow;
  }
}

export class RivalRaceSystem extends System {
  public readonly name = 'RivalRaceSystem';
  public difficulty: DifficultyTier = 'amateur';

  public update(world: ECSWorld): void {
    const missionRes = world.getResource(MissionResource);
    const graph = world.getResource(CityResource)?.city.roadGraph;
    const players = world.query(PlayerVehicleComponent);
    if (!missionRes || players.length === 0) return;

    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const { manager } = missionRes;

    const mission = manager.getCurrentMission();
    const rivals = world.query(RivalBrainComponent, KinematicBodyComponent, SteeringComponent, ActiveComponent);

    if (!mission.hasRivals || mission.checkpoints.length === 0) {
      for (let i = 0; i < rivals.length; i++) {
        world.requireComponent(rivals[i], ActiveComponent).active = false;
      }
      manager.setRaceStandings(1, 1);
      return;
    }

    const totalCps = mission.checkpoints.length;
    const totalLaps = mission.laps ?? 1;
    const hud = manager.getHudState(player.position, { x: 0, y: 0, z: -1 });
    const playerScore = manager.getPlayerRaceProgress() * 10000 - (hud.targetPosition ? hud.distanceMeters : 0);

    let aheadCount = 0;

    for (let i = 0; i < rivals.length; i++) {
      const id = rivals[i];
      const r = world.requireComponent(id, RivalBrainComponent);
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const steer = world.requireComponent(id, SteeringComponent);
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
            const wp = this.nextWaypoint(r, body.position.x, body.position.z, target, graph);
            const diffBoost = this.difficulty === 'professional' ? 1.18 : 0.9;
            steer.seek(wp.x, wp.z, r.baseSpeed * diffBoost, 3.6);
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

    manager.setRaceStandings(1 + aheadCount, 1 + rivals.length);
  }

  /**
   * Where a rival steers this step: along the roads toward `target`, planning
   * a route when the checkpoint changes or the rival is knocked off course.
   */
  private nextWaypoint(
    r: RivalBrainComponent,
    x: number,
    z: number,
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
    while (r.routeIndex < r.route.length - 1 && Math.hypot(wp.x - x, wp.z - z) < RIVAL_WAYPOINT_RADIUS) {
      wp = r.route[++r.routeIndex];
    }
    return wp ?? target;
  }
}

const tmpPedQuat = quat.identity();

export class PedestrianAISystem extends System {
  public readonly name = 'PedestrianAISystem';
  private readonly hazards: Array<{ x: number; z: number; vx: number; vz: number }> = [];

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return;

    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);

    // Gather every moving vehicle for ESRB "E" proactive jump-away evasion
    const hazards = this.hazards;
    hazards.length = 0;
    hazards.push({ x: player.position.x, z: player.position.z, vx: player.velocity.x, vz: player.velocity.z });
    const agents = world.query(KinematicBodyComponent, ActiveComponent);
    for (let i = 0; i < agents.length; i++) {
      if (!world.requireComponent(agents[i], ActiveComponent).active) continue;
      const { body } = world.requireComponent(agents[i], KinematicBodyComponent);
      hazards.push({ x: body.position.x, z: body.position.z, vx: body.velocity.x, vz: body.velocity.z });
    }

    const peds = world.query(PedestrianBrainComponent, RenderableComponent);
    const q = tmpPedQuat;

    for (let i = 0; i < peds.length; i++) {
      const ped = world.requireComponent(peds[i], PedestrianBrainComponent);
      const item = world.requireComponent(peds[i], RenderableComponent).items[0];

      // Check threat radius (9.5m) and immediately leap perpendicular away
      if (ped.diveTimer <= 0) {
        for (let h = 0; h < hazards.length; h++) {
          const hz = hazards[h];
          const dx = ped.position.x - hz.x;
          const dz = ped.position.z - hz.z;
          const dist = Math.hypot(dx, dz);
          const hSpeed = Math.hypot(hz.vx, hz.vz);
          if (dist < 9.5 && (hSpeed > 2.2 || dist < 4.5)) {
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
        const segLen = Math.hypot(ped.homeB.x - ped.homeA.x, ped.homeB.z - ped.homeA.z) || 1;
        ped.walkT += (ped.walkSpeed / segLen) * ped.walkDir * ctx.dt;
        if (ped.walkT >= 1) {
          ped.walkT = 1;
          ped.walkDir = -1;
        } else if (ped.walkT <= 0) {
          ped.walkT = 0;
          ped.walkDir = 1;
        }
        const targetX = lerp(ped.homeA.x, ped.homeB.x, ped.walkT);
        const targetZ = lerp(ped.homeA.z, ped.homeB.z, ped.walkT);
        ped.position.x = lerp(ped.position.x, targetX, 4 * ctx.dt);
        ped.position.z = lerp(ped.position.z, targetZ, 4 * ctx.dt);
        const dirX = (ped.homeB.x - ped.homeA.x) * ped.walkDir;
        const dirZ = (ped.homeB.z - ped.homeA.z) * ped.walkDir;
        ped.headingRad = Math.atan2(-dirX, -dirZ);
      }

      quat.fromEulerYXZ(q, ped.headingRad, 0, 0);
      mat4.fromPositionQuatScale(item.worldMatrix, ped.position, q, { x: 1, y: 1, z: 1 });
      vec3.copy(item.boundingCenter, ped.position);
    }
  }
}

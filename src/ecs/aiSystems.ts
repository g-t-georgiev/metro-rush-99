import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, lerp, mat4, quat, vec3, Vec3 } from '../engine/math';
import { AgentPhysicsBody, raycastWorld, resolveVehicleAgentCollision } from '../engine/physics';
import { CityWorld } from '../game/cityBuilder';
import { DifficultyTier } from '../game/missions';
import {
  CityComponent,
  MissionBeaconComponent,
  PedestrianAgentComponent,
  PlayerVehicleComponent,
  PoliceAgentComponent,
  RivalAgentComponent,
  TrafficAgentComponent,
} from './components';

function angleDiff(from: number, to: number): number {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function moveAgentAlongTarget(
  body: AgentPhysicsBody,
  targetX: number,
  targetZ: number,
  targetSpeed: number,
  turnRate: number,
  city: CityWorld,
  dt: number,
): void {
  if (body.stunTimer > 0) {
    body.stunTimer = Math.max(0, body.stunTimer - dt);
    body.velocity.x *= Math.pow(0.18, dt);
    body.velocity.z *= Math.pow(0.18, dt);
    body.position.x += body.velocity.x * dt;
    body.position.z += body.velocity.z * dt;
  } else {
    const dx = targetX - body.position.x;
    const dz = targetZ - body.position.z;
    const desiredHeading = Math.atan2(-dx, -dz);
    const diff = angleDiff(body.headingRad, desiredHeading);
    body.headingRad += clamp(diff, -turnRate * dt, turnRate * dt);

    const fx = -Math.sin(body.headingRad);
    const fz = -Math.cos(body.headingRad);

    // Simple forward whisker raycast to avoid driving straight into skyscrapers
    const cols = city.spatialGrid.queryRadius(body.position.x, body.position.z, 16, []);
    const probeOrigin: Vec3 = { x: body.position.x, y: 0.7, z: body.position.z };
    const probeDir: Vec3 = { x: fx, y: 0, z: fz };
    const hit = raycastWorld(probeOrigin, probeDir, 7.5, cols);
    let speedMul = 1.0;
    if (hit && hit.distance < 7.2) {
      // Steer away from obstacle normal
      const cross = fx * hit.normal.z - fz * hit.normal.x;
      body.headingRad += (cross >= 0 ? 1 : -1) * turnRate * 1.4 * dt;
      speedMul = hit.distance < 3.5 ? 0.25 : 0.6;
    }

    const vx = -Math.sin(body.headingRad) * targetSpeed * speedMul;
    const vz = -Math.cos(body.headingRad) * targetSpeed * speedMul;
    body.velocity.x = lerp(body.velocity.x, vx, 1 - Math.exp(-6 * dt));
    body.velocity.z = lerp(body.velocity.z, vz, 1 - Math.exp(-6 * dt));

    body.position.x += body.velocity.x * dt;
    body.position.z += body.velocity.z * dt;
  }

  // Clamp inside city perimeter
  const bound = city.halfExtent - body.radius - 2;
  body.position.x = clamp(body.position.x, -bound, bound);
  body.position.z = clamp(body.position.z, -bound, bound);
}

function updateAgentMatrices(
  body: AgentPhysicsBody,
  worldMatrix: Float32Array,
  boundingCenter: Vec3,
  shadowMatrix: Float32Array,
  shadowCenter: Vec3,
  shadowScaleX: number,
  shadowScaleZ: number,
): void {
  const q = quat.identity();
  quat.fromEulerYXZ(q, body.headingRad, 0, 0);
  mat4.fromPositionQuatScale(worldMatrix, body.position, q, { x: 1, y: 1, z: 1 });
  vec3.copy(boundingCenter, body.position);

  mat4.fromPositionQuatScale(
    shadowMatrix,
    { x: body.position.x, y: 0.048, z: body.position.z },
    q,
    { x: shadowScaleX, y: 1, z: shadowScaleZ },
  );
  vec3.set(shadowCenter, body.position.x, 0.05, body.position.z);
}

export class TrafficAISystem extends System {
  public readonly name = 'TrafficAISystem';
  public density = 0.75; // 0..1 fraction of spawned traffic active

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityEntities = world.query(CityComponent);
    const players = world.query(PlayerVehicleComponent);
    if (cityEntities.length === 0 || players.length === 0) return;

    const { city } = world.requireComponent(cityEntities[0], CityComponent);
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const nodes = city.roadGraph.nodes;
    if (nodes.length === 0) return;

    const agents = world.query(TrafficAgentComponent);
    const activeQuota = Math.round(agents.length * clamp(this.density, 0, 1));

    for (let i = 0; i < agents.length; i++) {
      const t = world.requireComponent(agents[i], TrafficAgentComponent);
      t.active = i < activeQuota;
      if (!t.active) continue;

      const curNode = nodes[t.currentNodeId];
      const tgtNode = nodes[t.targetNodeId];
      if (!curNode || !tgtNode) continue;

      const segDx = tgtNode.x - curNode.x;
      const segDz = tgtNode.z - curNode.z;
      const segLen = Math.hypot(segDx, segDz) || 1;
      // Right-hand lane perpendicular vector
      const rightX = -segDz / segLen;
      const rightZ = segDx / segLen;

      const laneTgtX = tgtNode.x + rightX * t.laneOffset;
      const laneTgtZ = tgtNode.z + rightZ * t.laneOffset;

      const distToNode = Math.hypot(laneTgtX - t.physics.position.x, laneTgtZ - t.physics.position.z);
      if (distToNode < 10.5 && tgtNode.neighbors.length > 0) {
        const candidates = tgtNode.neighbors.filter((n) => n !== t.currentNodeId);
        const pickList = candidates.length > 0 ? candidates : tgtNode.neighbors;
        const nextId = pickList[(i + Math.floor(ctx.elapsedTime * 3 + t.targetNodeId)) % pickList.length];
        t.currentNodeId = t.targetNodeId;
        t.targetNodeId = nextId;
      }

      // Yield slightly if player is directly in front
      let desiredSpeed = t.cruiseSpeed;
      const pdx = player.position.x - t.physics.position.x;
      const pdz = player.position.z - t.physics.position.z;
      const pDist = Math.hypot(pdx, pdz);
      if (pDist < 15) {
        const fx = -Math.sin(t.physics.headingRad);
        const fz = -Math.cos(t.physics.headingRad);
        const dot = (pdx / (pDist || 1)) * fx + (pdz / (pDist || 1)) * fz;
        if (dot > 0.65) {
          desiredSpeed = pDist < 7 ? 0 : t.cruiseSpeed * 0.35;
        }
      }

      moveAgentAlongTarget(t.physics, laneTgtX, laneTgtZ, desiredSpeed, 2.8, city, ctx.dt);
      resolveVehicleAgentCollision(player, t.physics);

      const shadowW = t.archetypeId === 'metro_bus' || t.archetypeId === 'hauler_c120' ? 3.0 : 2.3;
      const shadowL = t.archetypeId === 'metro_bus' ? 9.4 : t.archetypeId === 'hauler_c120' ? 7.0 : 4.6;
      updateAgentMatrices(
        t.physics,
        t.renderItem.worldMatrix,
        t.renderItem.boundingCenter,
        t.shadowItem.worldMatrix,
        t.shadowItem.boundingCenter,
        shadowW,
        shadowL,
      );
    }
  }
}

export class PolicePursuitSystem extends System {
  public readonly name = 'PolicePursuitSystem';
  public density = 0.75;
  public difficulty: DifficultyTier = 'amateur';
  public anyChasing = false;

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityEntities = world.query(CityComponent);
    const players = world.query(PlayerVehicleComponent);
    if (cityEntities.length === 0 || players.length === 0) return;

    const { city } = world.requireComponent(cityEntities[0], CityComponent);
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const nodes = city.roadGraph.nodes;
    const policeImmune = player.config.archetypeId === 'interceptor_gt';
    const playerSpeed = Math.hypot(player.velocity.x, player.velocity.z);

    const cops = world.query(PoliceAgentComponent);
    const activeQuota = Math.round(cops.length * clamp(this.density, 0, 1));
    let chasingNow = false;

    for (let i = 0; i < cops.length; i++) {
      const p = world.requireComponent(cops[i], PoliceAgentComponent);
      p.active = i < activeQuota;
      if (!p.active) {
        p.chasing = false;
        continue;
      }

      const distToPlayer = Math.hypot(
        player.position.x - p.physics.position.x,
        player.position.z - p.physics.position.z,
      );

      if (policeImmune) {
        p.chasing = false;
        p.heatTimer = 0;
      } else {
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
        moveAgentAlongTarget(p.physics, interceptX, interceptZ, chaseSpeed, 3.6, city, ctx.dt);

        // Flash red/blue tint cue during chase
        const flashPhase = Math.floor(ctx.elapsedTime * 8) % 2;
        p.renderItem.tint = flashPhase === 0 ? [1.0, 0.86, 0.86, 1] : [0.86, 0.92, 1.0, 1];
      } else {
        p.renderItem.tint = [1, 1, 1, 1];
        const tgtNode = nodes[p.targetNodeId];
        if (tgtNode) {
          const d = Math.hypot(tgtNode.x - p.physics.position.x, tgtNode.z - p.physics.position.z);
          if (d < 11 && tgtNode.neighbors.length > 0) {
            const cands = tgtNode.neighbors.filter((n) => n !== p.currentNodeId);
            const pool = cands.length > 0 ? cands : tgtNode.neighbors;
            const nextId = pool[(i + Math.floor(ctx.elapsedTime * 2)) % pool.length];
            p.currentNodeId = p.targetNodeId;
            p.targetNodeId = nextId;
          }
          moveAgentAlongTarget(p.physics, tgtNode.x + 4, tgtNode.z + 4, 16, 2.6, city, ctx.dt);
        }
      }

      const hitRes = resolveVehicleAgentCollision(player, p.physics);
      if (hitRes.collided && !policeImmune) {
        p.chasing = true;
        p.heatTimer = 12;
      }

      updateAgentMatrices(
        p.physics,
        p.renderItem.worldMatrix,
        p.renderItem.boundingCenter,
        p.shadowItem.worldMatrix,
        p.shadowItem.boundingCenter,
        2.3,
        4.7,
      );
    }

    this.anyChasing = chasingNow;
  }
}

export class RivalRaceSystem extends System {
  public readonly name = 'RivalRaceSystem';
  public difficulty: DifficultyTier = 'amateur';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityEntities = world.query(CityComponent);
    const players = world.query(PlayerVehicleComponent);
    const beacons = world.query(MissionBeaconComponent);
    if (cityEntities.length === 0 || players.length === 0 || beacons.length === 0) return;

    const { city } = world.requireComponent(cityEntities[0], CityComponent);
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const { manager } = world.requireComponent(beacons[0], MissionBeaconComponent);

    const mission = manager.getCurrentMission();
    const rivals = world.query(RivalAgentComponent);

    if (!mission.hasRivals || mission.checkpoints.length === 0) {
      for (let i = 0; i < rivals.length; i++) {
        world.requireComponent(rivals[i], RivalAgentComponent).active = false;
      }
      manager.setRaceStandings(1, 1);
      return;
    }

    const totalCps = mission.checkpoints.length;
    const totalLaps = mission.laps ?? 1;
    const hud = manager.getHudState(player.position, { x: 0, y: 0, z: -1 });
    const playerScore =
      manager.getPlayerRaceProgress() * 10000 - (hud.targetPosition ? hud.distanceMeters : 0);

    let aheadCount = 0;

    for (let i = 0; i < rivals.length; i++) {
      const r = world.requireComponent(rivals[i], RivalAgentComponent);
      r.active = true;

      if (!r.finished && hud.status === 'active') {
        const cp = mission.checkpoints[r.checkpointIndex];
        if (cp) {
          const dist = Math.hypot(cp.x - r.physics.position.x, cp.z - r.physics.position.z);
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

          const diffBoost = this.difficulty === 'professional' ? 1.18 : 0.9;
          const speed = r.baseSpeed * diffBoost;
          moveAgentAlongTarget(r.physics, cp.x, cp.z, speed, 3.6, city, ctx.dt);
        }
      } else {
        r.physics.velocity.x *= Math.pow(0.2, ctx.dt);
        r.physics.velocity.z *= Math.pow(0.2, ctx.dt);
      }

      resolveVehicleAgentCollision(player, r.physics);

      const nextCp = mission.checkpoints[r.checkpointIndex];
      const distToNext = nextCp
        ? Math.hypot(nextCp.x - r.physics.position.x, nextCp.z - r.physics.position.z)
        : 0;
      const rivalScore = r.finished
        ? (totalLaps * totalCps + 1) * 10000
        : ((r.lap - 1) * totalCps + r.checkpointIndex) * 10000 - distToNext;

      if (rivalScore > playerScore) {
        aheadCount++;
      }

      updateAgentMatrices(
        r.physics,
        r.renderItem.worldMatrix,
        r.renderItem.boundingCenter,
        r.shadowItem.worldMatrix,
        r.shadowItem.boundingCenter,
        2.3,
        4.6,
      );
    }

    manager.setRaceStandings(1 + aheadCount, 1 + rivals.length);
  }
}

export class PedestrianAISystem extends System {
  public readonly name = 'PedestrianAISystem';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return;

    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const traffic = world.query(TrafficAgentComponent);
    const police = world.query(PoliceAgentComponent);
    const rivals = world.query(RivalAgentComponent);

    // Gather nearby vehicle positions for ESRB "E" proactive jump-away evasion
    const hazards: Array<{ x: number; z: number; vx: number; vz: number }> = [
      {
        x: player.position.x,
        z: player.position.z,
        vx: player.velocity.x,
        vz: player.velocity.z,
      },
    ];
    for (let i = 0; i < traffic.length; i++) {
      const t = world.requireComponent(traffic[i], TrafficAgentComponent);
      if (t.active) {
        hazards.push({
          x: t.physics.position.x,
          z: t.physics.position.z,
          vx: t.physics.velocity.x,
          vz: t.physics.velocity.z,
        });
      }
    }
    for (let i = 0; i < police.length; i++) {
      const p = world.requireComponent(police[i], PoliceAgentComponent);
      if (p.active) {
        hazards.push({
          x: p.physics.position.x,
          z: p.physics.position.z,
          vx: p.physics.velocity.x,
          vz: p.physics.velocity.z,
        });
      }
    }
    for (let i = 0; i < rivals.length; i++) {
      const r = world.requireComponent(rivals[i], RivalAgentComponent);
      if (r.active) {
        hazards.push({
          x: r.physics.position.x,
          z: r.physics.position.z,
          vx: r.physics.velocity.x,
          vz: r.physics.velocity.z,
        });
      }
    }

    const peds = world.query(PedestrianAgentComponent);
    const q = quat.identity();

    for (let i = 0; i < peds.length; i++) {
      const ped = world.requireComponent(peds[i], PedestrianAgentComponent);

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
        const segLen =
          Math.hypot(ped.homeB.x - ped.homeA.x, ped.homeB.z - ped.homeA.z) || 1;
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
      mat4.fromPositionQuatScale(
        ped.renderItem.worldMatrix,
        ped.position,
        q,
        { x: 1, y: 1, z: 1 },
      );
      vec3.copy(ped.renderItem.boundingCenter, ped.position);
    }
  }
}

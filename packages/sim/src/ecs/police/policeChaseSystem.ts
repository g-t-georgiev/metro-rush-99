import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { Vec3 } from '../../engine/math';
import { AgentPhysicsBody } from '../../engine/physics';
import { CitySim } from '../../game/citySim';
import { assignPursuitRoles, flankInterceptPoint, inTeamFrame, teamAim, TeamMove, teamPlace } from '../../game/policeTactics';
import { nearestRoadNode } from '../../game/roadRoute';
import { crossesWater, DEFAULT_RIDE_M } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../components';
import { CityResource } from '../resources';
import { PoliceDriving } from './policeDriving';
import { LEVEL_APART_M, PATROL_SPEED_MS, PoliceState } from './policeState';
import { inTeam } from './policeTeamSystem';

/** It rolls back no faster than this to leave a gap, m/s. */
const BACK_OFF_MS = 1.2;
const CHASE_CORNER_ACCEL = 10;
/** Another cop this near the line to the player is in the way. */
const COP_QUEUE_WIDTH_M = 2.6;
/** Beside the rear wheel to within this, the cop turns in. */
const LINED_UP_M = 1.4;
/** A cop has the player ahead of its nose from this cosine up. */
const NOSE_TO_COS = 0.5;
/** They guess the player drove on this long the way they were last seen going. */
const SEARCH_GUESS_SEC = 1.5;
const SEARCH_LEG_SEC = 7;
/** A searching cop is there within this of a place, and spends no longer than this on the way to one. */
const SEARCH_REACHED_M = 16;
/** Each cop looks a different way round, and each leg yet another (radians; the golden angle never repeats). */
const SEARCH_TURN_RAD = 2.4;

/** Drives every cop who is not on patrol: after the player, to its place in the team, to where it looks for them, or standing at a roadblock. */
export class PoliceChaseSystem extends System {
  public readonly name = 'PoliceChaseSystem';
  private readonly place = { x: 0, y: 0, z: 0 };

  constructor(private readonly state: PoliceState,
    private readonly driving: PoliceDriving,
  ) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, escapeCops, waiting: escapeWaiting, immune: policeImmune, felt, teamed } = s.step;
    const { city } = world.requireResource(CityResource);
    const assignedRoles = assignPursuitRoles(s.chaseCandidates);
    let chasingNow = false;
    let flankIndex = 0;
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const p = world.requireComponent(id, PoliceBrainComponent);
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const steer = world.requireComponent(id, SteeringComponent);

      if (escapeWaiting && i < escapeCops) {
        steer.stop();
        continue;
      }

      if (p.wrecked) {
        steer.stop();
        continue;
      }

      // Above or below the player it has to come round by road first, so it is not near them at all.
      const sameLevel = Math.abs(player.position.y - body.position.y) <= LEVEL_APART_M;
      const distToPlayer = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z);

      if (p.roadblock) {
        p.role = 'blocker';
        // Parked across the street with the lights going: hold position.
        steer.stop();
      } else if (p.chasing) {
        chasingNow = true;
        const placed = inTeam(s, id);
        if (!placed) p.role = assignedRoles.get(id) ?? 'primary';
        const straight = sameLevel && distToPlayer < s.tuning.bust.brakeFromM && this.driving.straightThere(city, p, body.position, player.position, ctx.dt);
        // Round a car that stands still they stop and wait; in an escape they go for it.
        const roomM = s.playerStands && sameLevel ? this.roomToPlayer(world, cops, id, body, player.position, distToPlayer) : Infinity;
        // Once there it stays, until the player drives off or is well clear.
        p.holding = s.playerStands && sameLevel && roomM < (p.holding ? s.tuning.bust.rangeM - s.tuning.bust.pullUpM : 0);
        if (s.arresting || p.holding) {
          this.holdBeside(body, world.requireComponent(id, KinematicBodyComponent), player.position, distToPlayer, steer);
          continue;
        }
        if (s.playerStands && straight && felt) {
          // Up to a stopped car, braking for it: at full tilt the cop would fly past and have to come round again.
          const left = Math.max(0, roomM);
          steer.seek(player.position.x, player.position.z, s.tuning.bust.creepMs + Math.sqrt(2 * s.tuning.bust.brakeMs2 * left), 3.2, CHASE_CORNER_ACCEL);
          continue;
        }
        const baseSpeed = s.tuning.chase.speedMs;
        const chaseSpeed = baseSpeed * s.tuning.chase.heatFactor[Math.max(1, s.heatLevel) - 1];
        if (!felt) {
          const place = this.searchPlace(city, p, i, body, ctx.dt);
          const wp = this.driving.chaseWaypoint(city, p, body.position.x, body.position.y, body.position.z, body.headingRad, Math.hypot(body.velocity.x, body.velocity.z), place.x, place.y, place.z, ctx.dt);
          steer.seek(wp.x, wp.z, s.tuning.search.speedMs, 3.2, CHASE_CORNER_ACCEL);
          continue;
        }
        p.lastKnownX = player.position.x;
        p.lastKnownY = player.position.y;
        p.lastKnownZ = player.position.z;
        if (teamed && sameLevel && (placed || distToPlayer < s.tuning.team.rangeM) && this.driveInTeam(city, id, p, body, chaseSpeed, steer, ctx.dt)) continue;
        // Straight at the player across pavement and grass is fine; across the river is not.
        const ramX = player.position.x + player.velocity.x * 0.12;
        const ramZ = player.position.z + player.velocity.z * 0.12;
        const closeIn = straight && distToPlayer < s.tuning.chase.ramRangeM && !crossesWater(city, body.position.x, body.position.z, ramX, ramZ);

        if (closeIn && (p.ramCooldown > 0 || s.noPinSec > 0)) {
          // Just rammed: ease off and stay on the player's tail.
          steer.seek(
            player.position.x + player.velocity.x * 0.4,
            player.position.z + player.velocity.z * 0.4,
            chaseSpeed * 0.55,
            3.0,
            CHASE_CORNER_ACCEL,
          );
        } else if (closeIn && p.role === 'primary') {
          // Primary pursuer lunges for a PIT / ram.
          steer.seek(ramX, ramZ, baseSpeed * s.tuning.chase.lungeFactor, 4.6, CHASE_CORNER_ACCEL);
        } else {
          let goalX = player.position.x + player.velocity.x * 0.4;
          let goalZ = player.position.z + player.velocity.z * 0.4;
          if (p.role === 'flanker' && s.heatLevel >= 2 && distToPlayer > s.tuning.chase.ramRangeM * 0.7) {
            const sideSign: 1 | -1 = flankIndex++ % 2 === 0 ? 1 : -1;
            const flank = flankInterceptPoint(player.position.x, player.position.z, player.velocity.x, player.velocity.z, sideSign, s.heatLevel);
            if (!crossesWater(city, body.position.x, body.position.z, flank.x, flank.z)) {
              goalX = flank.x;
              goalZ = flank.z;
            }
          }
          const wp = this.driving.chaseWaypoint(
            city,
            p,
            body.position.x,
            body.position.y,
            body.position.z,
            body.headingRad,
            Math.hypot(body.velocity.x, body.velocity.z),
            goalX,
            player.position.y,
            goalZ,
            ctx.dt,
          );
          steer.seek(wp.x, wp.z, chaseSpeed, 3.6, CHASE_CORNER_ACCEL);
          const after = p.route.length > 0 ? p.route[p.routeIndex + 1] : undefined;
          if (after) steer.then(after.x, after.z);
        }
      } else if (!policeImmune && p.searchTimer > 0 && p.heatTimer <= 0) {
        // Given up, but still driving on to the last place it was looking, before going back on patrol.
        p.searchTimer = Math.max(0, p.searchTimer - ctx.dt);
        p.role = 'primary';
        const dLast = Math.hypot(p.lastKnownX - body.position.x, p.lastKnownZ - body.position.z);
        if (dLast < 14 || p.searchTimer <= 0) {
          p.searchTimer = 0;
          p.offRoute = true;
        } else {
          const wp = this.driving.chaseWaypoint(
            city,
            p,
            body.position.x,
            body.position.y,
            body.position.z,
            body.headingRad,
            Math.hypot(body.velocity.x, body.velocity.z),
            p.lastKnownX,
            p.lastKnownY,
            p.lastKnownZ,
            ctx.dt,
          );
          steer.seek(wp.x, wp.z, PATROL_SPEED_MS * 1.45, 3.2, CHASE_CORNER_ACCEL);
          continue;
        }
      }
    }
    s.anyChasing = chasingNow;
    s.searching = chasingNow && !felt;
  }

  /** Metres a cop can still drive towards a player who stands still: up to them, or to the cop who got there before it. */
  private roomToPlayer(world: ECSWorld, cops: readonly EntityId[], me: EntityId, body: Readonly<AgentPhysicsBody>, player: Readonly<Vec3>, dist: number): number {
    const { state: s } = this;
    let room = dist - s.tuning.bust.pullUpM;
    if (dist > s.tuning.bust.brakeFromM) return room;
    const toX = (player.x - body.position.x) / dist;
    const toZ = (player.z - body.position.z) / dist;
    for (const id of cops) {
      if (id === me || !world.requireComponent(id, ActiveComponent).active) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const dx = position.x - body.position.x;
      const dz = position.z - body.position.z;
      const along = dx * toX + dz * toZ;
      if (along <= 0 || along > dist || Math.abs(dx * toZ - dz * toX) > COP_QUEUE_WIDTH_M) continue;
      room = Math.min(room, along - s.tuning.bust.pullUpM);
    }
    return room;
  }

  /** Waits beside a player who stands still, with a gap left to drive off through. */
  private holdBeside(body: Readonly<AgentPhysicsBody>, kin: KinematicBodyComponent, player: Readonly<Vec3>, dist: number, steer: SteeringComponent): void {
    const { state: s } = this;
    steer.stop();
    if (s.arresting || dist >= s.tuning.bust.backOffM || dist < 0.1) return;
    const ahead = (-Math.sin(body.headingRad) * (player.x - body.position.x) - Math.cos(body.headingRad) * (player.z - body.position.z)) / dist;
    // Only as fast as it can stop by itself: a car told to wait does not brake while rolling back.
    if (ahead < NOSE_TO_COS || Math.hypot(body.velocity.x, body.velocity.z) > BACK_OFF_MS) return;
    steer.seek(player.x, player.z, 1, 3.2);
    kin.reverseSec = Math.max(kin.reverseSec, 0.1);
  }

  /** Steers a cop near the player to its place in the team. False when something solid is in the way. */
  private driveInTeam(city: CitySim, id: number, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, topMs: number, steer: SteeringComponent, dt: number): boolean {
    const { state: s } = this;
    const f = s.frame;
    const { x, y, z } = body.position;
    const ownMs = Math.hypot(body.velocity.x, body.velocity.z);
    let move: TeamMove = 'follow';
    if (id !== s.tail && id !== s.boxers[0] && id !== s.boxers[1]) move = 'reserve';
    else if (p.role === 'flanker') move = s.squeezeSec > 0 ? 'squeeze' : s.squeezeRestSec > 0 ? 'rest' : 'box';
    else if (s.nudge?.cop === id) {
      const at = inTeamFrame(f, x, z);
      const place = teamPlace('lineUp', p.side, s.tuning);
      if (s.nudge.turnInSec > 0 || (Math.abs(at.alongM - place.alongM) < LINED_UP_M && Math.abs(at.rightM - place.rightM) < LINED_UP_M)) s.nudge.turnInSec += dt;
      move = s.nudge.turnInSec > 0 ? 'turnIn' : 'lineUp';
    }
    let aim = teamAim(f, x, z, ownMs, move, p.side, s.tuning);
    p.placeCheckSec -= dt;
    if (p.placeCheckSec <= 0) {
      p.placeCheckSec = s.tuning.sight.checkSec;
      p.placeClear = this.driving.corridorClear(city, x, y, z, aim.x, y, aim.z);
    }
    if (!p.placeClear) {
      // No room at the side: in behind the player, who fits through there.
      aim = teamAim(f, x, z, ownMs, 'follow', p.side, s.tuning);
      if (move === 'follow' || !this.driving.corridorClear(city, x, y, z, aim.x, y, aim.z)) return false;
    }
    steer.seek(aim.x, aim.z, Math.min(aim.speedMs, topMs), 3.6, CHASE_CORNER_ACCEL);
    return true;
  }

  /** Where a cop looks for a player nobody sees: where they were last seen heading, then junctions ever further round that. */
  private searchPlace(city: CitySim, p: PoliceBrainComponent, index: number, body: Readonly<AgentPhysicsBody>, dt: number): Readonly<Vec3> {
    const { state: s } = this;
    const { nodes } = city.roadGraph;
    p.searchLegSec += dt;
    const there = Math.hypot(p.lastKnownX - body.position.x, p.lastKnownZ - body.position.z) < SEARCH_REACHED_M;
    if (p.searchLeg === 0 || there || p.searchLegSec > SEARCH_LEG_SEC) {
      let x = s.seenX + s.seenVx * SEARCH_GUESS_SEC;
      let y = s.seenY;
      let z = s.seenZ + s.seenVz * SEARCH_GUESS_SEC;
      if (p.searchLeg > 0) {
        const { startM, growMs, maxM } = s.tuning.search;
        const reach = Math.min(maxM, startM + growMs * s.hiddenSec);
        const angle = Math.atan2(s.seenVz, s.seenVx) + (index + p.searchLeg) * SEARCH_TURN_RAD;
        x += Math.cos(angle) * reach;
        z += Math.sin(angle) * reach;
        const node = nodes[nearestRoadNode(city.roadGraph, x, z)];
        if (node) {
          ({ x, z } = node);
          y = (node.y ?? 0) + DEFAULT_RIDE_M;
        }
      }
      p.lastKnownX = x;
      p.lastKnownY = y;
      p.lastKnownZ = z;
      p.searchLeg++;
      p.searchLegSec = 0;
      p.replanSec = 0;
      p.sightCheckSec = 0;
    }
    this.place.x = p.lastKnownX;
    this.place.y = p.lastKnownY;
    this.place.z = p.lastKnownZ;
    return this.place;
  }
}

import { atHeat } from '@metro/content';
import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { flatLength, Vec3 } from '../../engine/math';
import { AgentPhysicsBody } from '../../engine/physics';
import type { CityRoadNode } from '../../game/cityBake';
import { CitySim } from '../../game/citySim';
import { flankInterceptPoint, inTeamFrame, teamAim, type TeamFrame, TeamMove, teamPlace } from '../../game/policeTactics';
import { streetEnd, trustIn } from '../../game/escapeStreets';
import { wrongWayCost } from '../../game/drivingRules';
import { laneToJoin } from '../../game/lanes';
import { patrolWays } from '../../game/oneWay';
import { lightSpeedLimit } from '../../game/stopAtLight';
import { nearestRoadNode } from '../../game/roadRoute';
import { crossesWater, DEFAULT_RIDE_M, drawbridgeSpeedLimit } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '../components';
import { CityResource } from '../resources';
import { GapEntry } from './gapEntry';
import { PoliceDriving } from './policeDriving';
import { FrontDriver } from './frontDriver';
import { LEVEL_APART_M, PoliceState, reserveUnit } from './policeState';
import { YardExit } from './yardExit';
import { inTeam } from './desks/teamDesk';

/** It rolls back no faster than this to leave a gap, m/s. */
const BACK_OFF_MS = 1.2;
/** Another cop this near the line to the player is in the way. */
const COP_QUEUE_WIDTH_M = 2.6;
/** Beside the rear wheel to within this, the cop turns in. */
const LINED_UP_M = 1.4;
/** A cop has the player ahead of its nose from this cosine up. */
const NOSE_TO_COS = 0.5;
/** Each cop looks a different way round, and each leg yet another (radians; the golden angle never repeats). */
const SEARCH_TURN_RAD = 2.4;

/** Drives every cop who is not on patrol: after the player, to its place in the team, to where it looks for them, or standing at a roadblock. Who does what is ChaseDesk's and TeamDesk's. */
export class PoliceChaseSystem extends System {
  public readonly name = 'PoliceChaseSystem';
  private readonly place = { x: 0, y: 0, z: 0 };
  private readonly gaps: GapEntry;
  private readonly yards = new YardExit();
  private readonly front: FrontDriver;

  constructor(private readonly state: PoliceState,
    private readonly driving: PoliceDriving,
    /** The player, as FrontDesk sees them. */
    private readonly ahead: Readonly<TeamFrame>,
  ) {
    super();
    this.front = new FrontDriver(state);
    this.gaps = new GapEntry(state, driving);
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    this.driveAll(world, ctx);
    const { cops, player } = this.state.step;
    const { gap, patrol } = this.state.tuning;
    const { city } = world.requireResource(CityResource);
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (!p.chasing && p.searchTimer <= 0) continue;
      if (p.roadblock || p.wrecked || p.holding || p.frontTurning || !world.requireComponent(id, ActiveComponent).active) continue;
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { x, z } = kin.body.position;
      const steer = world.requireComponent(id, SteeringComponent);
      const toPlayerM = flatLength(player.position.x - x, player.position.z - z);
      // The player is gone from there: whoever is still in the gap backs out of it.
      if (p.gapPart === 'none' && (!this.state.step.felt || toPlayerM > gap.fromM)) this.yards.drive(city, p, world.requireComponent(id, RouteFollowerComponent), kin, steer, this.state.obstacleOf.get(id), this.state.obstacles, patrol.backOut, ctx.dt);
      // After everything that sets its goal.
      this.driving.ways.steer(world, city, id, i, p, kin, steer, ctx.dt);
    }
  }

  private driveAll(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, escapeCops, waiting: escapeWaiting, immune: policeImmune, felt, teamed } = s.step;
    const { city } = world.requireResource(CityResource);
    let flankIndex = 0;
    this.gaps.begin(world);
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const p = world.requireComponent(id, PoliceBrainComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body } = kin;
      const steer = world.requireComponent(id, SteeringComponent);
      const cornerAccel = this.driving.grip(kin.vehicle);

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
      const distToPlayer = flatLength(player.position.x - body.position.x, player.position.z - body.position.z);

      if (p.roadblock) {
        // Parked across the street with the lights going: hold position.
        steer.stop();
      } else if (p.chasing) {
        const placed = inTeam(s, id);
        const straight = sameLevel && distToPlayer < s.tuning.bust.brakeFromM && this.driving.straightThere(city, p, body.position, player.position, ctx.dt);
        // Round a car that stands still they stop and wait; in an escape they go for it.
        const roomM = s.playerStands && sameLevel ? this.roomToPlayer(world, cops, id, body, player.position, distToPlayer) : Infinity;
        // Once there it stays, until the player drives off or is well clear.
        p.holding = s.playerStands && sameLevel && roomM < (p.holding ? s.tuning.bust.rangeM - s.tuning.bust.pullUpM : 0);
        if (s.arresting || p.holding) {
          this.holdBeside(body, world.requireComponent(id, KinematicBodyComponent), player.position, distToPlayer, steer);
          continue;
        }
        if (p.gapPart === 'wait' && this.gaps.drive(world, city, id, p, kin, steer, distToPlayer, cornerAccel, ctx.dt)) continue;
        if (s.playerStands && straight && felt) {
          // Up to a stopped car, braking for it: at full tilt the cop would fly past and have to come round again.
          const left = Math.max(0, roomM);
          steer.seek(player.position.x, player.position.z, s.tuning.bust.creepMs + Math.sqrt(2 * s.tuning.bust.brakeMs2 * left), 3.2, cornerAccel);
          continue;
        }
        if (!straight && this.gaps.drive(world, city, id, p, kin, steer, distToPlayer, cornerAccel, ctx.dt)) continue;
        const baseSpeed = s.tuning.chase.speedMs * (reserveUnit(s, p)?.speedFactor ?? 1);
        const chaseSpeed = baseSpeed * atHeat(s.tuning.chase.heatFactor, s.heatLevel) * (kin.vehicle?.pull.topSpeed ?? 1);
        if (!felt) {
          const place = this.searchPlace(world, city, id, p, i, body, ctx.dt);
          const wp = this.driving.chaseWaypoint(city, p, kin, place.x, place.y, place.z, ctx.dt);
          steer.seek(wp.x, wp.z, Math.min(s.tuning.search.speedMs, this.driving.limitMs), 3.2, cornerAccel);
          continue;
        }
        p.lastKnownX = player.position.x;
        p.lastKnownY = player.position.y;
        p.lastKnownZ = player.position.z;
        if (this.front.drive(p, body, this.ahead, chaseSpeed, cornerAccel, steer)) continue;
        if (p.front === 'none' && teamed && sameLevel && (placed || distToPlayer < s.tuning.team.rangeM) && this.driveInTeam(city, id, p, body, chaseSpeed, cornerAccel, steer, ctx.dt)) continue;
        // Straight at the player across pavement and grass is fine; across the river is not.
        const ramX = player.position.x + player.velocity.x * 0.12;
        const ramZ = player.position.z + player.velocity.z * 0.12;
        const closeIn = straight && distToPlayer < s.tuning.chase.ramRangeM && !crossesWater(city, body.position.x, body.position.z, ramX, ramZ);

        if (closeIn && (p.ramCooldown > 0 || s.noPinSec > 0)) {
          // Just rammed: ease off and stay on the player's tail.
          steer.seek(
            player.position.x + player.velocity.x * 0.4,
            player.position.z + player.velocity.z * 0.4,
            chaseSpeed * s.tuning.chase.ramRestFactor,
            3.0,
            cornerAccel,
          );
        } else if (closeIn && p.role === 'primary') {
          // Primary pursuer lunges for a PIT / ram.
          steer.seek(ramX, ramZ, baseSpeed * s.tuning.chase.lungeFactor, 4.6, cornerAccel);
          steer.contact = 'wanted';
        } else {
          let goalX = player.position.x + player.velocity.x * 0.4;
          let goalZ = player.position.z + player.velocity.z * 0.4;
          if (p.role === 'flanker' && s.heatLevel >= s.tuning.chase.flank.minHeat && distToPlayer > s.tuning.chase.ramRangeM * 0.7) {
            const sideSign: 1 | -1 = flankIndex++ % 2 === 0 ? 1 : -1;
            const flank = flankInterceptPoint(player.position.x, player.position.z, player.velocity.x, player.velocity.z, sideSign, s.heatLevel, s.tuning.chase.flank);
            if (!crossesWater(city, body.position.x, body.position.z, flank.x, flank.z)) {
              goalX = flank.x;
              goalZ = flank.z;
            }
          }
          const wp = this.driving.chaseWaypoint(
            city,
            p,
            kin,
            goalX,
            player.position.y,
            goalZ,
            ctx.dt,
          );
          steer.seek(wp.x, wp.z, Math.min(chaseSpeed, this.driving.limitMs), 3.6, cornerAccel);
        }
      } else if (!policeImmune && p.searchTimer > 0 && p.heatTimer <= 0) {
        // Given up, but still driving on to the last place it was looking, before going back on patrol.
        p.searchTimer = Math.max(0, p.searchTimer - ctx.dt);
        const dLast = flatLength(p.lastKnownX - body.position.x, p.lastKnownZ - body.position.z);
        if (dLast < 14 || p.searchTimer <= 0) {
          p.searchTimer = 0;
          p.offRoute = true;
        } else {
          const rules = s.rules['off-duty'];
          const wp = this.driving.chaseWaypoint(
            city,
            p,
            kin,
            p.lastKnownX,
            p.lastKnownY,
            p.lastKnownZ,
            ctx.dt,
            wrongWayCost(rules),
          );
          // With the lights off it is a car like any other.
          const cruise = s.tuning.patrol.speedMs * 1.45;
          const light = rules.stopsAtRed ? lightSpeedLimit(city.roadGraph, body.position, body.position.y - DEFAULT_RIDE_M, body.headingRad, flatLength(body.velocity.x, body.velocity.z), cruise, ctx.elapsedTime) : cruise;
          const limit = Math.min(light, rules.stopsForDrawbridge ? bridgeLimit(city, body, cruise, ctx.elapsedTime) : cruise);
          steer.seek(wp.x, wp.z, Math.min(limit, this.driving.limitMs), 3.2, cornerAccel);
          continue;
        }
      }
    }
  }

  /** Metres a cop can still drive towards a player who stands still: up to them, or to the cop who got there before it. */
  private roomToPlayer(world: ECSWorld, cops: readonly EntityId[], me: EntityId, body: Readonly<AgentPhysicsBody>, player: Readonly<Vec3>, dist: number): number {
    const { state: s } = this;
    let room = dist - s.tuning.bust.pullUpM;
    if (dist > s.tuning.bust.brakeFromM) return room;
    const toX = (player.x - body.position.x) / dist;
    const toZ = (player.z - body.position.z) / dist;
    const goesIn = world.requireComponent(me, PoliceBrainComponent).gapPart === 'enter';
    for (const id of cops) {
      if (id === me || !world.requireComponent(id, ActiveComponent).active) continue;
      // Who waits outside a gap is not beside the player: the one who drives in goes past.
      if (goesIn && world.requireComponent(id, PoliceBrainComponent).gapPart === 'wait') continue;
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
    if (ahead < NOSE_TO_COS || flatLength(body.velocity.x, body.velocity.z) > BACK_OFF_MS) return;
    steer.seek(player.x, player.z, 1, 3.2);
    kin.reverseSec = Math.max(kin.reverseSec, 0.1);
  }

  /** Steers a cop near the player to its place in the team. False when something solid is in the way. */
  private driveInTeam(city: CitySim, id: number, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, topMs: number, cornerAccel: number, steer: SteeringComponent, dt: number): boolean {
    const { state: s } = this;
    const f = s.frame;
    const { x, y, z } = body.position;
    const ownMs = flatLength(body.velocity.x, body.velocity.z);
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
    steer.seek(aim.x, aim.z, Math.min(aim.speedMs, topMs), 3.6, cornerAccel);
    steer.contact = move === 'squeeze' || move === 'turnIn' ? 'wanted' : move === 'rest' ? 'avoid' : 'ignore';
    return true;
  }

  /** The end of a street near there by which the player got away before, if they count on it. */
  private usualWay(nodes: CitySim['roadGraph']['nodes'], turn: number): number | null {
    const { state: s } = this;
    const { learn } = s.tuning;
    if (learn.streets === 0) return null;
    const near = s.exits.filter((e) => flatLength(nodes[e.at].x - s.seenX, nodes[e.at].z - s.seenZ) < learn.searchM);
    const exit = near[turn % Math.max(1, near.length)];
    return exit && s.random() < trustIn(exit, learn) ? streetEnd(nodes, exit.at, exit.to) : null;
  }

  /** A junction on the other side of where the player was last seen, for the second nearest cop: it comes to that place from there, as the nearest does from here. Null for all others. */
  private farSide(world: ECSWorld, city: CitySim, me: EntityId): Readonly<CityRoadNode> | null {
    const { state: s } = this;
    const near = s.chaseCandidates
      .map(({ id }) => ({ id, at: world.requireComponent(id, KinematicBodyComponent).body.position }))
      .map(({ id, at }) => ({ id, at, offM: flatLength(at.x - s.seenX, at.z - s.seenZ) }))
      .sort((a, b) => a.offM - b.offM || a.id - b.id);
    if (near[1]?.id !== me || near[0].offM < 1) return null;
    const { at, offM } = near[0];
    const { sideM } = s.tuning.search;
    const node = city.roadGraph.nodes[nearestRoadNode(city.roadGraph, s.seenX + ((s.seenX - at.x) / offM) * sideM, s.seenZ + ((s.seenZ - at.z) / offM) * sideM, s.seenY - DEFAULT_RIDE_M)];
    // With no road on that side it is no use.
    return node && (node.x - s.seenX) * (s.seenX - at.x) + (node.z - s.seenZ) * (s.seenZ - at.z) > 0 ? node : null;
  }

  /** Where a cop looks for a player nobody sees: where they were last seen heading, from two sides, then junctions ever further round that. */
  private searchPlace(world: ECSWorld, city: CitySim, id: EntityId, p: PoliceBrainComponent, index: number, body: Readonly<AgentPhysicsBody>, dt: number): Readonly<Vec3> {
    const { state: s } = this;
    const { nodes } = city.roadGraph;
    const { startM, growMs, maxM, guessSec, sidesSec, reachedM, legSec } = s.tuning.search;
    p.searchLegSec += dt;
    let there = flatLength(p.lastKnownX - body.position.x, p.lastKnownZ - body.position.z) < reachedM;
    if (p.searchLeg === 0) p.searchSided = p.searchRound = false;
    else if (p.searchRound && (there || p.searchLegSec > legSec)) {
      // Round on the other side: now to the place itself.
      p.searchRound = there = false;
      this.searchAt(p, s.seenX + s.seenVx * guessSec, s.seenY, s.seenZ + s.seenVz * guessSec);
    } else if (p.searchLeg === 1 && !p.searchSided && s.hiddenSec >= sidesSec) {
      p.searchSided = true;
      const round = this.farSide(world, city, id);
      if (round) {
        p.searchRound = true;
        there = false;
        this.searchAt(p, round.x, (round.y ?? 0) + DEFAULT_RIDE_M, round.z);
      }
    }
    if (p.searchLeg === 0 || there || p.searchLegSec > legSec) {
      let x = s.seenX + s.seenVx * guessSec;
      let y = s.seenY;
      let z = s.seenZ + s.seenVz * guessSec;
      if (p.searchLeg > 0) {
        const reach = Math.min(maxM, startM + growMs * s.hiddenSec);
        const angle = Math.atan2(s.seenVz, s.seenVx) + (index + p.searchLeg) * SEARCH_TURN_RAD;
        x += Math.cos(angle) * reach;
        z += Math.sin(angle) * reach;
        const node = nodes[this.usualWay(nodes, index + p.searchLeg) ?? nearestRoadNode(city.roadGraph, x, z, s.seenY - DEFAULT_RIDE_M)];
        if (node) {
          ({ x, z } = node);
          y = (node.y ?? 0) + DEFAULT_RIDE_M;
        }
      }
      this.searchAt(p, x, y, z);
      p.searchLeg++;
    }
    this.place.x = p.lastKnownX;
    this.place.y = p.lastKnownY;
    this.place.z = p.lastKnownZ;
    return this.place;
  }

  private searchAt(p: PoliceBrainComponent, x: number, y: number, z: number): void {
    Object.assign(p, { lastKnownX: x, lastKnownY: y, lastKnownZ: z });
    p.searchLegSec = p.replanSec = p.sightCheckSec = 0;
  }
}

/** The highest speed the drawbridge allows a cop that follows no route, by the road it is on and the way it faces. */
function bridgeLimit(city: CitySim, { position, headingRad }: Readonly<AgentPhysicsBody>, cruise: number, elapsedTime: number): number {
  const road = laneToJoin(city.roadGraph, position.x, position.y - DEFAULT_RIDE_M, position.z, headingRad, patrolWays);
  if (!road) return cruise;
  const { nodes } = city.roadGraph;
  return drawbridgeSpeedLimit(city, nodes[road.from], nodes[road.to], position.x, cruise, elapsedTime) ?? cruise;
}

import { ECSWorld, System, SystemContext } from '@metro/shared';
import { clamp, flatLength, vec3, Vec3 } from '../../engine/math';
import { AgentPhysicsBody, StaticCollider } from '../../engine/physics';
import { CitySim } from '../../game/citySim';
import { DEFAULT_TRAFFIC_PROFILE } from '../../game/content/trafficProfiles';
import { CAR_LAMPS } from '../../game/content/carLamps';
import { CAR_CLIMB_M } from '../../game/deckWalls';
import { givingWay, lightFor } from '../../game/drivingRules';
import { approachOf } from '../../game/junctions';
import { backToLane, noseToNose, shouldTurnAbout } from '../../game/laneKeeping';
import { laneFor, laneToJoin } from '../../game/lanes';
import { isPatrolNode, patrolWays } from '../../game/oneWay';
import { pickSpacedPatrolNode } from '../../game/policeTactics';
import { buildEdgeLookup, CityRoadEdge, distanceToEdge, edgeHeightAt, roadEdgeKey } from '../../game/roadNetwork';
import { nearestNodeAt } from '../../game/roadRoute';
import { isSpotVisibleToPlayer } from '../../game/trafficBubble';
import { lightSpeedLimit, waitsAtJunction } from '../../game/stopAtLight';
import { pickNextNode } from '../../game/trafficRouting';
import { followSpeedLimit, IMPATIENT_LOOK_M, intersectionClearanceSpeedLimit, rightOfWaySpeedLimit, signalSpeedLimit, STOP_LINE_M, STUCK_MS, travelAxis, turnSignalForAngle, wearOutPatience } from '../../game/trafficRules';
import { advanceRoute, collectCrossers, collectObstacles, crossersSpeedLimit, DEFAULT_RIDE_M, drawbridgeSpeedLimit, gentleWays, laneAfter, LOST_ASIDE_M, turnAbout, turnSpeedLimit } from '../aiSystems';
import { turnCurveAim } from '../../game/turnCurve';
import { minTurnRadiusFor } from '../agentSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '../components';
import { CityResource } from '../resources';
import { vehicleHeading } from '../../sim/aiDriver';
import { LaneChooser, sideAfter } from '../traffic/laneChooser';
import { freeBehind } from '../traffic/wayPast';
import { footprint, PatrolPass, type PatrolRoad } from './patrolPass';
import { LEVEL_APART_M, PoliceState } from './policeState';
import { YardExit } from './yardExit';

/** A car with real tires rolls out its last bit, so it aims to stand this far before the line, m. */
const STOP_EARLY_M = 1.2;
/** About how fast it goes round a car, m/s, and how long it takes to get going, s. */
const PASS_MS = 6;
const PASS_START_SEC = 1.5;

/** Drives the cops who are after nobody: in their lane, junction to junction, and never far from the player. */
export class PolicePatrolSystem extends System {
  public readonly name = 'PolicePatrolSystem';
  private readonly sightScratch: StaticCollider[] = [];
  private readonly passer = new PatrolPass();
  private readonly lanes = new LaneChooser();
  private readonly yards = new YardExit();

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, escapeCops, waiting: escapeWaiting, immune: policeImmune } = s.step;
    const { city } = world.requireResource(CityResource);
    collectCrossers(world, ctx.dt, s.crossers);
    collectObstacles(world, s.obstacles, s.obstacleOf, s.obstaclePool);
    s.surroundings.begin();
    this.passer.begin(player);
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      if (!world.requireComponent(id, ActiveComponent).active || (escapeWaiting && i < escapeCops)) continue;
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (p.wrecked || p.roadblock || p.chasing || p.standby || p.hunting || (!policeImmune && p.searchTimer > 0 && p.heatTimer <= 0)) continue;
      const route = world.requireComponent(id, RouteFollowerComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body } = kin;
      const steer = world.requireComponent(id, SteeringComponent);
      const distToPlayer = flatLength(player.position.x - body.position.x, player.position.z - body.position.z);
      if (p.offRoute || this.lostRoad(city.roadGraph, route, body)) resumePatrol(city.roadGraph, route, body.position, body.headingRad);
      p.offRoute = false;
      p.goingX = p.goingZ = 0;
      // Keep idle police evenly spaced around the player's city bubble instead of clumping or wandering far away (off-camera).
      if (city.halfExtent >= 700 && distToPlayer > s.tuning.patrol.maxM) {
        const nodes = city.roadGraph.nodes;
        if (nodes.length > 0) {
          const seed = i * 19 + Math.floor(ctx.elapsedTime * 3);
          const cand = pickSpacedPatrolNode(nodes, player.position.x, player.position.z, ...s.tuning.patrol.backM, s.otherCopCoords, s.tuning.patrol.apartM, seed);
          if (cand && isPatrolNode(cand) && this.isEmpty(cand) && !isSpotVisibleToPlayer(city, s.frustum, player.position.x, player.position.z, cand.x, cand.z, this.sightScratch)) {
            const ways = patrolWays(cand);
            const nextId = ways[Math.abs(seed) % ways.length];
            const nextNode = nodes[nextId];
            if (nextNode) {
              body.position.x = cand.x;
              body.position.z = cand.z;
              body.position.y = (body.rideHeight ?? 0.65) + (city.groundHeightAt ? city.groundHeightAt(cand.x, cand.z, cand.y ?? 0, CAR_CLIMB_M) : 0);
              body.headingRad = Math.atan2(-(nextNode.x - cand.x), -(nextNode.z - cand.z));
              vec3.set(body.velocity, 0, 0, 0);
              route.currentNodeId = cand.id;
              route.targetNodeId = nextId;
              route.goOnTo(-1);
              route.prevNodeId = -1;
              kin.capturePrev();
              // Nobody else is put on top of it in this step.
              const self = s.obstacleOf.get(id);
              if (self) [self.x, self.z] = [cand.x, cand.z];
            }
          }
        }
      }
      this.patrol(id, city, p, route, i, ctx, steer, kin);
      this.passer.keepOff(p, kin, steer);
      this.yards.drive(city, p, route, kin, steer, s.obstacleOf.get(id), s.obstacles, s.tuning.patrol.backOut, ctx.dt);
    }
  }

  /** Whether no car is where one is to be put. */
  private isEmpty(at: Readonly<{ x: number; z: number }>): boolean {
    const { obstacles, tuning } = this.state;
    return !obstacles.some((o) => flatLength(o.x - at.x, o.z - at.z) < tuning.catchUp.clearM);
  }

  private edgesFor: readonly CityRoadEdge[] | undefined;
  private edges = new Map<number, CityRoadEdge>();

  private edgeBetween(graph: CitySim['roadGraph'], a: number, b: number): CityRoadEdge | undefined {
    if (this.edgesFor !== graph.edges) {
      this.edgesFor = graph.edges;
      this.edges = buildEdgeLookup(graph.edges);
    }
    return this.edges.get(roadEdgeKey(a, b));
  }

  /** Whether a cop on its way down a road is no longer on it: pushed off, say, or on the ground beside a raised one. */
  private lostRoad(graph: CitySim['roadGraph'], route: Readonly<RouteFollowerComponent>, { position }: Readonly<AgentPhysicsBody>): boolean {
    const edge = route.currentNodeId === route.targetNodeId ? undefined : this.edgeBetween(graph, route.currentNodeId, route.targetNodeId);
    if (edge === undefined) return false;
    return distanceToEdge(graph.nodes, edge, position.x, position.z) > edge.halfWidth + LOST_ASIDE_M || Math.abs(edgeHeightAt(graph.nodes, edge, position.x, position.z) - (position.y - DEFAULT_RIDE_M)) > LEVEL_APART_M;
  }

  /**
   * A cop on patrol drives like traffic: in its lane, junction to junction,
   * stopping at red lights and for the drawbridge.
   */
  private patrol(
    id: number,
    city: CitySim,
    p: PoliceBrainComponent,
    route: RouteFollowerComponent,
    index: number,
    ctx: SystemContext,
    steer: SteeringComponent,
    kin: KinematicBodyComponent,
    depth = 0,
  ): void {
    const { elapsedTime } = ctx;
    const { body } = kin;
    const { x, z } = body.position;
    const { state: s } = this;
    const rules = s.rules.patrol;
    const nodes = city.roadGraph.nodes;
    let tgt = nodes[route.targetNodeId];
    const self = s.obstacleOf.get(id);
    const seed = index + Math.floor(elapsedTime * 2) + route.targetNodeId;
    if (!tgt) {
      steer.stop();
      return;
    }
    const speedNow = flatLength(body.velocity.x, body.velocity.z);
    if (route.currentNodeId === route.targetNodeId) {
      // Just back from a chase: first to the middle of the nearest junction, then on from there.
      if (flatLength(tgt.x - x, tgt.z - z) < 11 && tgt.neighbors.length > 0) {
        route.targetNodeId = pickNextNode(patrolWays(tgt), -1, seed);
        route.goOnTo(-1);
        tgt = nodes[route.targetNodeId];
      } else {
        let limit = rules.stopsAtRed ? lightSpeedLimit(city.roadGraph, body.position, body.position.y - DEFAULT_RIDE_M, body.headingRad, speedNow, s.tuning.patrol.speedMs, elapsedTime) : s.tuning.patrol.speedMs;
        if (self) limit = Math.min(limit, this.passer.followMs(self, s.tuning.patrol.speedMs));
        steer.seek(tgt.x, tgt.z, limit, 2.6, s.tuning.patrol.cornerMs2);
        return;
      }
    }
    let from = nodes[route.currentNodeId];
    const edge = this.edgeBetween(city.roadGraph, from.id, tgt.id);
    if (shouldTurnAbout(city.roadGraph, edge, from.id, tgt.id, patrolWays(tgt), body.position, body.headingRad)) {
      turnAbout(route);
      [from, tgt] = [tgt, from];
    }
    const halfRoad = edge?.halfWidth ?? 8;
    LaneChooser.keep(route, edge, id, speedNow * ctx.dt);
    const sx = tgt.x - from.x;
    const sz = tgt.z - from.z;
    const sLen = flatLength(sx, sz) || 1;
    const ux = sx / sLen;
    const uz = sz / sLen;
    const laneX = tgt.x - uz * route.laneOffset;
    const laneZ = tgt.z + ux * route.laneOffset;
    if (flatLength(laneX - x, laneZ - z) < clamp(halfRoad * 0.85, 6.5, 10.5) && tgt.neighbors.length > 0 && depth < 2 && p.passOn !== tgt.id && !(rules.stopsAtRed && waitsAtJunction(city.roadGraph, from.id, tgt.id, body.position, speedNow, elapsedTime))) {
      advanceRoute(route, nodes, seed);
      this.patrol(id, city, p, route, index, ctx, steer, kin, depth + 1);
      return;
    }
    const distToCentre = ((tgt.x - x) * sx + (tgt.z - z) * sz) / sLen;
    const approach = approachOf(city.roadGraph, from.id, tgt.id);
    const junction = approach?.node ?? tgt;
    const lit = approach?.from ?? (junction.signals ? from.id : travelAxis(sx, sz, tgt.axisRad));
    const light = lightFor(rules, junction, lit, elapsedTime);
    let speed = signalSpeedLimit(light, distToCentre + (approach?.beyondM ?? 0), s.tuning.patrol.speedMs, (approach?.stopM ?? STOP_LINE_M) + STOP_EARLY_M, speedNow);
    const bridgeLimit = rules.stopsForDrawbridge ? drawbridgeSpeedLimit(city, from, tgt, x, s.tuning.patrol.speedMs, elapsedTime) : null;
    if (bridgeLimit !== null) speed = Math.min(speed, bridgeLimit);
    const toJunctionM = distToCentre + (approach?.beyondM ?? 0);
    const toStopM = toJunctionM - (approach?.stopM ?? STOP_LINE_M);
    if (self && depth === 0 && rules.keepsLane) {
      const { player, speedMs } = s.step;
      const me = { ...player.position, headingRad: vehicleHeading(player), halfWidth: player.config.halfWidth, halfLength: player.config.halfLength, speedMs };
      this.lanes.choose(city.roadGraph, { id, route, edge, self, dirX: ux, dirZ: uz, toStopM }, s.obstacles, me, {
        road: (a, b) => this.edgeBetween(city.roadGraph, a, b),
        from: (at) => patrolWays(nodes[at]),
        pick: (a, at, fits) => {
          const ways = (at === tgt.id ? patrolWays(tgt) : gentleWays(nodes, a, nodes[at], patrolWays(nodes[at]))).filter((n) => n !== a && fits(n));
          return ways.length > 0 ? pickNextNode(ways, a, seed) : -1;
        },
      });
    }
    const staysGreen = light === 'green' && lightFor(rules, junction, lit, elapsedTime + Math.max(0, toStopM) / PASS_MS + PASS_START_SEC) === 'green';
    const road: PatrolRoad = { from, to: tgt, edge, ux, uz, lane: route.laneOffset, light, staysGreen, toStopM, toJunctionM };
    const round = self ? this.passer.wayRound(p, kin, road, s.obstacles, self, ctx.dt) : null;
    // Queue behind the cars ahead, as traffic does, the player's among them.
    if (self) speed = Math.min(speed, followSpeedLimit(self, s.obstacles, s.tuning.patrol.speedMs), round === null ? this.passer.followMs(self, s.tuning.patrol.speedMs) : Infinity);
    speed = Math.min(speed, turnSpeedLimit(nodes, route, from, tgt, distToCentre, halfRoad, body.headingRad, DEFAULT_TRAFFIC_PROFILE.turning));
    if (self && rules.givesWay) speed = Math.min(speed, rightOfWaySpeedLimit(self, junction, givingWay(rules, approach, junction, edge), toJunctionM, s.obstacles, s.tuning.patrol.speedMs, approach?.stopM, p.gridlockClearTimer > 0 ? IMPATIENT_LOOK_M : undefined));
    p.gridlockClearTimer = Math.max(0, p.gridlockClearTimer - ctx.dt);
    wearOutPatience(p, bridgeLimit === null && light === 'green' && speedNow < STUCK_MS && p.heldSec === 0, ctx.dt);
    if (self && rules.keepsJunctionsClear && p.gridlockClearTimer === 0) speed = Math.min(speed, intersectionClearanceSpeedLimit(self, junction, approach?.dirX ?? ux, approach?.dirZ ?? uz, toJunctionM, s.obstacles, s.tuning.patrol.speedMs, route.laneOffset, approach?.stopM));
    if (self && rules.brakesForPeople) speed = Math.min(speed, crossersSpeedLimit(nodes, route, from, tgt, distToCentre, self, body, steer, s.crossers, s.tuning.patrol.speedMs));
    if (round !== null) {
      this.passer.steer(body, road, round, speed, steer);
      return;
    }
    const along = (x - from.x) * ux + (z - from.z) * uz;
    const back = rules.keepsLane ? backToLane(edge, from, tgt, body.position, DEFAULT_TRAFFIC_PROFILE.lane) : null;
    if (back) {
      speed = Math.min(speed, back.speedMs);
      // Nose to nose with one who has the right of way there: back off for room to swing round, as traffic does.
      const { lane, swerve } = DEFAULT_TRAFFIC_PROFILE;
      if (self && kin.reverseSec === 0 && noseToNose(self, s.obstacles, lane.noseM) && freeBehind(footprint(self), swerve.backM, s.obstacles.filter((o) => o !== self).map(footprint))) {
        kin.reverseMs = swerve.backMs;
        kin.reverseSec = swerve.backM / swerve.backMs;
      }
    }
    const carrot = back?.aimM ?? clamp(8 + speedNow * 0.4, 8, 16);
    const aheadT = clamp(along + carrot, 2, sLen);
    const curve = turnCurveAim(nodes, route, from, tgt, along, {
      roadTo: (a, b) => {
        const road = this.edgeBetween(city.roadGraph, a, b);
        const on = a === from.id && b === tgt.id;
        return { lane: on ? route.laneOffset : laneFor(road, id, route.laneOffset, a === tgt.id ? sideAfter(nodes, from.id, a, b, route.side) : route.side), halfWidth: road?.halfWidth ?? 8 };
      },
      halfRoad,
      carrot,
      halfWidth: body.halfWidth ?? 0.9,
      halfLength: body.halfLength ?? 2.2,
      swingM: 0,
      radiusM: 0,
      spot: { x, z, circleM: minTurnRadiusFor(body) },
    });
    steer.seek(
      curve?.x ?? from.x + ux * aheadT - uz * route.laneOffset,
      curve?.z ?? from.z + uz * aheadT + ux * route.laneOffset,
      speed,
      2.6,
      s.tuning.patrol.cornerMs2,
    );
    const next = route.nextNodeId >= 0 && tgt.neighbors.includes(route.nextNodeId) ? nodes[route.nextNodeId] : undefined;
    if (next && distToCentre < CAR_LAMPS.signals.aheadM) steer.signal = turnSignalForAngle(from, tgt, next);
    laneAfter(route, nodes, seed, steer);
  }
}

/**
 * Puts a cop coming off a chase (or a roadblock) on the road it is on, the way
 * it faces, or else points it at the nearest junction. Its old patrol target
 * could be blocks away, and heading straight for it drove the car into the
 * buildings in between.
 */
export function resumePatrol(
  graph: CitySim['roadGraph'],
  route: RouteFollowerComponent,
  at: Readonly<Vec3>,
  headingRad: number,
): void {
  route.prevNodeId = -1;
  route.goOnTo(-1);
  const road = laneToJoin(graph, at.x, at.y - DEFAULT_RIDE_M, at.z, headingRad, patrolWays);
  if (road) {
    route.currentNodeId = road.from;
    route.targetNodeId = road.to;
    return;
  }
  const nearest = nearestNodeAt(graph, at.x, at.y - DEFAULT_RIDE_M, at.z);
  if (nearest < 0) return;
  route.currentNodeId = nearest;
  route.targetNodeId = nearest;
}

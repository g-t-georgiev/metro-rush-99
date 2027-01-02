import { thinksNow } from './thinkTurns';
import { runKey } from '../game/mission/stages';
import { CAR_LAMPS } from '../game/content/carLamps';
import { MISSION_RULES } from '../game/content/missionRules';
import { noTraffic } from '../game/mission/blocks';
import type { DifficultyTier, DrivingRules, TimeOfDay, TrafficProfile } from '@metro/content';
import { DEFAULT_DIFFICULTY } from '@metro/content';
import { difficultyLevel } from '../game/content/difficulty';
import { makeWayInMood } from '../game/content/driverMoods';
import { STREET_RULES } from '../game/content/streetRules';
import { ECSWorld, type EntityId, System, SystemContext } from '@metro/shared';
import { clamp, flatLength, quat, vec3, Vec3 } from '../engine/math';
import type { MissionManager } from '../game/missions';
import { BlockReason, stepHonk } from '../game/honkRules';
import type { CitySim } from '../game/citySim';
import type { StaticCollider, AgentPhysicsBody } from '../engine/physics';
import { drawbridgeGateClosed } from '../game/drawbridge';
import { givingWay, lightFor } from '../game/drivingRules';
import { drivingRules } from '../game/content/drivingRules';
import { CAR_CLIMB_M } from '../game/deckWalls';
import { approachOf, DEFAULT_STOP_M } from '../game/junctions';
import { planRoadRoute } from '../game/roadRoute';
import { buildEdgeLookup, CityRoadEdge, DECK_MIN_Y_M, distanceToEdge, edgeHeightAt, roadEdgeKey } from '../game/roadNetwork';
import { RailSweep } from '../game/railSweep';
import { type CurveDriver, TURN_EXIT_M, turnCurveAim } from '../game/turnCurve';
import { cornerSpeed } from '../sim/aiDriver';
import {
  BubbleRingConfig,
  computeDynamicTrafficQuota,
  computeRaceRouteThinning,
  computeTrafficBubbleCenter,
  computeZoneDensityFactor,
  DEFAULT_BUBBLE_RING_CONFIG,
  effectiveBubbleConfig,
  generateTrafficPlateCode,
  isSpotVisibleToPlayer,
  pickTrafficPaintTint,
  VehiclePhysicsPool,
  VelocityCameraFrustum,
} from '../game/trafficBubble';
import { movingFullness } from '../game/streetFullness';
import { findVehicleSpec } from '../game/vehicles';
import {
  barrierSpeedLimit,
  countQueueAhead,
  detectCrossroadYield,
  detectOncomingThreat,
  headOnThreat,
  edgeSpeedLimit,
  followSpeedLimit,
  blockedAhead,
  CarFootprint,
  GRIDLOCK_CLEAR_SEC,
  GRIDLOCK_TIMEOUT_SEC,
  intersectionClearanceSpeedLimit,
  IntersectionReservationTable,
  canPass,
  standingAhead,
  waitsItsTurn,
  rightOfWaySpeedLimit,
  approachKey,
  signalSpeedLimit,
  TrafficObstacle,
  travelAxis,
  turnSignalAhead,
  turnSignalForAngle,
  YIELD_CURB_EXTRA_M,
  peopleSpeedLimit,
  type PersonOnRoad,
  someoneCrossing,
  YIELD_MAX_SHIFT_M,
} from '../game/trafficRules';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  ParkedCarComponent,
  PlayerVehicleComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TailTargetComponent,
  TrafficBrainComponent,
} from './components';
import { AgentImpactEvent, HonkEvent } from './events';
import { exitHeightAt, reentryExit } from '../game/edgeExits';
import { backToLane, noseToNose, shouldTurnAbout } from '../game/laneKeeping';
import { TownExits } from '../game/townExits';
import { isTrafficNode, patrolWays, trafficWays } from '../game/oneWay';
import { laneFor, laneToJoin, START_STREET_M } from '../game/lanes';
import { isMetComingOut, laneForTurn } from '../game/turnLanes';
import { LaneChooser, sideAfter } from './traffic/laneChooser';
import { waitsAtJunction } from '../game/stopAtLight';
import { pickNextNode, signedTurn, type TurningCar, wayCost } from '../game/trafficRouting';
import { TripPlanner } from './traffic/tripPlanner';
import { isAbout } from './walkersNear';
import { minTurnRadiusFor } from './agentSystems';
import { BACK_ROOM_M, type DriverOnRoad, drivesInto, freeBehind, isPast, leftsOf, notPast, PAST_MIDDLE_M, passBehindMs, planPass, PASS_AIM_M, rightsOf, roadFree, swingSpeed } from './traffic/wayPast';
import { sharpTurnLeadM } from '../game/sharpTurn';

export { RivalRaceSystem } from './rivals/rivalRaceSystem';
export { PedestrianAISystem } from './pedestrians/pedestrianSystem';
export { prepareSidewalks } from './pedestrians/sidewalks';
export { keepPedestriansOutOfWalls } from './pedestrians/walls';
import { CityResource, MissionResource, SignalDemandResource } from './resources';
import { isSpotClear } from '../game/spotClear';
import { type PlayerSeen, WayMaker } from './traffic/makeWay';

/** Straight there without the road only where the height differs less than this. */
export const SAME_ROAD_M = 1.5;
/** How often the ground is looked at along a straight line. */
const LEVEL_LOOK_M = 4;
/** And the most it rises from one look to the next on a road. */
const LOOK_CLIMB_M = 0.8;
/** How high a car's middle is over the road, near enough. */
export const DEFAULT_RIDE_M = 0.65;

/** Traffic avoids turns sharper than this where it can, radians. */
const HAIRPIN_RAD = 2.4;
/** ... and that far down the road it is judged. */
const HAIRPIN_LOOK_M = 20;
/** A car this far off the side of its road, or this far above or below it, has lost it. */
export const LOST_ASIDE_M = 1.5;
const LOST_LEVEL_M = 1.6;
/** It then looks for a road from where it is, this often. */
const LOST_REROUTE_SEC = 1.5;
/** One that cannot find back in this long is put on another road, when nobody can see either place. */
const LOST_GIVE_UP_SEC = 10;
/** A junction counts as reached up to this far past it. */
const PASSED_REACH_M = 15;
/** The player standing this near a stop line may be about to drive off with the light: drivers wait longer. */
const NEAR_JUNCTION_M = 45;
/** A car stops this far behind a parked player, to be able to steer round them (bumper to bumper, m). */
const ROOM_TO_PASS_M = 6.4;
/** The player is on the car's own road within this height of it, not under a ramp. */
const SAME_LEVEL_M = 0.9;
/** Slower than this, m/s, the player stands. */
const STANDING_MS = 1.5;
/** Cars that stand this near matter to one that goes round another, m. */
const STANDING_NEAR_M = 30;
/** This much over is still driving on in its own lane: nothing to wait for. */
const IN_LANE_M = 0.8;
/** Going round, it looks this far ahead of itself again and again, m. */
const NOSE_ROOM_M = 2.4;
/** Corners are planned for a car's tightest circle, m. */
const CAR_CIRCLE_M = 4.4;
/** A car that pulls out loses about this much getting up to speed. */
const PASS_START_SEC = 1.5;
/** A car going round something is back in its lane this far before the junction. */
const SWERVE_END_M = 12;
/** Dodging a car head on: how close ahead the driver steers for (closer is sharper), at which part of cruise, and for how long after. */
const DODGE_AIM_M = 6;
/** A car this much faster than its driver means to be is braking, m/s. */
const BRAKES_MS = 0.2;
const DODGE_AIM_SEC = 0.6;
const DODGE_SPEED_FRACTION = 0.3;
/** Until it is over there it keeps rolling at this part of cruise: a car that stops can't steer clear. */
const DODGE_ROLL_FRACTION = 0.6;
const DODGE_THERE_M = 0.5;
const DODGE_HOLD_SEC = 0.8;
/** A car this far to the right already: going right would meet it. */
const DODGE_RIGHT_M = 1.2;
/** How far ahead the way out must be clear, and the room kept beside people and other cars. */
const DODGE_CLEAR_M = 24;
const DODGE_PEOPLE_M = 1.4;
const DODGE_CARS_M = 1.4;
/** Right turns sharper than this are driven at no more than the profile's `tightRightMs`. */
const TIGHT_TURN_RAD = 1.2;
/** A driver heading back to the player's part of town goes this much further rather than take a way of cost 1, metres. */
const DEAR_WAY_M = 12;
/** How many links down a side street a driver knows whether it is a dead end. */
const SIDE_STREET_LINKS = 6;
/** How far ahead a car aims in a slow turn, as its turns past rails are worked out. */
const SWEEP_AIM_M = 8;
/** A car is through its turn once it faces within this of along the road. */
const TURN_DONE_RAD = 0.2;
/** What a side road without lights does where it meets the road running through. */

/** A rival counts a road waypoint as reached inside this radius (metres). */
export const RIVAL_WAYPOINT_RADIUS = 9;
/** Pushed this far from its next waypoint, a rival plans a new route. */
export const RIVAL_REPLAN_DISTANCE = 70;
/** Tail missions: seconds the target waits at each stop on its way. */
export const TAIL_STOP_WAIT_SEC = MISSION_RULES.tail.stopSec;
/** Tail missions: the target eases to this share of its speed while the player trails far behind. */
const TAIL_WAIT_FOR_PLAYER = MISSION_RULES.tail.waitPace;
const TAIL_CORNER_ACCEL = MISSION_RULES.tail.cornerMs2;
/** Tail missions: the target drives round this many times as far rather than against a one-way road. */
const TAIL_WRONG_WAY_COST = 6;
/** This far before a junction a driver can still pick another way on. */
const RETHINK_M = 25;
/** Past the edge by this much, a car on its way out is through the gate and drives on at its usual pace... */
const GATE_CLEAR_M = 6;
/** ...aiming so far ahead, m. */
const OUT_AIM_M = 14;
/** It settles at the height of that road this fast, m/s. */
const ONTO_ROAD_MS = 1;
/** Who left town comes back in where the player is at least this far away. */
const REENTER_UNSEEN_M = 160;
/** This far below the ramp it is meant to be climbing, a car has missed it. */
const MISSED_RAMP_M = 0.6;
/** A car comes back into play only this far clear of any other. */
const SPAWN_CLEAR_M = 14;

/*
 * Brains: each one decides where its agents want to go and writes that into
 * SteeringComponent. Moving, collisions and visuals live in agentSystems.ts.
 */

export class TrafficAISystem extends System {
  public readonly name = 'TrafficAISystem';
  /** What these drivers mind on the road. */
  public rules: DrivingRules = drivingRules('traffic');
  public density = 0.75; // 0..1 fraction of spawned traffic active
  public difficulty: DifficultyTier = DEFAULT_DIFFICULTY;
  /** Optional player camera frustum for occlusion-checked bubble spawning/recycling. */
  public frustum: VelocityCameraFrustum | null = null;
  /** Time of day affects rush-hour vs night traffic density. */
  public timeOfDay: TimeOfDay = 'noon';
  /** 0.35..1.0 rolling performance budget scalar from host telemetry. */
  public frameBudgetScale = 1.0;
  /** Concentric bubble distances (auto-scaled on compact maps). */
  public bubbleConfig: BubbleRingConfig = { ...DEFAULT_BUBBLE_RING_CONFIG };
  /** Bounded pool of RaycastVehicle rigs attached dynamically on collision impact. */
  public readonly physicsPool = new VehiclePhysicsPool(10);
  /** Velocity-biased center of the active traffic bubble. */
  public readonly bubbleCenter = { x: 0, z: 0 };

  /** Reused per step: every active AI vehicle, for car-following. */
  private readonly obstacles: TrafficObstacle[] = [];
  private readonly obstacleOf = new Map<number, TrafficObstacle>();
  private readonly obstaclePool: TrafficObstacle[] = [];
  private readonly losScratch: StaticCollider[] = [];
  private readonly wayMaker = new WayMaker();
  /** Counts steps, for whose turn it is to think. */
  private tick = 0;
  private readonly pedPositions: Array<{ x: number; y: number; z: number }> = [];
  /** Everyone crossing a road right now. */
  private readonly crossers: PersonOnRoad[] = [];
  private readonly reservations = new IntersectionReservationTable();
  private edgeLookupFor: readonly CityRoadEdge[] | undefined;
  private edgeLookup = new Map<number, CityRoadEdge>();

  private readonly exits = new TownExits();
  private readonly trips = new TripPlanner();
  /** Where cars were put this step, so two never land on one spot. */
  private readonly placed: Array<{ x: number; z: number }> = [];
  private readonly lanes = new LaneChooser();
  /** Which road nodes the player can see, worked out once per step: every car looking for a place asks about the same ones. */
  private readonly nodeSeen = new Map<number, boolean>();
  /** Which nodes lie in the ring last asked about, for one step: 0 not looked at yet, 1 in it, 2 not. */
  private readonly ring = { of: null as CitySim['roadGraph']['nodes'] | null, minR: 0, maxR: 0, x: 0, z: 0, nodes: new Uint8Array() };
  private lastStats = { activeTraffic: 0, innerTraffic: 0, promotedPhysics: 0, targetQuota: 0 };

  public getBubbleStats() {
    return {
      ...this.lastStats,
      bubbleCenterX: this.bubbleCenter.x,
      bubbleCenterZ: this.bubbleCenter.z,
      poolAvailable: this.physicsPool.availableCount,
    };
  }

  /** Which turns are too tight on raised roads, for the city it was made for. */
  private rails: RailSweep | null = null;
  private railsFor: CitySim | null = null;

  private getEdge(graph: CitySim['roadGraph'], a: number, b: number): CityRoadEdge | undefined {
    if (!graph.edges) return undefined;
    if (this.edgeLookupFor !== graph.edges) {
      this.edgeLookupFor = graph.edges;
      this.edgeLookup = buildEdgeLookup(graph.edges);
    }
    return this.edgeLookup.get(roadEdgeKey(a, b));
  }

  /** Finds a road node inside the outer ring `[minR, maxR]` that is hidden from camera view and building LOS. */
  private pickHiddenOuterNode(
    city: CitySim,
    playerX: number,
    playerZ: number,
    minR: number,
    maxR: number,
    seed: number,
  ): number {
    const nodes = city.roadGraph.nodes;
    if (nodes.length === 0) return -1;
    const minSq = minR * minR;
    const maxSq = maxR * maxR;
    const { x, z } = this.bubbleCenter;
    const inRing = this.ring;
    // Every car that waits for a place this step asks about the same ring.
    if (inRing.of !== nodes || inRing.minR !== minR || inRing.maxR !== maxR || inRing.x !== x || inRing.z !== z) {
      if (inRing.nodes.length === nodes.length) inRing.nodes.fill(0);
      else inRing.nodes = new Uint8Array(nodes.length);
      [inRing.of, inRing.minR, inRing.maxR, inRing.x, inRing.z] = [nodes, minR, maxR, x, z];
    }
    const inIt = (n: RoadNode): boolean => {
      const d2 = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z);
      if (d2 < minSq || d2 > maxSq || !isTrafficNode(n) || (n.y ?? 0) >= 0.3) return false;
      for (const to of trafficWays(n)) if (!this.exits.leadsToClosed(n.id, to)) return true;
      return false;
    };
    const start = Math.abs(seed) % nodes.length;
    for (let k = 0; k < nodes.length; k++) {
      const at = (start + k * 7) % nodes.length;
      if (inRing.nodes[at] === 2) continue;
      const n = nodes[at];
      if (inRing.nodes[at] === 0) inRing.nodes[at] = inIt(n) ? 1 : 2;
      if (inRing.nodes[at] === 2) continue;
      let seen = this.nodeSeen.get(n.id);
      if (seen || !this.spotFree(n.x, n.z)) continue;
      if (seen === undefined) {
        seen = isSpotVisibleToPlayer(city, this.frustum, playerX, playerZ, n.x, n.z, this.losScratch);
        this.nodeSeen.set(n.id, seen);
      }
      if (!seen) return n.id;
    }
    return -1;
  }

  /** Relocates a traffic entity smoothly into a hidden outer-ring road lane. */
  private respawnInOuterRing(
    city: CitySim,
    route: RouteFollowerComponent,
    brain: TrafficBrainComponent,
    kin: KinematicBodyComponent,
    entityId: number,
    playerX: number,
    playerZ: number,
    minR: number,
    maxR: number,
    seed: number,
  ): boolean {
    const nodeId = this.pickHiddenOuterNode(city, playerX, playerZ, minR, maxR, seed);
    if (nodeId < 0) return false;
    const nodes = city.roadGraph.nodes;
    const node = nodes[nodeId];
    const ways = trafficWays(node);
    const open = ways.filter((n) => !this.exits.leadsToClosed(node.id, n));
    // Not onto a short link: the car would start in the middle of a junction.
    const streets = open.filter((n) => flatLength(nodes[n].x - node.x, nodes[n].z - node.z) >= START_STREET_M);
    const from = streets.length > 0 ? streets : open.length > 0 ? open : ways;
    const nextId = from[seed % from.length];
    const nextNode = nodes[nextId];
    if (!nextNode) return false;

    route.side = 0;
    route.changesLane = false;
    route.laneOffset = laneFor(this.getEdge(city.roadGraph, node.id, nextId), entityId, 4.2);
    const dx = nextNode.x - node.x;
    const dz = nextNode.z - node.z;
    const len = flatLength(dx, dz) || 1;
    const rx = -dz / len;
    const rz = dx / len;

    this.letGoOfPhysics(kin);

    const body = kin.body;
    body.position.x = node.x + rx * route.laneOffset;
    body.position.z = node.z + rz * route.laneOffset;
    body.position.y = (body.rideHeight ?? 0.65) + (city.groundHeightAt ? city.groundHeightAt(body.position.x, body.position.z, node.y ?? 0, CAR_CLIMB_M) : 0);
    body.headingRad = Math.atan2(-dx, -dz);
    vec3.set(body.velocity, 0, 0, 0);
    body.stunTimer = 0;
    kin.capturePrev();
    this.placed.push({ x: body.position.x, z: body.position.z });
    route.currentNodeId = node.id;
    route.targetNodeId = nextId;
    route.goOnTo(-1);
    route.prevNodeId = -1;
    brain.startOver();
    this.reservations.release(entityId);
    if (brain.archetypeId !== 'taxi' && !brain.archetypeId.includes('bus')) {
      brain.paintTint = pickTrafficPaintTint(seed + entityId * 7);
    }
    brain.plateCode = generateTrafficPlateCode(seed + entityId * 31);
    return true;
  }

  /** Gives back the wheels and springs a car had from a crash. */
  public letGoOfPhysics(kin: KinematicBodyComponent): void {
    if (!kin.pooledPhysics || !kin.vehicle) return;
    this.physicsPool.release(kin.vehicle);
    kin.vehicle = null;
    kin.pooledPhysics = false;
  }

  /** How far to the right a car keeps on the road it is on, m. */
  public laneOf(city: CitySim, id: number, route: Readonly<RouteFollowerComponent>): number {
    return laneFor(this.getEdge(city.roadGraph, route.currentNodeId, route.targetNodeId), id, 4.2, route.side);
  }

  /** What each way on from the junction ahead costs this car (see trafficRouting.ts). */
  private wayCosts(city: CitySim, id: number, route: Readonly<RouteFollowerComponent>, brain: Readonly<TrafficBrainComponent>, body: Readonly<AgentPhysicsBody>): WayCosts {
    const { profile } = brain;
    const graph = city.roadGraph;
    const car: TurningCar = {
      profile,
      radiusM: minTurnRadiusFor(body),
      halfWidth: body.halfWidth ?? 0.9,
      laneOn: (edge) => laneFor(edge, id, route.laneOffset, route.side),
    };
    const { railCost } = profile.routing;
    const turner = railCost > 0 ? { ...this.turner(city, id, route, profile, body, SWEEP_AIM_M), circleM: minTurnRadiusFor(body) } : null;
    return (to) => {
      if (this.exits.leadsToClosed(route.targetNodeId, to)) return Infinity;
      const turn = wayCost(car, graph.nodes, (a, b) => this.getEdge(graph, a, b), trafficWays, route.prevNodeId, route.currentNodeId, route.targetNodeId, to);
      const rails = turner && this.railsOf(city).touches(turner, route.currentNodeId, route.targetNodeId, to) ? railCost : 0;
      return this.trips.cost(brain, route.currentNodeId, route.targetNodeId, to, turn + rails);
    };
  }

  /** This car as its curve through a turn sees it, aiming `carrot` metres ahead. */
  private turner(city: CitySim, id: number, route: Readonly<RouteFollowerComponent>, { turning }: TrafficProfile, body: Readonly<AgentPhysicsBody>, carrot: number): CurveDriver {
    return {
      roadTo: (a, b) => {
        const road = this.getEdge(city.roadGraph, a, b);
        return { lane: this.laneInTurn(city, id, route, road, a, b), halfWidth: road?.halfWidth ?? 8 };
      },
      halfRoad: this.getEdge(city.roadGraph, route.currentNodeId, route.targetNodeId)?.halfWidth ?? 8,
      carrot,
      halfWidth: body.halfWidth ?? 0.9,
      halfLength: body.halfLength ?? 2.2,
      swingM: turning.swingM,
      radiusM: turning.swingM > 0 ? minTurnRadiusFor(body) : 0,
      spot: { x: body.position.x, z: body.position.z, circleM: minTurnRadiusFor(body) },
    };
  }

  /** The lane on the road from `a` to `b`, the one it is on, came by or turns into. */
  private laneInTurn(city: CitySim, id: number, route: Readonly<RouteFollowerComponent>, road: CityRoadEdge | undefined, a: number, b: number): number {
    // On the way over to another lane it is where it is.
    if (a === route.currentNodeId && b === route.targetNodeId) return route.laneOffset;
    const { nodes } = city.roadGraph;
    const side = a === route.targetNodeId ? sideAfter(nodes, route.currentNodeId, a, b, route.side) : route.side;
    return laneFor(road, id, route.laneOffset, side);
  }

  private railsOf(city: CitySim): RailSweep {
    if (this.railsFor !== city) {
      this.railsFor = city;
      this.rails = new RailSweep(city.roadGraph.nodes, city.spatialGrid);
    }
    return this.rails!;
  }

  /** Whether no car stands (or was just put) where another is about to be. */
  private spotFree(x: number, z: number): boolean {
    return !anyNear(this.obstacles, x, z) && !anyNear(this.placed, x, z);
  }

  /**
   * A car pushed past its turn into another road goes on along that one at once, and picks its way anew from there. Only
   * where that road ends at a closed gate does it turn round, back to the junction and the way it meant to take.
   */
  private takeRoadShovedOnto(city: CitySim, route: RouteFollowerComponent, edge: CityRoadEdge, body: Readonly<AgentPhysicsBody>): boolean {
    const graph = city.roadGraph;
    const { nodes } = graph;
    const { x, z } = body.position;
    if (distanceToEdge(nodes, edge, x, z) <= edge.halfWidth) return false;
    const meant = route.nextNodeId >= 0 ? this.getEdge(graph, route.targetNodeId, route.nextNodeId) : undefined;
    if (meant && distanceToEdge(nodes, meant, x, z) <= meant.halfWidth) return false;
    const y = body.position.y - (body.rideHeight ?? 0.65);
    for (const at of [nodes[route.targetNodeId], nodes[route.currentNodeId]]) {
      for (const to of trafficWays(at)) {
        if (to === route.currentNodeId || to === route.targetNodeId) continue;
        const road = this.getEdge(graph, at.id, to);
        // In the junction itself it may still be on its way round.
        const clearM = (approachOf(graph, to, at.id)?.mouthM ?? DEFAULT_STOP_M) + (body.halfLength ?? 2.2);
        if (!road || !isOnRoad(at, nodes[to], body, road.halfWidth) || flatLength(x - at.x, z - at.z) < clearM) continue;
        if (Math.abs(edgeHeightAt(nodes, road, x, z) - y) > LOST_LEVEL_M) continue;
        const isClosed = (way: number): boolean => this.exits.leadsToClosed(at.id, way);
        const back = isClosed(to) && road.oneWay === true && trafficWays(at).some((way) => !isClosed(way));
        [route.currentNodeId, route.targetNodeId] = back ? [to, at.id] : [at.id, to];
        route.prevNodeId = -1;
        route.goOnTo(back && trafficWays(at).includes(route.nextNodeId) && !isClosed(route.nextNodeId) ? route.nextNodeId : -1);
        return true;
      }
    }
    return false;
  }

  /** Sends a car that has lost its road (pushed off, or down beside a ramp) along one it can reach. Gives how long it has been lost. */
  private findBack(
    city: CitySim,
    route: RouteFollowerComponent,
    edge: CityRoadEdge | undefined,
    brain: TrafficBrainComponent,
    kin: KinematicBodyComponent,
    dt: number,
  ): number {
    const graph = city.roadGraph;
    if (!edge) return 0;
    if (this.takeRoadShovedOnto(city, route, edge, kin.body)) return brain.lostSec;
    const { position, rideHeight = 0.65, headingRad } = kin.body;
    const y = position.y - rideHeight;
    const lost =
      distanceToEdge(graph.nodes, edge, position.x, position.z) > edge.halfWidth + LOST_ASIDE_M ||
      Math.abs(edgeHeightAt(graph.nodes, edge, position.x, position.z) - y) > LOST_LEVEL_M;
    // It counts down rather than starting over: a car that keeps losing its road is lost.
    const before = brain.lostSec;
    brain.lostSec = Math.max(0, before + (lost ? dt : -dt));
    if (lost && Math.floor(before / LOST_REROUTE_SEC) !== Math.floor(brain.lostSec / LOST_REROUTE_SEC)) {
      const way = laneToJoin(graph, position.x, y, position.z, headingRad);
      if (way && (way.from !== route.currentNodeId || way.to !== route.targetNodeId)) {
        route.currentNodeId = way.from;
        route.targetNodeId = way.to;
        route.goOnTo(-1);
        route.prevNodeId = -1;
      }
    }
    return brain.lostSec;
  }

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
    entityId: number,
    player: { x: number; z: number },
    seed: number,
  ): boolean {
    if (this.exits.byNode.size < 2) return false;
    const out = this.exits.byNode.get(brain.leavesBy >= 0 ? brain.leavesBy : route.targetNodeId);
    if (!out || flatLength(kin.body.position.x - player.x, kin.body.position.z - player.z) < STREET_RULES.exits.unseenM) return false;
    if (isSpotVisibleToPlayer(city, this.frustum, player.x, player.z, kin.body.position.x, kin.body.position.z, this.losScratch)) {
      return false;
    }
    const back = reentryExit(this.exits.waysIn, out.node, player.x, player.z, REENTER_UNSEEN_M, seed);
    if (!back || !this.spotFree(back.x, back.z)) return false;
    if (isSpotVisibleToPlayer(city, this.frustum, player.x, player.z, back.x, back.z, this.losScratch)) return false;
    this.letGoOfPhysics(kin);
    // In the right-hand lane at the edge, facing into town.
    const inX = -back.dirX;
    const inZ = -back.dirZ;
    const body = kin.body;
    route.laneOffset = laneFor(this.getEdge(city.roadGraph, back.node, back.inner), entityId, route.laneOffset, route.side);
    body.position.x = back.x - inZ * route.laneOffset;
    body.position.z = back.z + inX * route.laneOffset;
    const backY = city.roadGraph.nodes[back.node]?.y ?? 0;
    body.position.y = (body.rideHeight ?? 0.65) + (city.groundHeightAt ? city.groundHeightAt(body.position.x, body.position.z, backY, CAR_CLIMB_M) : 0);
    body.headingRad = Math.atan2(-inX, -inZ);
    vec3.set(body.velocity, 0, 0, 0);
    kin.capturePrev();
    this.placed.push({ x: body.position.x, z: body.position.z });
    route.currentNodeId = back.node;
    route.targetNodeId = back.inner;
    route.goOnTo(-1);
    route.prevNodeId = -1;
    brain.startOver();
    return true;
  }

  /** Drives on past the end of a one-way road out of town, through the gate, until nobody sees it or it is far enough out to go. */
  private driveOnOut(city: CitySim, id: number, route: RouteFollowerComponent, brain: TrafficBrainComponent, kin: KinematicBodyComponent, steer: SteeringComponent, player: Readonly<TrafficObstacle>, seed: number, dt: number): void {
    const exit = this.exits.byNode.get(brain.leavesBy);
    if (!exit) {
      brain.leavesBy = -1;
      return;
    }
    if (this.driveOutOfTown(city, route, brain, kin, id, player, seed)) return;
    const { position } = kin.body;
    const { gateMs } = STREET_RULES.exits;
    const { dirX, dirZ } = exit;
    const outsideM = (position.x - exit.edgeX) * dirX + (position.z - exit.edgeZ) * dirZ;
    // From the end of the road on there is no ground for a car's own physics, only the road as it is drawn.
    this.letGoOfPhysics(kin);
    const raisedM = city.roadGraph.nodes[exit.node].y ?? 0;
    const outM = raisedM > 0.5 ? STREET_RULES.exits.raisedOutM : STREET_RULES.exits.outM;
    const raised = raisedM > 0.5 ? city.bake.elevatedEdgeExits.find((e) => e.node === exit.node) : undefined;
    const roadY = (raised ? exitHeightAt(raised, outsideM) : raisedM) + (kin.body.rideHeight ?? DEFAULT_RIDE_M);
    const climbM = (ONTO_ROAD_MS + Math.hypot(kin.body.velocity.x, kin.body.velocity.z) * (raised?.down ?? 0)) * dt;
    position.y += clamp(roadY - position.y, -climbM, climbM);
    if (outsideM > outM) {
      const ring = effectiveBubbleConfig(city.halfExtent, this.bubbleConfig);
      if (this.respawnInOuterRing(city, route, brain, kin, id, player.x, player.z, ring.innerRadiusM * 0.85, ring.outerSpawnRadiusM, seed)) return;
    }
    const self = this.obstacleOf.get(id);
    const wishMs = outsideM > outM ? 0 : outsideM < GATE_CLEAR_M ? Math.min(gateMs, brain.cruiseSpeed) : brain.cruiseSpeed;
    const ms = self ? followSpeedLimit(self, [...this.obstacles, player], wishMs, brain.profile.gap) : wishMs;
    const aimM = outsideM + OUT_AIM_M;
    steer.seek(exit.edgeX + dirX * aimM - dirZ * route.laneOffset, exit.edgeZ + dirZ * aimM + dirX * route.laneOffset, ms, 2.6, brain.profile.turning.cornerAccel);
  }

  /**
   * How far right of its lane a car can get out of the way of one coming head
   * on: the widest shift whose way there is clear of people, cars and
   * anything solid, or 0 to brake in the lane.
   */
  private dodgeShift(
    city: CitySim,
    self: Readonly<TrafficObstacle>,
    halfCar: number,
    dirX: number,
    dirZ: number,
    from: number,
    laneOffset: number,
    halfWidth: number,
    toEndM: number,
  ): number {
    const rightX = -dirZ;
    const rightZ = dirX;
    const half = halfCar;
    const reach = Math.min(DODGE_CLEAR_M, toEndM);
    // Beside the lane at `side`, `ahead` metres on: is it in the band from here to the new line?
    const inBand = (x: number, z: number, to: number, room: number, back: number): boolean => {
      const dx = x - self.x;
      const dz = z - self.z;
      const ahead = dx * dirX + dz * dirZ;
      if (ahead < -back || ahead > reach + 4) return false;
      const side = dx * rightX + dz * rightZ + from;
      return side > from + half * 0.5 && side < to + half + room;
    };
    for (const part of DODGE_SHIFTS) {
      const shift = Math.min(YIELD_MAX_SHIFT_M * part, halfWidth + YIELD_CURB_EXTRA_M - laneOffset);
      const to = laneOffset + shift;
      if (shift <= 0.25) return 0;
      if (this.pedPositions.some((p) => Math.abs(p.y - (self.y ?? 0)) < 2.5 && inBand(p.x, p.z, to, DODGE_PEOPLE_M, 4))) continue;
      if (this.obstacles.some((o) => o !== self && Math.abs((o.y ?? 0) - (self.y ?? 0)) < 2.5 && inBand(o.x, o.z, to, DODGE_CARS_M, 8))) continue;
      let clear = true;
      for (let ahead = 6; clear && ahead <= reach; ahead += 3) {
        const side = to - from;
        clear = isSpotClear(city, self.x + dirX * ahead + rightX * side, self.y ?? 0, self.z + dirZ * ahead + rightZ * side, half + 0.3, this.losScratch);
      }
      if (clear) return shift;
    }
    return 0;
  }

  /** The cars that stand within reach of a driver, the player's among them. */
  private standingNear(self: Readonly<TrafficObstacle>, player: Readonly<CarFootprint>, reachM = STANDING_NEAR_M): CarFootprint[] {
    const near: CarFootprint[] = [player as CarFootprint];
    for (const o of this.obstacles) {
      if (o === self || (o.speedMs ?? 0) > STANDING_MS || flatLength(o.x - self.x, o.z - self.z) > reachM) continue;
      near.push({ x: o.x, y: o.y ?? 0, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2 });
    }
    return near;
  }

  /** Who went out last to the left of the player's standing car, and which way they were going. */
  private pullingOut: { id: number; dirX: number; dirZ: number } | null = null;

  /** For how long the player's car has been standing, s. */
  private playerStoodSec = 0;

  /**
   * The way past the player's standing car for a driver who still drives up to it: how far right of the road's middle,
   * and in how many seconds they are beside it. Null while none is free, or there is somebody in between.
   */
  private wayPastAhead(me: DriverOnRoad, player: Readonly<CarFootprint>, self: Readonly<TrafficObstacle>, farM: number, speedMs: number, outM: number, roomM: number, mayPullOut: boolean, swerve: TrafficProfile['swerve']): { lateral: number; inSec: number } | null {
    const next = standingAhead(self, me.dirX, me.dirZ, farM, this.obstacles);
    if (next) return null;
    const inSec = farM / Math.max(speedMs, STANDING_MS);
    const others = this.obstacles.filter((o) => o !== self);
    const later = { ...swerve, durationSec: swerve.durationSec + inSec };
    const ways = rightsOf(me, player, swerve).filter((to) => to - me.lane < IN_LANE_M || roadFree(me, player, to, roomM, others, later));
    if (mayPullOut) ways.push(...leftsOf(me, player, outM, swerve).filter((to) => roadFree(me, player, to, roomM, others, later)));
    const driveM = farM + PASS_AIM_M * 3;
    const way = ways.length > 0 ? planPass(me, ways, this.standingNear(self, player, driveM), 0, driveM) : null;
    return way && { lateral: way.lateral, inSec };
  }

  /** Whether nobody who comes the other way is on the way round the player's car already. */
  private mayPullOut(world: ECSWorld, id: number, ux: number, uz: number): boolean {
    const out = this.pullingOut;
    if (!out || out.id === id || out.dirX * ux + out.dirZ * uz > 0) return true;
    const other = world.getComponent(out.id, TrafficBrainComponent);
    return !other || other.swerveTimer <= 0;
  }

  /** How far a driver can back, up to `backM`: 0 with anybody on foot near, or a car behind. */
  private roomBehind(self: Readonly<CarFootprint>, backM: number): number {
    const reach = backM + self.halfLength + 1;
    if (this.pedPositions.some((p) => flatLength(p.x - self.x, p.z - self.z) < reach)) return 0;
    const cars = this.obstacles.filter((o) => flatLength(o.x - self.x, o.z - self.z) < STANDING_NEAR_M).map((o) => ({ x: o.x, y: o.y ?? 0, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2 }));
    let room = backM;
    while (room > 0 && !freeBehind(self, room, cars)) room -= 1;
    return Math.max(0, room);
  }

  /** Whether a driver can go round whatever stands in its lane, the player included, and be back before the junction. */
  private canGoRound(self: Readonly<TrafficObstacle>, ux: number, uz: number, player: PlayerVehicleComponent['vehicle'], toStop: number, reach: number, swerve: TrafficProfile['swerve']): boolean {
    const { x, y, z } = player.position;
    const me = this.passPlayer;
    Object.assign(me, { x, y, z, speedMs: flatLength(player.velocity.x, player.velocity.z), halfLength: player.config.halfLength });
    this.passOthers.length = 0;
    for (const o of this.obstacles) if (o !== self) this.passOthers.push(o);
    this.passOthers.push(me);
    const blocker = standingAhead(self, ux, uz, reach, this.passOthers);
    return blocker !== null && canPass({ x: self.x, z: self.z, halfLength: self.halfLength ?? 2.2 }, ux, uz, blocker.along, blocker.halfLength, toStop, swerve, this.passOthers);
  }

  private readonly passOthers: TrafficObstacle[] = [];
  private readonly passPlayer: TrafficObstacle = { x: 0, z: 0, headingRad: 0 };

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    const players = world.query(PlayerVehicleComponent);
    if (!cityRes || players.length === 0) return;

    const { city } = cityRes;
    const { rules } = this;
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const nodes = city.roadGraph.nodes;
    if (nodes.length === 0) return;
    this.reservations.prune(ctx.elapsedTime);
    this.tick++;

    // Those that park come last, over the usual number: one that has driven off leaves again once nobody sees it.
    const agents: number[] = [];
    const curbside: number[] = [];
    for (const id of world.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent, SteeringComponent, ActiveComponent)) {
      (world.hasComponent(id, ParkedCarComponent) ? curbside : agents).push(id);
    }
    const poolSize = agents.length;
    agents.push(...curbside);

    const missionRes = world.getResource(MissionResource);
    const useSpatialBubble = Boolean(city.halfExtent && city.halfExtent > 0 && nodes.length >= 12);
    const ring = effectiveBubbleConfig(city.halfExtent || 1000, this.bubbleConfig);
    computeTrafficBubbleCenter(
      player.position.x,
      player.position.z,
      player.velocity.x,
      player.velocity.z,
      this.bubbleCenter,
      ring.velocityBiasMaxM,
    );

    const cleared = missionRes?.manager.eventRunning && noTraffic(missionRes.manager.getCurrentMission());
    const density = cleared ? 0 : this.density;
    let activeQuota = Math.round(poolSize * clamp(density, 0, 1));
    if (useSpatialBubble) {
      if (density <= 0.001) {
        activeQuota = 0;
      } else {
        const zoneFactor = computeZoneDensityFactor(nodes, this.bubbleCenter.x, this.bubbleCenter.z);
        const curMission = missionRes?.manager.state === 'active' ? missionRes.manager.getCurrentMission() : null;
        const raceThinning = curMission
          ? computeRaceRouteThinning(curMission.kind, curMission.checkpoints, this.bubbleCenter.x, this.bubbleCenter.z)
          : 1.0;
        activeQuota = computeDynamicTrafficQuota({
          poolSize,
          baseDensity: density,
          zoneDensityFactor: zoneFactor,
          fullness: movingFullness(this.timeOfDay, this.difficulty),
          frameBudgetScale: this.frameBudgetScale,
          raceThinningFactor: raceThinning,
        });
      }
    }

    this.placed.length = 0;
    this.nodeSeen.clear();
    this.ring.of = null;
    const { x: px, z: pz } = player.position;
    this.exits.begin(city, (e) => !STREET_RULES.exits.gate && (flatLength(e.x - px, e.z - pz) < STREET_RULES.exits.unseenM || isSpotVisibleToPlayer(city, this.frustum, px, pz, e.x, e.z, this.losScratch)));
    this.trips.begin(city, this.exits, player.position);
    const canRecycleOuterBubble = useSpatialBubble && (this.frustum !== null || (city.bake?.edgeExits?.length ?? 0) < 2);
    let innerTraffic = 0;
    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      const act = world.requireComponent(id, ActiveComponent);
      const wasActive = act.active;
      if (world.getComponent(id, ParkedCarComponent)?.parked) continue;
      const brain = world.requireComponent(id, TrafficBrainComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const wantsActive = i < Math.min(activeQuota, poolSize);
      // Never pop out an active car that is close to or visible to the player.
      let shouldBeActive = wantsActive;
      if (!wantsActive && wasActive && useSpatialBubble) {
        const dist = flatLength(kin.body.position.x - this.bubbleCenter.x, kin.body.position.z - this.bubbleCenter.z);
        const visible = isSpotVisibleToPlayer(
          city,
          this.frustum,
          player.position.x,
          player.position.z,
          kin.body.position.x,
          kin.body.position.z,
          this.losScratch,
        );
        if (visible || dist < ring.innerRadiusM * 1.1) {
          shouldBeActive = true;
        }
      }
      act.active = shouldBeActive;

      if (!shouldBeActive) {
        this.letGoOfPhysics(kin);
        continue;
      }

      if (canRecycleOuterBubble && !wasActive) {
        const route = world.requireComponent(id, RouteFollowerComponent);
        const seed = i * 29 + Math.floor(ctx.elapsedTime * 11);
        // With nowhere out of sight to come in from, it waits for another step.
        act.active = this.respawnInOuterRing(
          city,
          route,
          brain,
          kin,
          id,
          player.position.x,
          player.position.z,
          ring.innerRadiusM * 0.85,
          ring.outerSpawnRadiusM,
          seed,
        );
      }
    }

    collectObstacles(world, this.obstacles, this.obstacleOf, this.obstaclePool);
    this.playerStoodSec = flatLength(player.velocity.x, player.velocity.z) < STANDING_MS ? this.playerStoodSec + ctx.dt : 0;
    const impacts = world.events.read(AgentImpactEvent);
    const honks = world.events.read(HonkEvent);
    const playerHonked = honks.some((h) => h.entity === -1);
    collectCrossers(world, ctx.dt, this.crossers);
    const pedIds = world.query(PedestrianBrainComponent);
    let people = 0;
    for (const id of pedIds) {
      if (!isAbout(world, id)) continue;
      const pPos = world.requireComponent(id, PedestrianBrainComponent).position;
      const p = (this.pedPositions[people++] ??= { x: 0, y: 0, z: 0 });
      p.x = pPos.x;
      p.y = pPos.y;
      p.z = pPos.z;
    }
    this.pedPositions.length = people;
    const playerFwd = quat.getForward(vec3.create(), player.rotation);
    const playerFootprint: CarFootprint = {
      x: player.position.x,
      y: player.position.y,
      z: player.position.z,
      headingRad: Math.atan2(-playerFwd.x, -playerFwd.z),
      halfWidth: player.config.halfWidth,
      halfLength: player.config.halfLength,
    };

    const playerInLane = { ...playerFootprint, speedMs: flatLength(player.velocity.x, player.velocity.z) };
    const playerSeen: PlayerSeen = {
      ...player.position,
      velX: player.velocity.x,
      velZ: player.velocity.z,
      fwdX: playerFwd.x,
      fwdZ: playerFwd.z,
      halfWidth: player.config.halfWidth,
      halfLength: player.config.halfLength,
    };
    const around = { city, people: this.pedPositions, cars: this.obstacles };
    const { makeWay } = difficultyLevel(this.difficulty);
    const demand = world.getResource(SignalDemandResource)?.demand;

    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;

      const brain = world.requireComponent(id, TrafficBrainComponent);
      const { profile } = brain;
      const route = world.requireComponent(id, RouteFollowerComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body } = kin;
      const steer = world.requireComponent(id, SteeringComponent);

      const distToBubble = flatLength(body.position.x - this.bubbleCenter.x, body.position.z - this.bubbleCenter.z);
      brain.inInnerRing = distToBubble <= ring.innerRadiusM;
      if (brain.inInnerRing) innerTraffic++;

      const hitByPlayer = hasImpact(impacts, id);
      brain.sinceThoughtSec += ctx.dt;
      const toPlayerM = flatLength(body.position.x - player.position.x, body.position.z - player.position.z);
      // One who brakes minds every meter: a moment late, and it could no longer stop at its light.
      const brakes = flatLength(body.velocity.x, body.velocity.z) > steer.targetSpeed + BRAKES_MS;
      const atOnce = brain.thinksAtOnce || brakes || distToBubble > ring.outerDespawnRadiusM || hitByPlayer || (playerHonked && toPlayerM < STREET_RULES.horn.heardM);
      if (!atOnce && !thinksNow(STREET_RULES.think, toPlayerM, this.tick, i)) continue;
      brain.thinksAtOnce = false;
      const dt = brain.sinceThoughtSec;
      brain.sinceThoughtSec = 0;

      // Collision-driven rigid-body physics promotion & bounded pool recycling.
      if (hitByPlayer) {
        brain.physicsCooldownSec = 6.0;
        if (!kin.vehicle) {
          const spec = findVehicleSpec(brain.archetypeId);
          if (spec) {
            const v = this.physicsPool.acquire(
              spec,
              body.position.x,
              body.position.y,
              body.position.z,
              body.headingRad,
              body.velocity.x,
              body.velocity.z,
            );
            if (v) {
              kin.vehicle = v;
              kin.pooledPhysics = true;
              kin.syncedX = body.position.x;
              kin.syncedZ = body.position.z;
              kin.syncedHeadingRad = body.headingRad;
            }
          }
        }
      } else if (kin.pooledPhysics && kin.vehicle) {
        brain.physicsCooldownSec = Math.max(0, brain.physicsCooldownSec - dt);
        const speed = flatLength(body.velocity.x, body.velocity.z);
        if (brain.physicsCooldownSec <= 0 && (!brain.inInnerRing || (speed < 12 && body.stunTimer <= 0))) {
          this.physicsPool.release(kin.vehicle);
          kin.vehicle = null;
          kin.pooledPhysics = false;
        }
      }

      if (world.getComponent(id, ParkedCarComponent)?.parked) continue;

      // Outer ring despawn/recycle with >50 m hysteresis + frustum & building LOS occlusion check.
      if (canRecycleOuterBubble && !hitByPlayer && distToBubble > ring.outerDespawnRadiusM) {
        const visible = isSpotVisibleToPlayer(
          city,
          this.frustum,
          player.position.x,
          player.position.z,
          body.position.x,
          body.position.z,
          this.losScratch,
        );
        if (!visible || distToBubble > ring.outerDespawnRadiusM * 1.8) {
          const seed = i * 37 + Math.floor(ctx.elapsedTime * 17);
          if (
            this.respawnInOuterRing(
              city,
              route,
              brain,
              kin,
              id,
              player.position.x,
              player.position.z,
              ring.innerRadiusM * 0.85,
              ring.outerSpawnRadiusM,
              seed,
            )
          ) {
            continue;
          }
        }
      }

      if (brain.leavesBy >= 0) {
        this.driveOnOut(city, id, route, brain, kin, steer, playerInLane, i + Math.floor(ctx.elapsedTime * 3), dt);
        continue;
      }

      let edge = this.getEdge(city.roadGraph, route.currentNodeId, route.targetNodeId);
      if (this.findBack(city, route, edge, brain, kin, dt) >= LOST_GIVE_UP_SEC) {
        const { x, z } = body.position;
        const seen = isSpotVisibleToPlayer(city, this.frustum, player.position.x, player.position.z, x, z, this.losScratch);
        const seed = i * 41 + Math.floor(ctx.elapsedTime * 13);
        if (!seen && this.respawnInOuterRing(city, route, brain, kin, id, player.position.x, player.position.z, ring.innerRadiusM * 0.85, ring.outerSpawnRadiusM, seed)) continue;
      }

      const facingBack = nodes[route.targetNodeId];
      if (facingBack && shouldTurnAbout(city.roadGraph, edge, route.currentNodeId, route.targetNodeId, trafficWays(facingBack), body.position, body.headingRad)) turnAbout(route);

      this.trips.keep(id, brain, route);
      let curNode = nodes[route.currentNodeId];
      let tgtNode = nodes[route.targetNodeId];
      if (!curNode || !tgtNode) continue;

      if (!edge || (edge.a !== tgtNode.id && edge.b !== tgtNode.id) || (edge.a !== curNode.id && edge.b !== curNode.id)) edge = this.getEdge(city.roadGraph, curNode.id, tgtNode.id);
      LaneChooser.keep(route, edge, id, flatLength(body.velocity.x, body.velocity.z) * dt);

      let segDx = tgtNode.x - curNode.x;
      let segDz = tgtNode.z - curNode.z;
      let segLen = flatLength(segDx, segDz) || 1;
      let segUx = segDx / segLen;
      let segUz = segDz / segLen;
      // Right-hand lane perpendicular vector
      let rightX = -segUz;
      let rightZ = segUx;

      const laneTgtX = tgtNode.x + rightX * route.laneOffset;
      const laneTgtZ = tgtNode.z + rightZ * route.laneOffset;

      const distToNode = flatLength(laneTgtX - body.position.x, laneTgtZ - body.position.z);
      const turnSeed = i + Math.floor(ctx.elapsedTime * 3 + route.targetNodeId);
      const nextNode = route.nextNodeId >= 0 ? nodes[route.nextNodeId] : undefined;
      const enteringDeck = (tgtNode.y ?? 0) > 0.3 || (nextNode?.y ?? 0) > 0.3;
      const switchDist = enteringDeck
        ? Math.min(7.5, Math.max(5.5, (edge?.halfWidth ?? 8) * 0.65))
        : Math.min(10.5, Math.max(6.5, (edge?.halfWidth ?? 8) * 0.85));
      // A road out of town: drive out (unseen) and come back in at another, instead of turning round.
      // There, or past it on the road's own ground: one that went round something may never come near its lane point.
      const past = (body.position.x - tgtNode.x) * segUx + (body.position.z - tgtNode.z) * segUz;
      const aside = Math.abs((body.position.x - tgtNode.x) * rightX + (body.position.z - tgtNode.z) * rightZ);
      const reached = distToNode < switchDist || (past > 0 && past < PASSED_REACH_M && aside < (edge?.halfWidth ?? 8) + 2);
      const turnedIn = nextNode !== undefined && isOnRoad(tgtNode, nextNode, body, this.getEdge(city.roadGraph, tgtNode.id, nextNode.id)?.halfWidth ?? 8);
      if (reached && tgtNode.neighbors.length === 1) {
        if (this.driveOutOfTown(city, route, brain, kin, id, player.position, turnSeed)) continue;
        if (tgtNode.trafficOut?.length === 0 && this.exits.byNode.has(tgtNode.id)) {
          if (STREET_RULES.exits.gate && this.exits.byNode.size > 1) {
            brain.leavesBy = tgtNode.id;
            this.driveOnOut(city, id, route, brain, kin, steer, playerInLane, turnSeed, dt);
            continue;
          }
          // One-way out of town: it waits at the closed gate until nobody sees it leave.
          steer.stop();
          continue;
        }
      }
      const speedNow = flatLength(body.velocity.x, body.velocity.z);
      if ((reached || turnedIn) && tgtNode.neighbors.length > 0 && !(rules.stopsAtRed && waitsAtJunction(city.roadGraph, curNode.id, tgtNode.id, body.position, speedNow, ctx.elapsedTime))) {
        advanceRouteStreamed(route, nodes, turnSeed, player.position.x, player.position.z, city.halfExtent, this.wayCosts(city, id, route, brain, body), brain.trip >= 0);
        curNode = nodes[route.currentNodeId];
        tgtNode = nodes[route.targetNodeId];
        if (!curNode || !tgtNode) continue;
        edge = this.getEdge(city.roadGraph, curNode.id, tgtNode.id);
        LaneChooser.keep(route, edge, id, 0);
        segDx = tgtNode.x - curNode.x;
        segDz = tgtNode.z - curNode.z;
        segLen = flatLength(segDx, segDz) || 1;
        segUx = segDx / segLen;
        segUz = segDz / segLen;
        rightX = -segUz;
        rightZ = segUx;
      }

      // Missed the on-ramp and ended up on the street beside it: take another road from there instead.
      if (Math.max(curNode.y ?? 0, tgtNode.y ?? 0) > DECK_MIN_Y_M && (curNode.y ?? 0) <= DECK_MIN_Y_M) {
        const t = clamp(((body.position.x - curNode.x) * segUx + (body.position.z - curNode.z) * segUz) / segLen, 0, 1);
        if (body.position.y < (tgtNode.y ?? 0) * t - MISSED_RAMP_M) {
          const other = trafficWays(curNode).find((n) => n !== tgtNode.id && (nodes[n]?.y ?? 0) <= DECK_MIN_Y_M);
          if (other !== undefined) {
            route.targetNodeId = other;
            route.goOnTo(-1);
            route.prevNodeId = -1;
            continue;
          }
        }
      }

      // The road it meant to take has been closed since: think again, while there is time.
      if (route.nextNodeId >= 0 && distToNode > RETHINK_M && this.exits.leadsToClosed(tgtNode.id, route.nextNodeId) && !this.exits.leadsToClosed(curNode.id, tgtNode.id)) route.goOnTo(-1);

      // Red lights, intersection box-clearance guard, right-of-way yields, edge speed limit, then cars ahead.
      const distToCentre = (tgtNode.x - body.position.x) * segUx + (tgtNode.z - body.position.z) * segUz;
      // The junction this road leads up to, maybe past a bend or two.
      const approach = approachOf(city.roadGraph, curNode.id, tgtNode.id);
      const segNode = approach?.node ?? tgtNode;
      const sx = approach?.dirX ?? segUx;
      const sz = approach?.dirZ ?? segUz;
      const stopM = approach?.stopM ?? DEFAULT_STOP_M;
      const toJunction = distToCentre + (approach?.beyondM ?? 0);
      const axis = approach?.axis ?? travelAxis(sx, sz, segNode.axisRad);
      const road = approach?.from ?? (segNode.signals ? curNode.id : axis);
      const light = lightFor(rules, segNode, road, ctx.elapsedTime);
      if (rules.stopsAtRed && segNode.signals && typeof road === 'number') demand?.near(segNode.signals, approachKey(road, segNode.id), toJunction - stopM, flatLength(body.velocity.x, body.velocity.z));
      // Someone whose mind is elsewhere stands a little longer when it turns green.
      if (light !== 'green') brain.greenSec = brain.mood.startsLateSec;
      else brain.greenSec = Math.max(0, brain.greenSec - dt);
      const selfObs = this.obstacleOf.get(id)!;
      if (rules.keepsLane) this.lanes.choose(city.roadGraph, { id, route, edge, self: selfObs, dirX: segUx, dirZ: segUz, toStopM: toJunction - stopM, isLong: profile.turning.swingM > 0 }, this.obstacles, playerInLane, {
        road: (a, b) => this.getEdge(city.roadGraph, a, b),
        from: (at) => trafficWays(nodes[at]),
        pick: (from, at, fits) => {
          const there = at === route.targetNodeId ? route : Object.assign(new RouteFollowerComponent(from, at, route.laneOffset), { side: route.side, prevNodeId: from === route.targetNodeId ? route.currentNodeId : -1 });
          const costs = this.wayCosts(city, id, there, brain, body);
          const open = trafficWays(nodes[at]).filter((n) => n !== from && costs(n) < Infinity);
          const ways = (there === route ? open : gentleWays(nodes, from, nodes[at], open)).filter(fits);
          return ways.length > 0 ? pickNextNode(ways, from, turnSeed, costs) : -1;
        },
      });
      const postedCruise = edgeSpeedLimit(edge, brain.cruiseSpeed, profile.speed.fastRoadFactor);
      const trafficLimit = followSpeedLimit(selfObs, this.obstacles, postedCruise, profile.gap);
      if (brain.gridlockClearTimer > 0) brain.gridlockClearTimer = Math.max(0, brain.gridlockClearTimer - dt);
      const clearLimit =
        !rules.keepsJunctionsClear || brain.gridlockClearTimer > 0
          ? postedCruise
          : intersectionClearanceSpeedLimit(
              selfObs,
              segNode,
              sx,
              sz,
              toJunction,
              this.obstacles,
              postedCruise,
              route.laneOffset,
              stopM,
            );
      // Per-lane intersection occupancy reservation ticket (TTL-bounded so deadlocks never persist).
      let reservationHold = false;
      const plan = segNode.signals;
      const together = plan ? plan.phaseOf[approachKey(Number(road), segNode.id)] : axis;
      // On a road between two crossings that work as one nobody asks: it has to be clear anyway.
      if (rules.keepsJunctionsClear && segNode.neighbors.length >= 3 && together !== undefined) {
        if (toJunction > 26 || toJunction < -6) {
          this.reservations.release(id, segNode.id);
        } else if (light !== 'red' && brain.gridlockClearTimer <= 0) {
          const laneKey = Math.round(route.laneOffset * 10);
          const ok = this.reservations.reserve(segNode.id, id, together, laneKey, ctx.elapsedTime);
          if (!ok && toJunction > 8) reservationHold = true;
        }
      }
      const yieldLimit = rightOfWaySpeedLimit(selfObs, segNode, givingWay(rules, approach, segNode, edge), toJunction, this.obstacles, postedCruise, stopM);
      let desiredSpeed = Math.min(signalSpeedLimit(light, toJunction, postedCruise, stopM, speedNow), trafficLimit, clearLimit, yieldLimit);
      if (reservationHold || (brain.greenSec > 0 && speedNow < STANDING_AT_LIGHT_MS)) {
        desiredSpeed = Math.min(desiredSpeed, signalSpeedLimit('red', toJunction, postedCruise, stopM));
      }
      // A long vehicle needs the other half of a two-way road to come out of a right turn: whoever comes there goes first.
      const into = rules.givesWay && profile.turning.swingM > 0 && toJunction > stopM && brain.gridlockClearTimer <= 0 && route.nextNodeId >= 0 ? nodes[route.nextNodeId] : undefined;
      if (into && laneForTurn(curNode, tgtNode, into) === 1 && !this.getEdge(city.roadGraph, tgtNode.id, into.id)?.oneWay && isMetComingOut(tgtNode, into, selfObs, this.obstacles)) {
        desiredSpeed = Math.min(desiredSpeed, signalSpeedLimit('red', toJunction, postedCruise, stopM, speedNow));
      }
      // Brake in time for the turn ahead, and for people crossing.
      const halfRoad = edge?.halfWidth ?? 8;
      const peopleLimit = rules.brakesForPeople ? crossersSpeedLimit(nodes, route, curNode, tgtNode, distToCentre, selfObs, body, steer, this.crossers, postedCruise) : postedCruise;
      desiredSpeed = Math.min(
        desiredSpeed,
        turnSpeedLimit(nodes, route, curNode, tgtNode, distToCentre, halfRoad, body.headingRad, profile.turning),
        peopleLimit,
      );
      // Hold short of the drawbridge while it is up or about to go up.
      const bridgeLimit = rules.stopsForDrawbridge ? drawbridgeSpeedLimit(city, curNode, tgtNode, body.position.x, postedCruise, ctx.elapsedTime) : null;
      const waitingForBridge = bridgeLimit !== null;
      if (bridgeLimit !== null) desiredSpeed = Math.min(desiredSpeed, bridgeLimit);

      // Held up by traffic on a green light: worth a honk if it lasts (not at a red or the bridge).
      let blockedBy: BlockReason = null;
      if (
        !waitingForBridge &&
        light === 'green' &&
        Math.min(trafficLimit, clearLimit) < postedCruise * 0.22 &&
        desiredSpeed <= Math.min(trafficLimit, clearLimit) + 0.1
      ) {
        blockedBy = 'traffic';
      }

      // Immediate warning honk if the player is charging straight at this car head-on.
      if (detectOncomingThreat(selfObs, player.position, player.velocity, playerFwd)) {
        blockedBy = 'oncoming';
      }

      // Yield only if the player is actually inside this car's forward lane corridor (not parked/passing beside it).
      const pdx = player.position.x - body.position.x;
      const pdz = player.position.z - body.position.z;
      const pdy = player.position.y - body.position.y;
      // Not up on a deck, nor where the other lane is too narrow.
      const onElevated = (curNode.y ?? 0) > 0.3 || (tgtNode.y ?? 0) > 0.3;
      const mayGoRound = !onElevated && (edge === undefined || edge.halfWidth >= 6.5);
      // No further over than the middle of the other half, which is nearer on a narrow street.
      const overM = Math.min(profile.swerve.offsetM, route.laneOffset + (edge?.halfWidth ?? Infinity) / 2);
      let playerBlocking = false;
      let playerWaits = false;
      const halvesM = (body.halfLength ?? body.radius * 1.15) + player.config.halfLength;
      const roomToPass = ROOM_TO_PASS_M + halvesM;
      const lookM = Math.max(14, roomToPass + 3);
      if (flatLength(pdx, pdz) < lookM + 1) {
        const alongP = blockedAhead(
          {
            x: body.position.x,
            y: body.position.y,
            z: body.position.z,
            headingRad: body.headingRad,
            halfWidth: body.halfWidth ?? body.radius * 0.56,
            halfLength: body.halfLength ?? body.radius * 1.15,
          },
          playerFootprint,
          lookM,
        );
        if (alongP !== null) {
          playerBlocking = true;
          // One who only waits at the light, or in the queue for it, holds nobody up.
          const playerToStop = toJunction - stopM - (pdx * sx + pdz * sz);
          const waits = waitsItsTurn(player.position.x, player.position.z, player.position.y, sx, sz, playerToStop, light, this.obstacles);
          playerWaits = waits;
          const parked = !waits && mayGoRound && Math.abs(pdy) < SAME_LEVEL_M && flatLength(player.velocity.x, player.velocity.z) < STANDING_MS;
          if (blockedBy !== 'oncoming') blockedBy = waits ? null : alongP < (parked ? roomToPass + 2 : 10) ? 'player' : blockedBy;
          // Behind someone who is not about to drive off, it leaves itself the room to steer round them. One that is getting out of the way must keep rolling to do it.
          if (!brain.dodging || brain.yieldOffset <= 0) desiredSpeed = Math.min(desiredSpeed, alongP < (parked ? roomToPass : halvesM + profile.gap.playerM) ? 0 : postedCruise * 0.35);
        }
      }

      if (brain.noseShut && !playerWaits && blockedBy !== 'oncoming') blockedBy = 'player';

      // Anti-gridlock recovery: if stuck dead at a green light, temporarily drain the junction box.
      if (!waitingForBridge && light === 'green' && speedNow < 0.8 && !playerBlocking && brain.yieldTimer <= 0) {
        brain.gridlockSec += dt;
        if (brain.gridlockSec >= GRIDLOCK_TIMEOUT_SEC) {
          brain.gridlockSec = 0;
          brain.gridlockClearTimer = GRIDLOCK_CLEAR_SEC;
        }
      } else {
        brain.gridlockSec = 0;
      }

      // Crossroad fast-approach yield: brake short before the stop line or clear briskly if already committed.
      const crossYield = detectCrossroadYield(selfObs, segNode, toJunction, player.position, player.velocity, stopM);
      if (crossYield === 'brake') {
        desiredSpeed = Math.min(desiredSpeed, signalSpeedLimit('red', toJunction, postedCruise, stopM));
      } else if (crossYield === 'clear' && light !== 'red') {
        desiredSpeed = Math.max(desiredSpeed, Math.min(trafficLimit, postedCruise * 1.15));
      }

      // Someone coming head on: brake and get over to the right at once, where nobody stands and nothing is in the way.
      let gettingOver = false;
      let wayClosed = false;
      const headOn = waitingForBridge ? null : headOnThreat(selfObs, player.position, player.velocity, playerFwd, brain.dodging);
      const from = (body.position.x - curNode.x) * rightX + (body.position.z - curNode.z) * rightZ;
      if (headOn) {
        if (!brain.dodging || brain.yieldOffset > 0) {
          // Already on this car's right: getting over would meet it, so only brake.
          const canGoRight = !onElevated && (brain.dodging || headOn.rightM < DODGE_RIGHT_M);
          const shift = canGoRight ? this.dodgeShift(city, selfObs, body.halfWidth ?? body.radius * 0.56, segUx, segUz, from, route.laneOffset, edge?.halfWidth ?? 8, distToCentre) : 0;
          // Something further on closes the line it has taken: stop on it, never go back in front of the other car.
          const over = brain.dodging ? clamp(from - route.laneOffset, 0, brain.yieldOffset) : 0;
          wayClosed = shift < over - 0.1;
          brain.yieldOffset = Math.max(shift, over);
          gettingOver = route.laneOffset + brain.yieldOffset - from > DODGE_THERE_M;
        }
        brain.dodging = true;
        brain.swerveTimer = 0;
        brain.yieldTimer = DODGE_HOLD_SEC;
        brain.yieldWait = 0;
      }
      if (onElevated && !headOn) {
        brain.dodging = false;
        brain.yieldTimer = 0;
        brain.yieldOffset = 0;
      } else if (brain.dodging) {
        brain.yieldTimer = Math.max(0, brain.yieldTimer - dt);
        desiredSpeed = Math.min(desiredSpeed, postedCruise * (gettingOver ? DODGE_ROLL_FRACTION : DODGE_SPEED_FRACTION));
        if (brain.yieldTimer === 0) {
          brain.yieldCooldown = STREET_RULES.makeWay.againSec;
          brain.dodging = false;
        }
        if (wayClosed) desiredSpeed = 0;
      } else {
        // Nobody starts to make way while they wait at the bridge or go round something.
        const mayStart = !waitingForBridge && brain.swerveTimer <= 0;
        const pace = this.wayMaker.step(
          brain,
          { self: selfObs, dirX: segUx, dirZ: segUz, lane: route.laneOffset, from, halfRoad: edge?.halfWidth ?? 8, oneWay: edge?.oneWay ?? false, toJunction: mayStart ? toJunction : 0 },
          playerSeen,
          playerHonked,
          makeWayInMood(makeWay, brain.mood),
          around,
          dt,
        );
        desiredSpeed = Math.min(desiredSpeed, postedCruise * pace);
      }

      // Something parked in the lane: after a while, pull out into the next lane and go around it.
      const blockerStill =
        (blockedBy === 'player' && flatLength(player.velocity.x, player.velocity.z) < 1.5) || blockedBy === 'traffic';
      brain.stuckSec = blockerStill && brain.swerveTimer === 0 && brain.yieldTimer === 0 ? brain.stuckSec + dt : 0;
      // A green phase is short: whom the player still holds up at the next one has not calmed down in between.
      if (blockedBy === 'player' && blockerStill && brain.swerveTimer === 0 && brain.yieldTimer === 0) brain.heldSec += dt;
      else if (!playerWaits || flatLength(player.velocity.x, player.velocity.z) >= STANDING_MS) brain.heldSec = 0;
      // Standing at the red counts too, but never so much that the player has no time to drive off at green.
      else if (brain.heldSec < profile.swerve.fedUpSec - profile.swerve.afterGreenSec) brain.heldSec += dt;
      const toStop = toJunction - stopM;
      // Whoever has had enough of the player goes round even if it is only back in its lane in the junction: while
      // it stays green for long enough, with nobody crossing and nothing standing in there.
      const passMs = postedCruise * profile.swerve.speedFactor;
      const mayEndInside =
        blockedBy === 'player' &&
        light === 'green' &&
        brain.heldSec >= profile.swerve.fedUpSec &&
        lightFor(rules, segNode, road, ctx.elapsedTime + Math.max(0, toStop) / passMs + PASS_START_SEC) === 'green' &&
        !someoneCrossing(selfObs, segUx, segUz, toJunction, halfRoad * 2, this.crossers) &&
        clearLimit >= passMs;
      const patienceSec = blockedBy === 'traffic' ? profile.swerve.afterTrafficSec : toStop < NEAR_JUNCTION_M ? profile.swerve.afterGreenSec : profile.swerve.afterPlayerSec;
      if (
        mayGoRound &&
        blockedBy === 'traffic' &&
        brain.stuckSec >= patienceSec &&
        this.canGoRound(selfObs, segUx, segUz, player, toStop, lookM, { ...profile.swerve, offsetM: overM })
      ) {
        brain.swerveTimer = profile.swerve.durationSec;
        brain.swerveToM = route.laneOffset - overM;
        brain.stuckSec = 0;
      }
      // The player's car: on the right of it where the road has room, else on the left, and only a way that is wide enough all along.
      const me: DriverOnRoad = {
        self: { x: body.position.x, y: body.position.y, z: body.position.z, headingRad: body.headingRad, halfWidth: selfObs.halfWidth ?? 1, halfLength: selfObs.halfLength ?? 2.2 },
        dirX: segUx, dirZ: segUz, from, lane: route.laneOffset, halfRoad, circleM: minTurnRadiusFor(body),
      };
      const playerStands = flatLength(player.velocity.x, player.velocity.z) < STANDING_MS;
      if (mayGoRound && blockedBy === 'player' && playerStands && brain.swerveTimer === 0 && !waitingForBridge && kin.reverseSec === 0) {
        const { afterPlayerSec, backM, backMs, durationSec } = profile.swerve;
        const ways: number[] = [];
        const others = this.obstacles.filter((o) => o !== selfObs);
        const roomM = mayEndInside ? toJunction + PAST_MIDDLE_M + BACK_ROOM_M : toStop;
        for (const right of rightsOf(me, playerFootprint, profile.swerve)) {
          if (right - route.laneOffset < IN_LANE_M || (brain.stuckSec >= afterPlayerSec && roadFree(me, playerFootprint, right, roomM, others, profile.swerve))) ways.push(right);
        }
        // Out on the left one at a time: who comes the other way and has waited less stays put meanwhile.
        if ((brain.stuckSec >= patienceSec || mayEndInside) && this.mayPullOut(world, id, segUx, segUz)) {
          for (const left of leftsOf(me, playerFootprint, overM, profile.swerve)) {
            if (roadFree(me, playerFootprint, left, roomM, others, profile.swerve)) ways.push(left);
          }
        }
        if (ways.length > 0) {
          const mayBack = brain.stuckSec >= afterPlayerSec && speedNow < STANDING_MS;
          const way = planPass(me, ways, this.standingNear(selfObs, playerFootprint), mayBack ? this.roomBehind(me.self, backM) : 0);
          if (way) {
            brain.swerveTimer = durationSec;
            brain.swerveToM = way.lateral;
            brain.stuckSec = 0;
            if (way.lateral < route.laneOffset) this.pullingOut = { id, dirX: segUx, dirZ: segUz };
            if (way.backM > 0) {
              // Too near to swing out: back a little first.
              kin.reverseMs = backMs;
              kin.reverseSec = way.backM / backMs;
              brain.swerveTimer += kin.reverseSec;
            }
          }
        }
      }

      // Seen in time, one that has stood for a while is passed without stopping behind it first.
      if (mayGoRound && playerStands && this.playerStoodSec >= profile.swerve.aheadSec && blockedBy === null && brain.swerveTimer === 0 && brain.yieldTimer === 0 && !waitingForBridge && kin.reverseSec === 0) {
        const farM = pdx * segUx + pdz * segUz;
        const inLane = farM > 0 && farM < profile.swerve.aheadM && Math.abs(pdy) < SAME_LEVEL_M && blockedAhead({ ...me.self, headingRad: Math.atan2(-segUx, -segUz) }, playerFootprint, profile.swerve.aheadM) !== null;
        if (inLane && !waitsItsTurn(player.position.x, player.position.z, player.position.y, sx, sz, toStop - farM, light, this.obstacles)) {
          const way = this.wayPastAhead(me, playerFootprint, selfObs, farM, Math.min(speedNow, passMs), overM, toStop, this.mayPullOut(world, id, segUx, segUz), profile.swerve);
          if (way) {
            brain.swerveTimer = profile.swerve.durationSec + way.inSec;
            brain.swerveToM = way.lateral;
            brain.passesAhead = true;
            brain.stuckSec = 0;
            if (way.lateral < route.laneOffset) this.pullingOut = { id, dirX: segUx, dirZ: segUz };
          }
        }
      }

      // Continuous pure-pursuit point along the road lane centerline so cars never cut across curbs or wander out of lane.
      const along = (body.position.x - curNode.x) * segUx + (body.position.z - curNode.z) * segUz;
      const maxCarrot = Math.min(18, Math.max(7.5, (edge?.halfWidth ?? 10) * 1.4));
      const baseCarrot = clamp(8 + speedNow * 0.4, 8, maxCarrot);
      // Back in lane for the junction.
      // Not before it is past the player's car, though, or it would cut back into it.
      if (brain.swerveTimer > 0 && playerStands && notPast(me, playerFootprint)) brain.swerveTimer = Math.max(brain.swerveTimer, 2 * dt);
      else if (brain.passesAhead && isPast(me, playerFootprint)) brain.swerveTimer = 0;
      else if (distToCentre < SWERVE_END_M && brain.swerveToM < route.laneOffset) brain.swerveTimer = 0;
      if (brain.swerveTimer === 0) brain.passesAhead = false;
      // A driver making way signals first and only then moves over.
      const over = brain.yieldWait > 0 ? 0 : brain.yieldOffset;
      const isPullingOut = brain.swerveTimer > 0 || Math.abs(over) > 0.05;
      const back = isPullingOut || brain.dodging || !rules.keepsLane ? null : backToLane(edge, curNode, tgtNode, body.position, profile.lane);
      if (back) {
        desiredSpeed = Math.min(desiredSpeed, back.speedMs);
        // Nose to nose with one who has the right of way there: back off for room to swing round.
        if (kin.reverseSec === 0 && noseToNose(selfObs, this.obstacles, profile.lane.noseM)) {
          kin.reverseMs = profile.swerve.backMs;
          kin.reverseSec = this.roomBehind(me.self, profile.swerve.backM) / kin.reverseMs;
        }
      }
      const carrotDist = brain.dodging ? Math.max(DODGE_AIM_M, speedNow * DODGE_AIM_SEC) : brain.swerveTimer > 0 ? PASS_AIM_M : isPullingOut ? Math.max(baseCarrot, Math.min(14, segLen - along)) : (back?.aimM ?? baseCarrot);
      const aheadT = clamp(along + Math.max(carrotDist, 2), 2, segLen);
      let steered = false;
      if (brain.swerveTimer > 0) {
        brain.swerveTimer = Math.max(0, brain.swerveTimer - dt);
        // Aim a little ahead along the road, one lane to the left of the car's own.
        const lateral = brain.swerveToM;
        const pass = Math.min(
          signalSpeedLimit(light, toJunction, postedCruise, stopM, speedNow),
          playerStands && notPast(me, playerFootprint) ? Math.min(passMs, swingSpeed(me.circleM)) : passMs,
          passBehindMs(me, lateral, this.obstacles, profile.turning),
          peopleLimit,
        );
        steer.seek(
          curNode.x + segUx * aheadT + rightX * lateral,
          curNode.z + segUz * aheadT + rightZ * lateral,
          pass,
          2.8,
        );
        steered = true;
      }

      const queuePos = blockedBy === 'traffic' ? countQueueAhead(selfObs, this.obstacles) : 0;
      if (stepHonk(brain.honk, blockedBy, hitByPlayer, dt, queuePos, id + 1, profile.honk.patience)) {
        const pitch = profile.honk.pitch * (1 + ((id % 3) - 1) * 0.06);
        world.events.send(HonkEvent, new HonkEvent(id, body.position.x, body.position.z, pitch, body.position.y, body.headingRad));
      }

      if (!steered) {
        const effectiveOffset = route.laneOffset + over;
        const straight = { x: curNode.x + segUx * aheadT + rightX * effectiveOffset, z: curNode.z + segUz * aheadT + rightZ * effectiveOffset };
        const curve = Math.abs(over) < 0.2 ? turnCurveAim(nodes, route, curNode, tgtNode, along, this.turner(city, id, route, profile, body, carrotDist)) : null;
        const { x: aimX, z: aimZ } = curve ?? straight;
        const previewNext = route.nextNodeId >= 0 && tgtNode.neighbors.includes(route.nextNodeId) ? nodes[route.nextNodeId] : undefined;
        // Visual amber turn-signal / hazard blinkers.
        if (brain.yieldTimer > 0) {
          brain.signalDir = Math.abs(brain.yieldOffset) > 0.2 ? (brain.yieldOffset > 0 ? 1 : -1) : 2;
        } else if (previewNext && distToCentre < CAR_LAMPS.signals.aheadM) {
          brain.signalDir = turnSignalForAngle(curNode, tgtNode, previewNext);
        } else {
          brain.signalDir = 0;
        }
        steer.seek(aimX, aimZ, desiredSpeed, 2.8, profile.turning.gripAccel);
        laneAfterStreamed(route, nodes, turnSeed, steer, player.position.x, player.position.z, city.halfExtent, this.wayCosts(city, id, route, brain, body), brain.trip >= 0);
      } else {
        // Round something that stands: out to the left, or past it on the right.
        brain.signalDir = brain.swerveToM < route.laneOffset ? -1 : brain.swerveToM - route.laneOffset < IN_LANE_M ? 0 : 1;
      }

      // Nobody pushes the player's standing car out of the way: stop short of it and think again.
      brain.noseShut = playerStands && kin.reverseSec === 0 && drivesInto(me.self, steer.targetX, steer.targetZ, me.circleM, playerFootprint, NOSE_ROOM_M);
      if (brain.noseShut) {
        steer.targetSpeed = 0;
        if (speedNow < 0.3) brain.swerveTimer = 0;
      }
    }

    this.lastStats = {
      activeTraffic: activeQuota,
      innerTraffic,
      promotedPhysics: this.physicsPool.activeCount,
      targetQuota: activeQuota,
    };
  }
}

function anyNear(things: readonly Readonly<{ x: number; z: number }>[], x: number, z: number): boolean {
  for (const p of things) if ((p.x - x) ** 2 + (p.z - z) ** 2 < SPAWN_CLEAR_M * SPAWN_CLEAR_M) return true;
  return false;
}

/** Snapshots every active AI vehicle (traffic, police, rivals) as a car-following obstacle, into pooled objects. */
export function collectObstacles(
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
    o.speedMs = flatLength(body.velocity.x, body.velocity.z);
    o.halfLength = body.halfLength ?? 2.2;
    o.halfWidth = body.halfWidth ?? 1;
    const curb = world.getComponent(id, ParkedCarComponent);
    o.parked = curb !== undefined && curb.parked && !curb.knocked;
    obstacles.push(o);
    obstacleOf.set(id, o);
  }
}

/** Fractions of `YIELD_MAX_SHIFT_M` a dodging driver tries, widest first. */
const DODGE_SHIFTS = [1, 0.8, 0.6, 0.45] as const;

export function gentleWays(
  nodes: CitySim['roadGraph']['nodes'],
  cameFrom: number,
  tgt: CitySim['roadGraph']['nodes'][number],
  ways: readonly number[],
): readonly number[] {
  const from = nodes[cameFrom];
  if (!from || ways.length < 2) return ways;
  const gentle = ways.filter((n) => n !== cameFrom && nodes[n] && turnAngle(from, tgt, nodes[n]) < HAIRPIN_RAD && !turnsBack(nodes, tgt, from, nodes[n]));
  const through = gentle.filter((n) => leadsOn(nodes, nodes[n], tgt.id));
  return through.length > 0 ? through : gentle.length > 0 ? gentle : ways;
}

/** Whether the way from `from` over `at` to `to` is a hairpin drawn as several short pieces: it heads back where it came from within `HAIRPIN_LOOK_M`. */
function turnsBack(nodes: readonly RoadNode[], at: RoadNode, from: RoadNode, to: RoadNode): boolean {
  const back = lastPiece(nodes, at, from);
  const on = lastPiece(nodes, at, to);
  return back.x * on.x + back.z * on.z > Math.cos(Math.PI - HAIRPIN_RAD);
}

/** Which way (unit vector, away from `at`) the road from `at` through `first` runs `HAIRPIN_LOOK_M` along, or where it forks before that. */
function lastPiece(nodes: readonly RoadNode[], at: RoadNode, first: RoadNode): { x: number; z: number } {
  let [from, node] = [at, first];
  let len = flatLength(node.x - from.x, node.z - from.z);
  for (let m = len; m < HAIRPIN_LOOK_M && node.neighbors.length === 2; m += len) {
    const next = nodes[node.neighbors[0] === from.id ? node.neighbors[1] : node.neighbors[0]];
    if (!next || next === at) break;
    [from, node] = [node, next];
    len = flatLength(node.x - from.x, node.z - from.z);
  }
  return { x: (node.x - from.x) / (len || 1), z: (node.z - from.z) / (len || 1) };
}

/** Whether a driver who comes to `node` from `cameFrom` can go on without turning round, a few junctions of a side street ahead. A way out of town counts: cars leave by it. */
function leadsOn(nodes: CitySim['roadGraph']['nodes'], node: CitySim['roadGraph']['nodes'][number], cameFrom: number): boolean {
  for (let i = 0; i < SIDE_STREET_LINKS; i++) {
    if (!node.neighbors.some((n) => n !== cameFrom)) return node.trafficOut?.length === 0;
    const on = trafficWays(node).filter((n) => n !== cameFrom);
    if (on.length !== 1) return on.length > 1;
    cameFrom = node.id;
    node = nodes[on[0]];
  }
  return true;
}

/** Gathers everyone crossing a road right now. */
export function collectCrossers(world: ECSWorld, dt: number, out: PersonOnRoad[]): void {
  out.length = 0;
  for (const id of world.query(PedestrianBrainComponent)) {
    const { crossing, walkT, position, prevPosition } = world.requireComponent(id, PedestrianBrainComponent);
    if (!crossing || walkT <= 0 || walkT >= 1) continue;
    out.push({ x: position.x, z: position.z, vx: (position.x - prevPosition.x) / dt, vz: (position.z - prevPosition.z) / dt });
  }
}

type RoadNode = CitySim['roadGraph']['nodes'][number];
type Turning = Readonly<TrafficProfile['turning']>;
/** Facing within this of a road counts as facing along it (the cosine). */
const ALONG_ROAD_DOT = 0.7;

/** Whether a car is on the road from `a` to `b` already and drives along it: a long one cuts the corner and never comes near `a`. */
function isOnRoad(a: RoadNode, b: RoadNode, body: Readonly<AgentPhysicsBody>, halfWidth: number): boolean {
  const len = flatLength(b.x - a.x, b.z - a.z) || 1;
  const ux = (b.x - a.x) / len;
  const uz = (b.z - a.z) / len;
  const dx = body.position.x - a.x;
  const dz = body.position.z - a.z;
  const along = dx * ux + dz * uz;
  return along > 0 && along < len && Math.abs(dz * ux - dx * uz) < halfWidth && -Math.sin(body.headingRad) * ux - Math.cos(body.headingRad) * uz > ALONG_ROAD_DOT;
}

/** What going on to a junction costs, 0 for a way as good as any, Infinity for one that is closed. */
type WayCosts = (to: number) => number;

/** The speed that takes the turn ahead, and the rest of the one just begun, on the road. */
export function turnSpeedLimit(nodes: readonly RoadNode[], route: RouteFollowerComponent, cur: RoadNode, tgt: RoadNode, distToCentre: number, halfRoad: number, headingRad: number, turning: Turning): number {
  let limit = Infinity;
  const turnTo = nodes[route.nextNodeId];
  if (turnTo) {
    const corner = trafficCornerSpeed(cur, tgt, turnTo, turning);
    // A sharp right turn begins well before the junction.
    const turn = signedTurn(cur, tgt, turnTo);
    const lead = turn > 0 ? sharpTurnLeadM(turn, route.laneOffset, CAR_CIRCLE_M) : 0;
    const room = Math.max(0, distToCentre - Math.max(halfRoad, lead));
    limit = Math.sqrt(corner * corner + 2 * turning.brakeAccel * room);
  }
  const cameFrom = nodes[route.prevNodeId];
  if (cameFrom && flatLength(tgt.x - cur.x, tgt.z - cur.z) - distToCentre < TURN_EXIT_M) limit = Math.min(limit, trafficCornerSpeed(cameFrom, cur, tgt, turning));
  // A turn can run over several short pieces of road: it is not done until the car faces along its road.
  const facing = { x: cur.x - Math.sin(headingRad), z: cur.z - Math.cos(headingRad) };
  const off = flatLength(tgt.x - cur.x, tgt.z - cur.z) > 0 ? turnAngle({ x: 2 * cur.x - facing.x, z: 2 * cur.z - facing.z }, cur, tgt) : 0;
  if (off > TURN_DONE_RAD) {
    limit = Math.min(limit, cornerSpeed(Math.min(off * 2, Math.PI / 2), turning.cornerAccel));
    // Sharply right over short pieces, none of them a sharp turn by itself.
    const right = -Math.sin(headingRad) * (tgt.z - cur.z) + Math.cos(headingRad) * (tgt.x - cur.x) > 0;
    if (right && off > TIGHT_TURN_RAD) limit = Math.min(limit, turning.tightRightMs);
  }
  return limit;
}

/** The speed that stops short of people crossing the car's path, round the turn as well. */
export function crossersSpeedLimit(
  nodes: readonly RoadNode[],
  route: RouteFollowerComponent,
  cur: RoadNode,
  tgt: RoadNode,
  distToCentre: number,
  self: TrafficObstacle,
  body: Readonly<AgentPhysicsBody>,
  steer: Readonly<SteeringComponent>,
  crossers: readonly PersonOnRoad[],
  cruise: number,
): number {
  if (crossers.length === 0 || (tgt.y ?? 0) > DECK_MIN_Y_M) return cruise;
  const turnTo = distToCentre < TURN_EXIT_M * 1.5 ? nodes[route.nextNodeId] : undefined;
  const [a, b] = turnTo ? [tgt, turnTo] : [cur, tgt];
  const len = flatLength(b.x - a.x, b.z - a.z) || 1;
  const via = steer.hasTarget ? { x: steer.targetX, z: steer.targetZ } : body.position;
  return peopleSpeedLimit(self, via, (b.x - a.x) / len, (b.z - a.z) / len, crossers, cruise, body.halfWidth ?? 0.9, body.halfLength ?? 2.2);
}

/** How fast traffic takes the turn at `b`: a right turn hugs the near corner, so it is a tight one. */
function trafficCornerSpeed(a: { x: number; z: number }, b: { x: number; z: number }, c: { x: number; z: number }, turning: Turning): number {
  const angle = turnAngle(a, b, c);
  const speed = cornerSpeed(angle, turning.cornerAccel);
  const right = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x) > 0;
  return right && angle > TIGHT_TURN_RAD ? Math.min(speed, turning.tightRightMs) : speed;
}

/** How sharply the road turns at `b`, coming from `a` and going on to `c` (0 straight on). */
function turnAngle(a: { x: number; z: number }, b: { x: number; z: number }, c: { x: number; z: number }): number {
  const inX = b.x - a.x;
  const inZ = b.z - a.z;
  const outX = c.x - b.x;
  const outZ = c.z - b.z;
  return Math.atan2(Math.abs(inX * outZ - inZ * outX), inX * outX + inZ * outZ);
}

/**
 * The speed that stops a car short of the drawbridge while it is up or about
 * to go up, when the street from `from` to `to` crosses it; null otherwise.
 */
export function drawbridgeSpeedLimit(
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

/** Sends a route back the way it came along the road it is on. */
export function turnAbout(route: RouteFollowerComponent): void {
  [route.currentNodeId, route.targetNodeId] = [route.targetNodeId, route.currentNodeId];
  route.goOnTo(-1);
  route.prevNodeId = -1;
}

/** Moves a route on to its next junction (the one picked ahead, if any). */
export function advanceRoute(route: RouteFollowerComponent, nodes: CitySim['roadGraph']['nodes'], seed: number): void {
  const tgt = nodes[route.targetNodeId];
  const ways = patrolWays(tgt);
  const next = route.nextNodeId >= 0 && ways.includes(route.nextNodeId) ? route.nextNodeId : pickNextNode(gentleWays(nodes, route.currentNodeId, tgt, ways), route.currentNodeId, seed);
  route.side = sideAfter(nodes, route.currentNodeId, route.targetNodeId, next, route.side);
  route.advance(next);
}

/** Pick a neighbor biased toward the player when a traffic car drifts beyond 460 m in large cities. */
function pickStreamedNode(
  nodes: CitySim['roadGraph']['nodes'],
  tgt: CitySim['roadGraph']['nodes'][number],
  cameFrom: number,
  seed: number,
  playerX: number,
  playerZ: number,
  halfExtent: number,
  costOf: WayCosts,
  onTrip: boolean,
): number {
  const distToPlayer = flatLength(tgt.x - playerX, tgt.z - playerZ);
  const all = trafficWays(tgt);
  const open = all.filter((n) => n !== cameFrom && costOf(n) < Infinity);
  // Everything ahead closed: on to the gate, to wait there.
  const costs: WayCosts = open.length > 0 ? costOf : () => 0;
  const ways = gentleWays(nodes, cameFrom, tgt, open.length > 0 ? open : all);
  if (onTrip || halfExtent < 700 || distToPlayer <= 460 || (seed & 3) === 0) return pickNextNode(ways, cameFrom, seed, costs);
  let best = -1;
  let bestDist = Infinity;
  for (const n of ways) {
    if (n === cameFrom) continue;
    const node = nodes[n];
    if (!node) continue;
    const dist = flatLength(node.x - playerX, node.z - playerZ) + costs(n) * DEAR_WAY_M;
    if (dist < bestDist) {
      bestDist = dist;
      best = n;
    }
  }
  return best >= 0 ? best : pickNextNode(ways, cameFrom, seed, costs);
}

function advanceRouteStreamed(
  route: RouteFollowerComponent,
  nodes: CitySim['roadGraph']['nodes'],
  seed: number,
  playerX: number,
  playerZ: number,
  halfExtent: number,
  costOf: WayCosts,
  onTrip: boolean,
): void {
  const tgt = nodes[route.targetNodeId];
  const next = route.nextNodeId >= 0 && trafficWays(tgt).includes(route.nextNodeId)
    ? route.nextNodeId
    : pickStreamedNode(nodes, tgt, route.currentNodeId, seed, playerX, playerZ, halfExtent, costOf, onTrip);
  route.side = sideAfter(nodes, route.currentNodeId, route.targetNodeId, next, route.side);
  route.advance(next);
}

/**
 * Tells the driver where the road goes after the junction ahead (the lane
 * point at the far end of the next street), picking that turn now if it
 * hasn't been yet, so the car slows down for it in time.
 */
export function laneAfter(
  route: RouteFollowerComponent,
  nodes: CitySim['roadGraph']['nodes'],
  seed: number,
  steer: SteeringComponent,
): void {
  const tgt = nodes[route.targetNodeId];
  if (!tgt || tgt.neighbors.length === 0) return;
  if (route.nextNodeId < 0 || !patrolWays(tgt).includes(route.nextNodeId)) {
    route.nextNodeId = pickNextNode(gentleWays(nodes, route.currentNodeId, tgt, patrolWays(tgt)), route.currentNodeId, seed);
  }
  const nxt = nodes[route.nextNodeId];
  if (!nxt) return;
  const dx = nxt.x - tgt.x;
  const dz = nxt.z - tgt.z;
  const len = flatLength(dx, dz) || 1;
  // A point a little way into the next street, in its right-hand lane.
  const into = Math.min(20, len);
  steer.then(
    tgt.x + (dx / len) * into - (dz / len) * route.laneOffset,
    tgt.z + (dz / len) * into + (dx / len) * route.laneOffset,
  );
}

function laneAfterStreamed(
  route: RouteFollowerComponent,
  nodes: CitySim['roadGraph']['nodes'],
  seed: number,
  steer: SteeringComponent,
  playerX: number,
  playerZ: number,
  halfExtent: number,
  costOf: WayCosts,
  onTrip: boolean,
): void {
  const tgt = nodes[route.targetNodeId];
  if (!tgt || tgt.neighbors.length === 0) return;
  if (route.nextNodeId < 0 || !trafficWays(tgt).includes(route.nextNodeId)) {
    route.nextNodeId = pickStreamedNode(nodes, tgt, route.currentNodeId, seed, playerX, playerZ, halfExtent, costOf, onTrip);
  }
  const nxt = nodes[route.nextNodeId];
  if (!nxt) return;
  const dx = nxt.x - tgt.x;
  const dz = nxt.z - tgt.z;
  const len = flatLength(dx, dz) || 1;
  const into = Math.min(20, len);
  steer.then(
    tgt.x + (dx / len) * into - (dz / len) * route.laneOffset,
    tgt.z + (dz / len) * into + (dx / len) * route.laneOffset,
  );
}

/** Slower than this a car waits at its light, m/s. */
const STANDING_AT_LIGHT_MS = 1;

/** True when the straight line between two points runs over open water (the river, away from its bridges). */
export function crossesWater(city: Partial<Pick<CitySim, 'getSurfaceAt' | 'isWaterAt'>>, x0: number, z0: number, x1: number, z1: number, y?: number): boolean {
  if (!city.getSurfaceAt) return false; // bare test cities have no surfaces
  const len = flatLength(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.ceil(len / 3));
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    const [x, z] = [x0 + (x1 - x0) * t, z0 + (z1 - z0) * t];
    // Where there is no water at all, a road above changes nothing.
    if (city.isWaterAt?.(x, z) !== false && city.getSurfaceAt(x, z, y) === 'water') return true;
  }
  return false;
}

/** Whether a car that drives straight from a to b (heights are the cars') comes out at b's height, not on a ramp it met on the way or below a road it left. */
export function staysOnLevel(city: Partial<Pick<CitySim, 'groundHeightAt'>>, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  if (!city.groundHeightAt) return true; // bare test cities are flat
  const n = Math.max(1, Math.ceil(flatLength(bx - ax, bz - az) / LEVEL_LOOK_M));
  let y = ay - DEFAULT_RIDE_M;
  for (let k = 1; k <= n; k++) y = city.groundHeightAt(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, y, LOOK_CLIMB_M);
  return Math.abs(y - (by - DEFAULT_RIDE_M)) < SAME_ROAD_M;
}

/** A corner counts as reached sooner the faster the car comes at it, so it starts turning in time. */
export function waypointRadius(base: number, speed: number): number {
  return Math.max(base, speed * 0.75);
}

/** How hard the player and this car hit each other in the last step, m/s; 0 if they did not touch. */
export function impactSpeed(impacts: readonly AgentImpactEvent[], entity: number): number {
  let most = 0;
  for (const hit of impacts) if (hit.entity === entity) most = Math.max(most, hit.impactSpeed);
  return most;
}

function hasImpact(impacts: readonly AgentImpactEvent[], entity: number): boolean {
  for (let i = 0; i < impacts.length; i++) if (impacts[i].entity === entity) return true;
  return false;
}

/**
 * Once an event's result is put away, its cars (rivals, a tailed car) are off
 * the streets as soon as the player can't see them. True when `id` is one of
 * those, gone or still waiting to go.
 */
export function leavesUnseen(world: ECSWorld, city: CitySim | undefined, manager: MissionManager, id: EntityId, player: Readonly<Vec3>, scratch: StaticCollider[]): boolean {
  if (manager.eventRunning || manager.resultShown) return false;
  const active = world.requireComponent(id, ActiveComponent);
  const { x, z } = world.requireComponent(id, KinematicBodyComponent).body.position;
  if (active.active && (!city || !isSpotVisibleToPlayer(city, null, player.x, player.z, x, z, scratch))) active.active = false;
  return true;
}

/**
 * Drives the car of the current `tail` mission: still on its start until the
 * mission runs, then along the roads to each stop in turn, waiting a moment
 * at each, and easing off while the player trails far behind.
 */
export class TailTargetSystem extends System {
  public readonly name = 'TailTargetSystem';
  private readonly scratch: StaticCollider[] = [];

  public update(world: ECSWorld, ctx: SystemContext): void {
    const missionRes = world.getResource(MissionResource);
    const city = world.getResource(CityResource)?.city;
    const graph = city?.roadGraph;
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
      const mine = t.runKey === runKey(mission) && mission.tail !== undefined;
      steer.stop();
      if (leavesUnseen(world, city, manager, id, player.position, this.scratch)) continue;
      world.requireComponent(id, ActiveComponent).active = mine;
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
      if (flatLength(stop.x - body.position.x, stop.z - body.position.z) <= stop.radius) {
        t.stopIndex++;
        if (t.stopIndex >= mission.checkpoints.length) t.arrived = true;
        else t.waitSec = TAIL_STOP_WAIT_SEC;
        continue;
      }
      const wp = this.nextWaypoint(t, body.position.x, body.position.z, flatLength(body.velocity.x, body.velocity.z), stop, graph);
      const trailing = flatLength(player.position.x - body.position.x, player.position.z - body.position.z) > mission.tail.maxDistanceM * 0.75;
      steer.seek(wp.x, wp.z, mission.tail.speedMs * (trailing ? TAIL_WAIT_FOR_PLAYER : 1), 3.2, TAIL_CORNER_ACCEL);
      const after = t.route[t.routeIndex + 1];
      if (after) steer.then(after.x, after.z);
      steer.signal = turnSignalAhead(body.position, wp, after);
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
    if (t.routeKey !== t.stopIndex || !wp || flatLength(wp.x - x, wp.z - z) > RIVAL_REPLAN_DISTANCE) {
      t.route = planRoadRoute(graph, x, z, target.x, target.z, TAIL_WRONG_WAY_COST);
      t.routeIndex = 0;
      t.routeKey = t.stopIndex;
      wp = t.route[0];
    }
    while (t.routeIndex < t.route.length - 1 && flatLength(wp.x - x, wp.z - z) < waypointRadius(RIVAL_WAYPOINT_RADIUS, speed)) {
      wp = t.route[++t.routeIndex];
    }
    return wp ?? target;
  }
}

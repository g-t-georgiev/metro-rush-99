import type { Steps } from '../engine/steps';
import { createRng, type PoliceTuning, type TrafficProfile } from '@metro/content';
import { ECSWorld, type EntityId, System, SystemContext } from '@metro/shared';
import { clamp, lerp, quat, vec3, Vec3 } from '../engine/math';
import type { DifficultyTier, MissionManager } from '../game/missions';
import { CROSSING_SPEED, mayStartCrossing } from '../game/crosswalks';
import { BlockReason, stepHonk } from '../game/honkRules';
import type { CityBake } from '../game/cityBake';
import type { CitySim } from '../game/citySim';
import type { StaticCollider, AgentPhysicsBody, DynamicPropBody } from '../engine/physics';
import { boxLocalPoint, raycastWorld, resolveAgentStaticCollision } from '../engine/physics';
import { drawbridgeGateClosed } from '../game/drawbridge';
import {
  assignPursuitRoles,
  ChaseRoleCandidate,
  computeHeatLevel,
  distancePastRoadblock,
  flankInterceptPoint,
  pickRoadblockSite,
  pickSpacedPatrolNode,
  PoliceHeatLevel,
  RoadblockSite,
  inTeamFrame,
  leavesRoadblock,
  teamAim,
  TeamFrame,
  TeamMove,
  teamPlace,
} from '../game/policeTactics';
import { roadblockSlots } from '../game/roadblockShape';
import { barriersBeside, groundBeside } from '../game/roadBarriers';
import { NearbyIndex } from '../game/nearbyIndex';
import {
  buildSidewalkNetwork,
  sidewalkNetworkSteps,
  computePedestrianAvoidance,
  crosswalkQueueOffset,
  isDiveThreat,
  isHonkedAt,
  isHopThreat,
  pickDive,
  isWalkClear,
  pickNextSidewalkSegment,
  planSidewalkErrand,
  type SidewalkSegment,
  SidewalkNetwork,
} from '../game/pedestrianRules';
import { CAR_CLIMB_M } from '../game/deckWalls';
import { approachOf, DEFAULT_STOP_M } from '../game/junctions';
import { lineOfSightClear, nearestNodeAt, nearestRoadNode, planRoadRoute } from '../game/roadRoute';
import { buildEdgeLookup, CityRoadEdge, DECK_MIN_Y_M, distanceToEdge, edgeHeightAt, roadEdgeKey } from '../game/roadNetwork';
import { cornerSpeed, vehicleHeading } from '../sim/aiDriver';
import { computeAdaptivePacing } from '../sim/adaptivePacing';
import { DynamicObstacle, evaluateRibbonOvertake } from '../sim/overtakeAvoidance';
import {
  advanceRibbonIndex,
  sightedRibbonIndex,
  corridorFractionToOffset,
  projectOntoRibbon,
  sampleCorridorPoint,
  buildTrackRibbon,
  solveMissionRibbon,
  TrackRibbonOptions,
  solveSpeedProfileInto,
  TrackRibbon,
  TrackSpeedProfile,
} from '../sim/racingLine';
import {
  BubbleRingConfig,
  BubbleTimeOfDay,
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
import { findVehicleSpec } from '../game/vehicles';
import {
  barrierSpeedLimit,
  countQueueAhead,
  detectCrossroadYield,
  detectOncomingThreat,
  detectPlayerYieldTrigger,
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
  sampleTurnSpline,
  isSignalized,
  signalLight,
  signalSpeedLimit,
  TrafficObstacle,
  travelAxis,
  turnSignalForAngle,
  YIELD_COOLDOWN_SEC,
  YIELD_CURB_EXTRA_M,
  YIELD_DURATION_SEC,
  peopleSpeedLimit,
  type PersonOnRoad,
  YIELD_HONK_RANGE_M,
  YIELD_MAX_SHIFT_M,
  YIELD_PED_CLEAR_M,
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
  VehicleInputComponent,
} from './components';
import { AgentImpactEvent, HonkEvent } from './events';
import { EdgeExit, reentryExit } from '../game/edgeExits';
import { advanceGates, courseDistance, RaceCourse } from '../game/raceGates';
import { isPatrolNode, isTrafficNode, patrolWays, trafficWays } from '../game/oneWay';
import { laneFor, laneToJoin, START_STREET_M } from '../game/lanes';
import { policeTuningFor } from '../game/content/policeTuning';
import { DEFAULT_TRAFFIC_PROFILE } from '../game/content/trafficProfiles';
import { pickNextNode, type TurningCar, wayCost } from '../game/trafficRouting';
import { minTurnRadiusFor } from './agentSystems';
import { CityResource, MissionResource } from './resources';

/** Half the width a cop needs to drive straight at the player: the car plus a little room. */
const CAR_HALF_LANE_M = 1.6;
/** How often a cop with no line of sight replans its road route to the player. */
const CHASE_REPLAN_SEC = 1.0;
/** Middle to middle, cars this far apart in height are on different levels: one on a bridge, the other under it. */
const LEVEL_APART_M = 2.5;
/** Straight there without the road only where the height differs less than this. */
const SAME_ROAD_M = 1.5;
/** How often the ground is looked at along a straight line. */
const LEVEL_LOOK_M = 4;
/** And the most it rises from one look to the next on a road. */
const LOOK_CLIMB_M = 0.8;
/** How high a car's middle is over the road, near enough. */
const DEFAULT_RIDE_M = 0.65;
/** A cop counts a chase waypoint as reached inside this radius (metres). */
const CHASE_WAYPOINT_RADIUS = 10;

interface ActiveRoadblock {
  site: RoadblockSite;
  cops: number[];
  age: number;
}

/** Traffic avoids turns sharper than this where it can, radians. */
const HAIRPIN_RAD = 2.4;
/** ... and that far down the road it is judged. */
const HAIRPIN_LOOK_M = 20;
/** A car this far off the side of its road, or this far above or below it, has lost it. */
const LOST_ASIDE_M = 1.5;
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
/** Going round, it steers for a point this far ahead: near enough to be clear of the player's corner in time. */
const PASS_AIM_M = 8;
/** Slower than this, m/s, the player stands. */
const STANDING_MS = 1.5;
/** A car going round something is back in its lane this far before the junction. */
const SWERVE_END_M = 12;
/** Dodging a car head on: how close ahead the driver steers for (closer is sharper), at which part of cruise, and for how long after. */
const DODGE_AIM_M = 6;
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
/** Swinging out for a turn, a long vehicle goes this far over the middle of the road at most. */
const SWING_OVER_M = 0.4;
/** A driver heading back to the player's part of town goes this much further rather than take a way of cost 1, metres. */
const DEAR_WAY_M = 12;
/** How many links down a side street a driver knows whether it is a dead end. */
const SIDE_STREET_LINKS = 6;
/** A turn is over this far past its junction. */
const TURN_EXIT_M = 10;
/** A car is through its turn once it faces within this of along the road. */
const TURN_DONE_RAD = 0.2;
/** Sideways grip drivers use in corners, m/s² (see aiDriver.ts): traffic is careful (its profile says how much), cops and rivals push. */
const PATROL_CORNER_ACCEL = 6.5;
/** What a side road without lights does where it meets the road running through. */
const GIVES_WAY = { yieldsToArterial: true } as const;
/** A cop on patrol cruises at about 58 km/h. */
const PATROL_SPEED_MS = 16;
const CHASE_CORNER_ACCEL = 10;
const RIVAL_CORNER_ACCEL = 9;

/** A rival counts a road waypoint as reached inside this radius (metres). */
const RIVAL_WAYPOINT_RADIUS = 9;
/** Pushed this far from its next waypoint, a rival plans a new route. */
const RIVAL_REPLAN_DISTANCE = 70;
/** From here a driver looks out, above the middle of the car. */
const COP_EYE_M = 0.8;
/** A searching cop is there within this of a place, and spends no longer than this on the way to one. */
const SEARCH_REACHED_M = 16;
const SEARCH_LEG_SEC = 7;
/** Each cop looks a different way round, and each leg yet another (radians; the golden angle never repeats). */
const SEARCH_TURN_RAD = 2.4;
/** They guess the player drove on this long the way they were last seen going. */
const SEARCH_GUESS_SEC = 1.5;
/** Tail missions: seconds the target waits at each stop on its way. */
export const TAIL_STOP_WAIT_SEC = 2.5;
/** Tail missions: the target eases to this share of its speed while the player trails far behind. */
const TAIL_WAIT_FOR_PLAYER = 0.7;
const TAIL_CORNER_ACCEL = 6.5;
/** Tail missions: the target drives round this many times as far rather than against a one-way road. */
const TAIL_WRONG_WAY_COST = 6;
/** Traffic drives out of town only where the player is at least this far away... */
const LEAVE_UNSEEN_M = 90;
/** ...and comes back in where the player is at least this far away. */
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
  public density = 0.75; // 0..1 fraction of spawned traffic active
  /** Optional player camera frustum for occlusion-checked bubble spawning/recycling. */
  public frustum: VelocityCameraFrustum | null = null;
  /** Time of day affects rush-hour vs night traffic density. */
  public timeOfDay: BubbleTimeOfDay = 'noon';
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
  private readonly pedPositions: Array<{ x: number; y: number; z: number }> = [];
  /** Everyone crossing a road right now. */
  private readonly crossers: PersonOnRoad[] = [];
  private readonly reservations = new IntersectionReservationTable();
  private edgeLookupFor: readonly CityRoadEdge[] | undefined;
  private edgeLookup = new Map<string, CityRoadEdge>();

  /** The city's roads out of town by dead-end node, for the bake they were read from. */
  private exitsFor: CitySim['bake'] | null = null;
  private readonly exitByNode = new Map<number, EdgeExit>();
  /** The exits traffic may come back in by. */
  private readonly wayIn: EdgeExit[] = [];
  /** Where cars were put this step, so two never land on one spot. */
  private readonly placed: Array<{ x: number; z: number }> = [];
  /** Which road nodes the player can see, worked out once per step: every car looking for a place asks about the same ones. */
  private readonly nodeSeen = new Map<number, boolean>();
  /** Which nodes lie in the ring last asked about, for one step. */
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
      inRing.nodes = Uint8Array.from(nodes, (n) => {
        const d2 = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z);
        return d2 >= minSq && d2 <= maxSq && isTrafficNode(n) && (n.y ?? 0) < 0.3 ? 1 : 0;
      });
      [inRing.of, inRing.minR, inRing.maxR, inRing.x, inRing.z] = [nodes, minR, maxR, x, z];
    }
    const start = Math.abs(seed) % nodes.length;
    for (let k = 0; k < nodes.length; k++) {
      const at = (start + k * 7) % nodes.length;
      if (inRing.nodes[at] === 0) continue;
      const n = nodes[at];
      if (!this.spotFree(n.x, n.z)) continue;
      let seen = this.nodeSeen.get(n.id);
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
    // Not onto a short link: the car would start in the middle of a junction.
    const streets = ways.filter((n) => Math.hypot(nodes[n].x - node.x, nodes[n].z - node.z) >= START_STREET_M);
    const from = streets.length > 0 ? streets : ways;
    const nextId = from[seed % from.length];
    const nextNode = nodes[nextId];
    if (!nextNode) return false;

    route.laneOffset = laneFor(this.getEdge(city.roadGraph, node.id, nextId), entityId, 4.2);
    const dx = nextNode.x - node.x;
    const dz = nextNode.z - node.z;
    const len = Math.hypot(dx, dz) || 1;
    const rx = -dz / len;
    const rz = dx / len;

    if (kin.pooledPhysics && kin.vehicle) {
      this.physicsPool.release(kin.vehicle);
      kin.vehicle = null;
      kin.pooledPhysics = false;
    }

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
    route.nextNodeId = -1;
    route.prevNodeId = -1;
    brain.stuckSec = 0;
    brain.lostSec = 0;
    brain.swerveTimer = 0;
    brain.yieldTimer = 0;
    brain.yieldCooldown = 0;
    brain.yieldOffset = 0;
    brain.dodging = false;
    brain.gridlockSec = 0;
    brain.gridlockClearTimer = 0;
    brain.signalDir = 0;
    brain.physicsCooldownSec = 0;
    this.reservations.release(entityId);
    if (brain.archetypeId !== 'taxi' && !brain.archetypeId.includes('bus')) {
      brain.paintTint = pickTrafficPaintTint(seed + entityId * 7);
    }
    brain.plateCode = generateTrafficPlateCode(seed + entityId * 31);
    return true;
  }

  /** What each way on from the junction ahead costs this car (see trafficRouting.ts). */
  private wayCosts(city: CitySim, id: number, route: Readonly<RouteFollowerComponent>, { profile }: TrafficBrainComponent, body: Readonly<AgentPhysicsBody>): WayCosts {
    const graph = city.roadGraph;
    const car: TurningCar = {
      profile,
      radiusM: minTurnRadiusFor(body),
      halfWidth: body.halfWidth ?? 0.9,
      laneOn: (edge) => laneFor(edge, id, route.laneOffset),
    };
    return (to) => wayCost(car, graph.nodes, (a, b) => this.getEdge(graph, a, b), trafficWays, route.prevNodeId, route.currentNodeId, route.targetNodeId, to);
  }

  /** Reads the city's roads out of town (raised ones too), once per bake. */
  private readExits(city: CitySim): void {
    if (this.exitsFor === city.bake) return;
    this.exitsFor = city.bake;
    this.exitByNode.clear();
    this.wayIn.length = 0;
    const nodes = city.roadGraph.nodes;
    for (const e of [...(city.bake?.edgeExits ?? []), ...(city.bake?.elevatedEdgeExits ?? [])]) {
      this.exitByNode.set(e.node, e);
      const out = nodes[e.node]?.trafficOut;
      if (!out || out.includes(e.inner)) this.wayIn.push(e);
    }
  }

  /** Whether no car stands (or was just put) where another is about to be. */
  private spotFree(x: number, z: number): boolean {
    const near = (p: { x: number; z: number }) => (p.x - x) ** 2 + (p.z - z) ** 2 < SPAWN_CLEAR_M * SPAWN_CLEAR_M;
    return !this.obstacles.some(near) && !this.placed.some(near);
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
        route.nextNodeId = -1;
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
    this.readExits(city);
    if (this.exitByNode.size < 2) return false;
    const out = this.exitByNode.get(route.targetNodeId);
    if (!out || Math.hypot(out.x - player.x, out.z - player.z) < LEAVE_UNSEEN_M) return false;
    if (isSpotVisibleToPlayer(city, this.frustum, player.x, player.z, kin.body.position.x, kin.body.position.z, this.losScratch)) {
      return false;
    }
    const back = reentryExit(this.wayIn, out.node, player.x, player.z, REENTER_UNSEEN_M, seed);
    if (!back || !this.spotFree(back.x, back.z)) return false;
    if (isSpotVisibleToPlayer(city, this.frustum, player.x, player.z, back.x, back.z, this.losScratch)) return false;
    if (kin.pooledPhysics && kin.vehicle) {
      this.physicsPool.release(kin.vehicle);
      kin.vehicle = null;
      kin.pooledPhysics = false;
    }
    // In the right-hand lane at the edge, facing into town.
    const inX = -back.dirX;
    const inZ = -back.dirZ;
    const body = kin.body;
    route.laneOffset = laneFor(this.getEdge(city.roadGraph, back.node, back.inner), entityId, route.laneOffset);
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
    route.nextNodeId = -1;
    route.prevNodeId = -1;
    brain.stuckSec = 0;
    brain.swerveTimer = 0;
    brain.yieldTimer = 0;
    brain.yieldCooldown = 0;
    brain.yieldOffset = 0;
    brain.dodging = false;
    brain.gridlockSec = 0;
    brain.gridlockClearTimer = 0;
    brain.signalDir = 0;
    brain.physicsCooldownSec = 0;
    return true;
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
        clear = isYieldPointClear(city, self.x + dirX * ahead + rightX * side, self.y ?? 0, self.z + dirZ * ahead + rightZ * side, half + 0.3, this.losScratch);
      }
      if (clear) return shift;
    }
    return 0;
  }

  /** Whether a driver can go round whatever stands in its lane, the player included, and be back before the junction. */
  private canGoRound(self: Readonly<TrafficObstacle>, ux: number, uz: number, player: PlayerVehicleComponent['vehicle'], toStop: number, reach: number, swerve: TrafficProfile['swerve']): boolean {
    const { x, y, z } = player.position;
    const me = this.passPlayer;
    Object.assign(me, { x, y, z, speedMs: Math.hypot(player.velocity.x, player.velocity.z), halfLength: player.config.halfLength });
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
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const nodes = city.roadGraph.nodes;
    if (nodes.length === 0) return;
    this.reservations.prune(ctx.elapsedTime);

    const agents = world.query(
      TrafficBrainComponent,
      RouteFollowerComponent,
      KinematicBodyComponent,
      SteeringComponent,
      ActiveComponent,
    );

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

    let activeQuota = Math.round(agents.length * clamp(this.density, 0, 1));
    if (useSpatialBubble) {
      if (this.density <= 0.001) {
        activeQuota = 0;
      } else {
        const zoneFactor = computeZoneDensityFactor(nodes, this.bubbleCenter.x, this.bubbleCenter.z);
        const curMission = missionRes?.manager.state === 'active' ? missionRes.manager.getCurrentMission() : null;
        const raceThinning = curMission
          ? computeRaceRouteThinning(curMission.kind, curMission.checkpoints, this.bubbleCenter.x, this.bubbleCenter.z)
          : 1.0;
        activeQuota = computeDynamicTrafficQuota({
          poolSize: agents.length,
          baseDensity: this.density,
          zoneDensityFactor: zoneFactor,
          timeOfDay: this.timeOfDay,
          frameBudgetScale: this.frameBudgetScale,
          raceThinningFactor: raceThinning,
        });
      }
    }

    this.placed.length = 0;
    this.nodeSeen.clear();
    this.ring.of = null;
    const canRecycleOuterBubble = useSpatialBubble && (this.frustum !== null || (city.bake?.edgeExits?.length ?? 0) < 2);
    let innerTraffic = 0;
    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      const act = world.requireComponent(id, ActiveComponent);
      const wasActive = act.active;
      const brain = world.requireComponent(id, TrafficBrainComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const wantsActive = i < activeQuota;
      // Never pop out an active car that is close to or visible to the player.
      let shouldBeActive = wantsActive;
      if (!wantsActive && wasActive && useSpatialBubble) {
        const dist = Math.hypot(kin.body.position.x - this.bubbleCenter.x, kin.body.position.z - this.bubbleCenter.z);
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
        if (kin.pooledPhysics && kin.vehicle) {
          this.physicsPool.release(kin.vehicle);
          kin.vehicle = null;
          kin.pooledPhysics = false;
        }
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
    const impacts = world.events.read(AgentImpactEvent);
    const honks = world.events.read(HonkEvent);
    let playerHonk: HonkEvent | null = null;
    for (let k = 0; k < honks.length; k++) {
      if (honks[k].entity === -1) {
        playerHonk = honks[k];
        break;
      }
    }
    this.pedPositions.length = 0;
    collectCrossers(world, ctx.dt, this.crossers);
    const pedIds = world.query(PedestrianBrainComponent);
    for (let k = 0; k < pedIds.length; k++) {
      const pPos = world.requireComponent(pedIds[k], PedestrianBrainComponent).position;
      this.pedPositions.push({ x: pPos.x, y: pPos.y, z: pPos.z });
    }
    const playerFwd = quat.getForward(vec3.create(), player.rotation);
    const playerFootprint: CarFootprint = {
      x: player.position.x,
      y: player.position.y,
      z: player.position.z,
      headingRad: Math.atan2(-playerFwd.x, -playerFwd.z),
      halfWidth: player.config.halfWidth,
      halfLength: player.config.halfLength,
    };

    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;

      const brain = world.requireComponent(id, TrafficBrainComponent);
      const { profile } = brain;
      const route = world.requireComponent(id, RouteFollowerComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body } = kin;
      const steer = world.requireComponent(id, SteeringComponent);

      const distToBubble = Math.hypot(body.position.x - this.bubbleCenter.x, body.position.z - this.bubbleCenter.z);
      brain.inInnerRing = distToBubble <= ring.innerRadiusM;
      if (brain.inInnerRing) innerTraffic++;

      // Collision-driven rigid-body physics promotion & bounded pool recycling.
      const hitByPlayer = hasImpact(impacts, id);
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
        brain.physicsCooldownSec = Math.max(0, brain.physicsCooldownSec - ctx.dt);
        const speed = Math.hypot(body.velocity.x, body.velocity.z);
        if (brain.physicsCooldownSec <= 0 && (!brain.inInnerRing || (speed < 12 && body.stunTimer <= 0))) {
          this.physicsPool.release(kin.vehicle);
          kin.vehicle = null;
          kin.pooledPhysics = false;
        }
      }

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

      let edge = this.getEdge(city.roadGraph, route.currentNodeId, route.targetNodeId);
      if (this.findBack(city, route, edge, brain, kin, ctx.dt) >= LOST_GIVE_UP_SEC) {
        const { x, z } = body.position;
        const seen = isSpotVisibleToPlayer(city, this.frustum, player.position.x, player.position.z, x, z, this.losScratch);
        const seed = i * 41 + Math.floor(ctx.elapsedTime * 13);
        if (!seen && this.respawnInOuterRing(city, route, brain, kin, id, player.position.x, player.position.z, ring.innerRadiusM * 0.85, ring.outerSpawnRadiusM, seed)) continue;
      }

      let curNode = nodes[route.currentNodeId];
      let tgtNode = nodes[route.targetNodeId];
      if (!curNode || !tgtNode) continue;

      if (!edge || (edge.a !== tgtNode.id && edge.b !== tgtNode.id) || (edge.a !== curNode.id && edge.b !== curNode.id)) edge = this.getEdge(city.roadGraph, curNode.id, tgtNode.id);
      route.laneOffset = laneFor(edge, id, route.laneOffset);

      let segDx = tgtNode.x - curNode.x;
      let segDz = tgtNode.z - curNode.z;
      let segLen = Math.hypot(segDx, segDz) || 1;
      let segUx = segDx / segLen;
      let segUz = segDz / segLen;
      // Right-hand lane perpendicular vector
      let rightX = -segUz;
      let rightZ = segUx;

      const laneTgtX = tgtNode.x + rightX * route.laneOffset;
      const laneTgtZ = tgtNode.z + rightZ * route.laneOffset;

      const distToNode = Math.hypot(laneTgtX - body.position.x, laneTgtZ - body.position.z);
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
      if (reached && tgtNode.neighbors.length === 1) {
        if (this.driveOutOfTown(city, route, brain, kin, id, player.position, turnSeed)) continue;
        if (tgtNode.trafficOut?.length === 0 && this.exitByNode.has(tgtNode.id)) {
          // One-way out of town: it waits at the closed gate until nobody sees it leave.
          steer.stop();
          continue;
        }
      }
      if (reached && tgtNode.neighbors.length > 0) {
        advanceRouteStreamed(route, nodes, turnSeed, player.position.x, player.position.z, city.halfExtent, this.wayCosts(city, id, route, brain, body));
        curNode = nodes[route.currentNodeId];
        tgtNode = nodes[route.targetNodeId];
        if (!curNode || !tgtNode) continue;
        edge = this.getEdge(city.roadGraph, curNode.id, tgtNode.id);
        route.laneOffset = laneFor(edge, id, route.laneOffset);
        segDx = tgtNode.x - curNode.x;
        segDz = tgtNode.z - curNode.z;
        segLen = Math.hypot(segDx, segDz) || 1;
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
            route.nextNodeId = -1;
            route.prevNodeId = -1;
            continue;
          }
        }
      }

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
      const light = signalLight(segNode, axis, ctx.elapsedTime);
      const selfObs = this.obstacleOf.get(id)!;
      const postedCruise = edgeSpeedLimit(edge, brain.cruiseSpeed, profile.speed.fastRoadFactor);
      const trafficLimit = followSpeedLimit(selfObs, this.obstacles, postedCruise, profile.gap);
      if (brain.gridlockClearTimer > 0) brain.gridlockClearTimer = Math.max(0, brain.gridlockClearTimer - ctx.dt);
      const clearLimit =
        brain.gridlockClearTimer > 0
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
      if (segNode.neighbors.length >= 3) {
        if (toJunction > 26 || toJunction < -6) {
          this.reservations.release(id, segNode.id);
        } else if (light !== 'red' && brain.gridlockClearTimer <= 0) {
          const laneKey = Math.round(route.laneOffset * 10);
          const ok = this.reservations.reserve(segNode.id, id, axis, laneKey, ctx.elapsedTime);
          if (!ok && toJunction > 8) reservationHold = true;
        }
      }
      const giving = approach?.givesWay && !isSignalized(segNode) ? GIVES_WAY : edge;
      const yieldLimit = rightOfWaySpeedLimit(selfObs, segNode, giving, toJunction, this.obstacles, postedCruise, stopM);
      let desiredSpeed = Math.min(signalSpeedLimit(light, toJunction, postedCruise, stopM), trafficLimit, clearLimit, yieldLimit);
      if (reservationHold) {
        desiredSpeed = Math.min(desiredSpeed, signalSpeedLimit('red', toJunction, postedCruise, stopM));
      }
      // Brake in time for the turn ahead, and for people crossing.
      const halfRoad = edge?.halfWidth ?? 8;
      desiredSpeed = Math.min(
        desiredSpeed,
        turnSpeedLimit(nodes, route, curNode, tgtNode, distToCentre, halfRoad, body.headingRad, profile.turning),
        crossersSpeedLimit(nodes, route, curNode, tgtNode, distToCentre, selfObs, body, steer, this.crossers, postedCruise),
      );
      // Hold short of the drawbridge while it is up or about to go up.
      const bridgeLimit = drawbridgeSpeedLimit(city, curNode, tgtNode, body.position.x, postedCruise, ctx.elapsedTime);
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
      const speedNow = Math.hypot(body.velocity.x, body.velocity.z);
      let playerBlocking = false;
      const roomToPass = ROOM_TO_PASS_M + (body.halfLength ?? body.radius * 1.15) + player.config.halfLength;
      const lookM = Math.max(14, roomToPass + 3);
      if (Math.hypot(pdx, pdz) < lookM + 1) {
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
          const parked = !waits && mayGoRound && Math.abs(pdy) < SAME_LEVEL_M && Math.hypot(player.velocity.x, player.velocity.z) < STANDING_MS;
          if (blockedBy !== 'oncoming') blockedBy = waits ? null : alongP < (parked ? roomToPass + 2 : 10) ? 'player' : blockedBy;
          // Behind someone who is not about to drive off, it leaves itself the room to steer round them. One that is getting out of the way must keep rolling to do it.
          if (!brain.dodging || brain.yieldOffset <= 0) desiredSpeed = Math.min(desiredSpeed, alongP < (parked ? roomToPass : 6.5) ? 0 : postedCruise * 0.35);
        }
      }

      // Anti-gridlock recovery: if stuck dead at a green light, temporarily drain the junction box.
      if (!waitingForBridge && light === 'green' && speedNow < 0.8 && !playerBlocking && brain.yieldTimer <= 0) {
        brain.gridlockSec += ctx.dt;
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

      // Give-way / Yield-to-Player: honk nearby or charging toward car -> pull gently onto clear shoulder or curb/sidewalk apron.
      if (brain.yieldCooldown > 0) brain.yieldCooldown = Math.max(0, brain.yieldCooldown - ctx.dt);
      const honkTrigger =
        playerHonk !== null &&
        Math.abs(playerHonk.y - body.position.y) < 3.0 &&
        Math.hypot(body.position.x - playerHonk.x, body.position.z - playerHonk.z) <= YIELD_HONK_RANGE_M;
      // Someone coming head on: brake and get over to the right at once, where nobody stands and nothing is in the way.
      let gettingOver = false;
      let wayClosed = false;
      const headOn = waitingForBridge ? null : headOnThreat(selfObs, player.position, player.velocity, playerFwd, brain.dodging);
      if (headOn) {
        if (!brain.dodging || brain.yieldOffset > 0) {
          const from = (body.position.x - curNode.x) * rightX + (body.position.z - curNode.z) * rightZ;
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
      }
      const chargeTrigger = detectPlayerYieldTrigger(selfObs, player.position, player.velocity, playerFwd);
      if (headOn) {
        // Dodging, above.
      } else if (onElevated) {
        brain.dodging = false;
        brain.yieldTimer = 0;
        brain.yieldOffset = 0;
      } else if (!waitingForBridge && brain.swerveTimer <= 0 && brain.yieldCooldown <= 0 && (honkTrigger || chargeTrigger !== null)) {
        const hw = edge?.halfWidth ?? 8;
        const safeShift = computeSafeYieldShift(
          city,
          body.position.x,
          body.position.y,
          body.position.z,
          rightX,
          rightZ,
          route.laneOffset,
          hw,
          this.pedPositions,
          this.losScratch,
        );
        brain.yieldTimer = YIELD_DURATION_SEC;
        brain.yieldOffset = safeShift;
      }
      if (brain.yieldTimer > 0) {
        brain.yieldTimer = Math.max(0, brain.yieldTimer - ctx.dt);
        if (brain.yieldTimer === 0) brain.yieldCooldown = YIELD_COOLDOWN_SEC;
        desiredSpeed = Math.min(desiredSpeed, postedCruise * (!brain.dodging ? 0.42 : gettingOver ? DODGE_ROLL_FRACTION : DODGE_SPEED_FRACTION));
        if (brain.yieldTimer === 0) brain.dodging = false;
        if (wayClosed) desiredSpeed = 0;
      } else if (brain.yieldOffset > 0.01) {
        brain.yieldOffset = Math.max(0, brain.yieldOffset - ctx.dt * 2.2);
      } else {
        brain.yieldOffset = 0;
      }

      // Something parked in the lane: after a while, pull out into the next lane and go around it.
      const blockerStill =
        (blockedBy === 'player' && Math.hypot(player.velocity.x, player.velocity.z) < 1.5) || blockedBy === 'traffic';
      brain.stuckSec = blockerStill && brain.swerveTimer === 0 && brain.yieldTimer === 0 ? brain.stuckSec + ctx.dt : 0;
      const toStop = toJunction - stopM;
      const patienceSec = blockedBy === 'traffic' ? profile.swerve.afterTrafficSec : toStop < NEAR_JUNCTION_M ? profile.swerve.afterGreenSec : profile.swerve.afterPlayerSec;
      if (
        mayGoRound &&
        (blockedBy === 'player' || blockedBy === 'traffic') &&
        brain.stuckSec >= patienceSec &&
        this.canGoRound(selfObs, segUx, segUz, player, toStop, lookM, profile.swerve)
      ) {
        brain.swerveTimer = profile.swerve.durationSec;
        brain.stuckSec = 0;
      }

      // Continuous pure-pursuit point along the road lane centerline so cars never cut across curbs or wander out of lane.
      const along = (body.position.x - curNode.x) * segUx + (body.position.z - curNode.z) * segUz;
      const maxCarrot = Math.min(18, Math.max(7.5, (edge?.halfWidth ?? 10) * 1.4));
      const baseCarrot = clamp(8 + speedNow * 0.4, 8, maxCarrot);
      // Back in lane for the junction.
      if (distToCentre < SWERVE_END_M) brain.swerveTimer = 0;
      const isPullingOut = brain.swerveTimer > 0 || brain.yieldOffset > 0.05;
      const carrotDist = brain.dodging ? Math.max(DODGE_AIM_M, speedNow * DODGE_AIM_SEC) : brain.swerveTimer > 0 ? PASS_AIM_M : isPullingOut ? Math.max(baseCarrot, Math.min(14, segLen - along)) : baseCarrot;
      const aheadT = clamp(along + Math.max(carrotDist, 2), 2, segLen);
      let steered = false;
      if (brain.swerveTimer > 0) {
        brain.swerveTimer = Math.max(0, brain.swerveTimer - ctx.dt);
        // Aim a little ahead along the road, one lane to the left of the car's own.
        const lateral = route.laneOffset - profile.swerve.offsetM;
        const pass = Math.min(
          signalSpeedLimit(light, toJunction, postedCruise, stopM),
          postedCruise * profile.swerve.speedFactor,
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
      if (stepHonk(brain.honk, blockedBy, hitByPlayer, ctx.dt, queuePos, id + 1, profile.honk.patience)) {
        const pitch = profile.honk.pitch * (1 + ((id % 3) - 1) * 0.06);
        world.events.send(HonkEvent, new HonkEvent(id, body.position.x, body.position.z, pitch, body.position.y, body.headingRad));
      }

      if (!steered) {
        const effectiveOffset = route.laneOffset + brain.yieldOffset;
        const straight = { x: curNode.x + segUx * aheadT + rightX * effectiveOffset, z: curNode.z + segUz * aheadT + rightZ * effectiveOffset };
        const swing = clamp(effectiveOffset - (body.halfWidth ?? 0.9) + SWING_OVER_M, 0, profile.turning.swingM);
        const curve = brain.yieldOffset < 0.2 ? turnCurveAim(nodes, route, curNode, tgtNode, along, effectiveOffset, halfRoad, carrotDist, swing, profile.turning.swingM > 0 ? minTurnRadiusFor(body) : 0) : null;
        const { x: aimX, z: aimZ } = curve ?? straight;
        const previewNext = route.nextNodeId >= 0 && tgtNode.neighbors.includes(route.nextNodeId) ? nodes[route.nextNodeId] : undefined;
        // Visual amber turn-signal / hazard blinkers.
        if (brain.yieldTimer > 0) {
          brain.signalDir = brain.yieldOffset > 0.2 ? 1 : 2;
        } else if (previewNext && distToCentre < 38) {
          brain.signalDir = turnSignalForAngle(curNode, tgtNode, previewNext);
        } else {
          brain.signalDir = 0;
        }
        steer.seek(aimX, aimZ, desiredSpeed, 2.8, profile.turning.gripAccel);
        laneAfterStreamed(route, nodes, turnSeed, steer, player.position.x, player.position.z, city.halfExtent, this.wayCosts(city, id, route, brain, body));
      } else {
        // Swerving left around a stalled vehicle.
        brain.signalDir = -1;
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
    o.speedMs = Math.hypot(body.velocity.x, body.velocity.z);
    o.halfLength = body.halfLength ?? 2.2;
    obstacles.push(o);
    obstacleOf.set(id, o);
  }
}

const yieldLocalPt = { x: 0, z: 0 };

/** Checks whether a point `(tx, ty, tz)` is clear of solid non-ramp static colliders at car height. */
function isYieldPointClear(
  city: CitySim,
  tx: number,
  ty: number,
  tz: number,
  clearanceM: number,
  scratch: StaticCollider[],
): boolean {
  if (!city.spatialGrid) return true;
  scratch.length = 0;
  const cols = city.spatialGrid.queryRadius(tx, tz, clearanceM + 1.4, scratch);
  const cSq = clearanceM * clearanceM;
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (c.kind !== 'box') continue;
    if (c.max.y <= ty - 0.3 || c.min.y >= ty + 1.8) continue;
    const pt = c.turn ? boxLocalPoint(c.turn, tx, tz, yieldLocalPt) : { x: tx, z: tz };
    const cx = clamp(pt.x, c.min.x, c.max.x);
    const cz = clamp(pt.z, c.min.z, c.max.z);
    const dx = pt.x - cx;
    const dz = pt.z - cz;
    if (dx * dx + dz * dz < cSq) return false;
  }
  return true;
}

/** Fractions of `YIELD_MAX_SHIFT_M` a dodging driver tries, widest first. */
const DODGE_SHIFTS = [1, 0.8, 0.6, 0.45] as const;

/**
 * Picks a safe right-hand lateral yield shift for a civilian car yielding to the player.
 * Prefers pulling slightly onto a clear curb/sidewalk apron (when no pedestrians, poles,
 * walls, or barriers occupy it), then falls back to the outer asphalt shoulder, or 0 to brake in lane.
 */
function computeSafeYieldShift(
  city: CitySim,
  x: number,
  y: number,
  z: number,
  rightX: number,
  rightZ: number,
  laneOffset: number,
  halfWidth: number,
  peds: ReadonlyArray<{ x: number; y: number; z: number }>,
  scratch: StaticCollider[],
): number {
  const curbShift = clamp(halfWidth + YIELD_CURB_EXTRA_M - laneOffset, 0, YIELD_MAX_SHIFT_M);
  const shoulderShift = clamp(halfWidth - 1.5 - laneOffset, 0, YIELD_MAX_SHIFT_M);
  const candidates = curbShift - shoulderShift > 0.25 ? [curbShift, shoulderShift] : [curbShift];

  for (let c = 0; c < candidates.length; c++) {
    const shift = candidates[c];
    if (shift <= 0.25) continue;

    const tx = x + rightX * shift;
    const tz = z + rightZ * shift;
    const touchesCurbApron = laneOffset + shift > halfWidth - 0.5;

    // ESRB "E" pedestrian safety: never pull onto a curb/sidewalk apron near any pedestrian.
    if (touchesCurbApron) {
      let pedNearby = false;
      const pedClearSq = YIELD_PED_CLEAR_M * YIELD_PED_CLEAR_M;
      for (let i = 0; i < peds.length; i++) {
        const p = peds[i];
        if (Math.abs(p.y - y) >= 2.5) continue;
        const dx = p.x - tx;
        const dz = p.z - tz;
        if (dx * dx + dz * dz < pedClearSq) {
          pedNearby = true;
          break;
        }
      }
      if (pedNearby) continue;
    }

    // Check both midpoint (guards against crossing a narrow barrier) and target spot.
    const mx = x + rightX * (shift * 0.55);
    const mz = z + rightZ * (shift * 0.55);
    if (!isYieldPointClear(city, tx, y, tz, 1.8, scratch)) continue;
    if (shift > 1.2 && !isYieldPointClear(city, mx, y, mz, 1.2, scratch)) continue;

    return shift;
  }

  return 0;
}

/** Boxers this near their places have the player between them. */
const IN_PLACE_M = 2.5;
/** A cop keeps its place in the team until it is this many times `team.rangeM` away. */
const KEEPS_PLACE = 1.3;
/** A cop has the player ahead of its nose from this cosine up. */
const NOSE_TO_COS = 0.5;
/** It rolls back no faster than this to leave a gap, m/s. */
const BACK_OFF_MS = 1.2;
/** Another cop this near the line to the player is in the way. */
const COP_QUEUE_WIDTH_M = 2.6;

/** Beside the rear wheel to within this, the cop turns in. */
const LINED_UP_M = 1.4;

export class PolicePursuitSystem extends System {
  public readonly name = 'PolicePursuitSystem';
  public density = 0.75;
  private tier: DifficultyTier = 'amateur';
  /** The police numbers for this difficulty. */
  public tuning: Readonly<PoliceTuning> = policeTuningFor(this.tier);
  /** Picks how each roadblock stands; seeded, so runs repeat. */
  public random: () => number = createRng(1);
  public anyChasing = false;
  /** They are after the player, but none of them sees where they are. */
  public searching = false;
  /** Seconds since a cop last saw the player, and where that was and which way they went. */
  private hiddenSec = 0;
  private seenX = 0;
  private seenY = 0;
  private seenZ = 0;
  private seenVx = 0;
  private seenVz = 0;
  private readonly eye = vec3.create();
  private readonly gaze = vec3.create();
  private readonly place = { x: 0, y: 0, z: 0 };
  /** Escalating pursuit heat level (0 patrol, 1 pursuit, 2 tactical flank/PIT, 3 roadblocks). */
  public heatLevel: PoliceHeatLevel = 0;
  /** The roadblock currently set up ahead of the player, if any. */
  public roadblock: ActiveRoadblock | null = null;
  /**
   * Set while an escape mission is current: this many cops hunt the player
   * from the moment the mission starts, interceptor or not.
   */
  public escape: { copCount: number; started: boolean } | null = null;
  /** Seconds until the next roadblock may be set up. */
  private roadblockCooldown = 4;
  /** Seconds left in which nobody rams a player who just broke through one. */
  private noPinSec = 0;
  /** Who follows the player, and who boxes them in from the left and the right; -1 for nobody. */
  private tail = -1;
  private readonly boxers: [number, number] = [-1, -1];
  /** Seconds the two at the sides have been squeezing, and until they may again. */
  private squeezeSec = 0;
  private squeezeRestSec = 0;
  /** The cop trying to nudge the player's rear wheel: since when, and turning in for how long. */
  private nudge: { cop: number; ageSec: number; turnInSec: number } | null = null;
  private nudgeRestSec = 0;
  private readonly frame: TeamFrame = { x: 0, z: 0, dirX: 0, dirZ: 0, speedMs: 0 };
  /** A cop can catch the player now (see PoliceBustSystem): it pulls up beside a stopped car instead of ramming it. */
  public mayArrest = false;
  /** The player is busted: every cop on the chase stands still. */
  public arresting = false;
  /** Seconds left in which nobody minds what the player does. */
  private calmSec = 0;
  /** The player's camera, so no cop is moved into or out of view. */
  public frustum: VelocityCameraFrustum | null = null;
  private readonly sightScratch: StaticCollider[] = [];
  private chaseAgeSec = 0;
  private recentImpactTimer = 0;
  private readonly nearby: StaticCollider[] = [];
  /** Every active AI vehicle, for a patrolling cop to queue behind (see followSpeedLimit). */
  private readonly obstacles: TrafficObstacle[] = [];
  private readonly obstacleOf = new Map<number, TrafficObstacle>();
  private readonly obstaclePool: TrafficObstacle[] = [];
  /** Everyone crossing a road right now. */
  private readonly crossers: PersonOnRoad[] = [];
  private readonly chaseCandidates: ChaseRoleCandidate[] = [];
  private readonly otherCopCoords: Array<{ x: number; z: number }> = [];
  /** The player has stopped, and has not driven off since; never in an escape. */
  private playerStands = false;
  /** Reused for the direct-seek waypoint, so a chase step allocates nothing. */
  private readonly leadPoint = { x: 0, z: 0 };

  public get difficulty(): DifficultyTier {
    return this.tier;
  }

  public set difficulty(tier: DifficultyTier) {
    this.tier = tier;
    this.tuning = policeTuningFor(tier);
  }

  /** Ends every chase, and starts none for `sec` seconds. */
  public standDown(sec: number): void {
    this.calmSec = sec;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    const players = world.query(PlayerVehicleComponent);
    if (!cityRes || players.length === 0) return;

    const { city } = cityRes;
    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const missions = world.getResource(MissionResource)?.manager;
    // Won or lost, an escape's cops go back to the usual rules.
    const escape = !missions || missions.eventRunning ? this.escape : null;
    this.calmSec = Math.max(0, this.calmSec - ctx.dt);
    const missionState = missions?.state ?? 'active';
    const policeImmune = (player.config.archetypeId === 'interceptor_gt' || this.calmSec > 0) && !escape;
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
        p.heatTimer = this.tuning.escape.hiddenSec;
      }
    }
    collectCrossers(world, ctx.dt, this.crossers);
    let chasingNow = false;
    let felt = false;
    this.noPinSec = Math.max(0, this.noPinSec - ctx.dt);
    const loseAfter = escape ? this.tuning.escape.hiddenSec : this.tuning.lose.hiddenSec[Math.max(1, this.heatLevel) - 1];
    this.recentImpactTimer = Math.max(0, this.recentImpactTimer - ctx.dt);

    // Pre-pass: update chase triggers, heat timers, and dynamically assign tactical roles.
    this.chaseCandidates.length = 0;
    this.otherCopCoords.length = 0;
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      const state = world.requireComponent(id, ActiveComponent);
      state.active = i < activeQuota;
      if (!state.active || p.wrecked) {
        p.chasing = false;
        p.roadblock = false;
        p.role = 'patrol';
        p.searchTimer = 0;
        continue;
      }
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body } = kin;
      this.otherCopCoords.push({ x: body.position.x, z: body.position.z });
      const distToPlayer = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z);
      const impactMs = impactSpeed(impacts, id);
      const hitPlayer = impactMs > 0;
      if (hitPlayer) kin.vehicle?.applyDamageImpulse(impactMs * this.tuning.wreck.hitFactor);
      p.ramCooldown = Math.max(0, p.ramCooldown - ctx.dt);

      if (escapeWaiting && i < escapeCops) continue;

      const range = escape ? this.tuning.escape.sightM : this.tuning.sight.rangeM;
      this.look(city, p, body, player, distToPlayer < (p.chasing || p.roadblock ? range : this.tuning.notice.rangeM), ctx.dt);

      if (policeImmune) {
        p.chasing = false;
        p.heatTimer = 0;
        p.searchTimer = 0;
        p.role = 'patrol';
      } else {
        if (hitPlayer) {
          if (p.chasing && impactMs > this.tuning.chase.ramMs) p.ramCooldown = this.tuning.chase.ramRecoverSec;
          if (this.nudge?.cop === id) this.endNudge();
          if (p.roadblock) this.noPinSec = this.tuning.roadblock.noPinSec;
          p.chasing = true;
          p.roadblock = false;
          p.heatTimer = loseAfter;
          // It knows who that was, walls or not.
          felt = true;
          this.recentImpactTimer = 5.0;
        }
        const reckless = playerSpeed > this.tuning.notice.speedMs || player.lastImpactDeltaV > this.tuning.notice.bumpMs;
        if (!p.chasing && !p.roadblock && p.seesPlayer && reckless && distToPlayer < this.tuning.notice.rangeM) {
          p.chasing = true;
          p.heatTimer = loseAfter;
        }
        if ((p.chasing || p.roadblock) && p.seesPlayer) felt = true;
      }
    }

    // One cop who sees the player tells the others; with nobody seeing them, the clock runs.
    // A chase starts from where the player is then, seen or not.
    if (felt || !this.anyChasing) {
      this.hiddenSec = 0;
      this.seenX = player.position.x;
      this.seenY = player.position.y;
      this.seenZ = player.position.z;
      this.seenVx = player.velocity.x;
      this.seenVz = player.velocity.z;
    } else {
      this.hiddenSec += ctx.dt;
    }
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (!world.requireComponent(id, ActiveComponent).active || p.wrecked || (escapeWaiting && i < escapeCops)) continue;
      if (!policeImmune) {
        const { position } = world.requireComponent(id, KinematicBodyComponent).body;
        const distToPlayer = Math.hypot(player.position.x - position.x, player.position.z - position.z);
        if (p.chasing) {
          p.offRoute = true;
          if (felt) {
            p.heatTimer = Math.max(p.heatTimer, loseAfter);
            p.searchLeg = 0;
            if (!escape && distToPlayer > this.tuning.sight.dropOutM) {
              p.chasing = false;
              p.heatTimer = 0;
            }
          } else {
            p.heatTimer = Math.max(0, Math.min(p.heatTimer, loseAfter) - ctx.dt);
            if (p.heatTimer <= 0) {
              p.chasing = false;
              p.searchTimer = this.tuning.lose.lingerSec;
            }
          }
        }
        if (p.chasing && !p.roadblock) {
          // One on another level is out of the team's reach, however near on the map.
          const reachM = distToPlayer + (Math.abs(player.position.y - position.y) > LEVEL_APART_M ? this.tuning.team.rangeM * KEEPS_PLACE : 0);
          this.chaseCandidates.push({ id, dist: reachM, inSight: p.playerInSight });
        } else if (p.roadblock) {
          p.role = 'blocker';
        } else {
          p.role = 'patrol';
        }
      }
    }

    // Shoved along by a cop, a car nobody drives still counts as standing.
    const pedals = world.getComponent(players[0], VehicleInputComponent)?.inputs;
    const driving = pedals !== undefined && (pedals.throttle > 0.1 || (pedals.brake > 0.1 && player.forwardSpeedMs < 0));
    this.playerStands = !escape && (playerSpeed < this.tuning.bust.speedMs || (this.playerStands && !driving));

    const assignedRoles = assignPursuitRoles(this.chaseCandidates);
    if (this.chaseCandidates.length > 0 && !policeImmune) {
      this.chaseAgeSec += ctx.dt;
    } else {
      this.chaseAgeSec = Math.max(0, this.chaseAgeSec - ctx.dt * 2.5);
    }
    this.heatLevel = policeImmune
      ? 0
      : computeHeatLevel(this.chaseCandidates.length, this.chaseAgeSec, playerSpeed, this.recentImpactTimer > 0, this.tuning.heat);

    this.updateRoadblock(world, cops, player, ctx.dt);
    const teamed = felt && this.updateTeam(world, player, playerSpeed, ctx.dt);
    if (!teamed) {
      this.squeezeSec = 0;
      this.nudge = null;
      this.tail = this.boxers[0] = this.boxers[1] = -1;
    }
    collectObstacles(world, this.obstacles, this.obstacleOf, this.obstaclePool);

    let flankIndex = 0;
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const p = world.requireComponent(id, PoliceBrainComponent);
      const route = world.requireComponent(id, RouteFollowerComponent);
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
        const inTeam = id === this.tail || id === this.boxers[0] || id === this.boxers[1];
        if (!inTeam) p.role = assignedRoles.get(id) ?? 'primary';
        const straight = sameLevel && distToPlayer < this.tuning.bust.brakeFromM && this.straightThere(city, p, body.position, player.position, ctx.dt);
        // Round a car that stands still they stop and wait; in an escape they go for it.
        const roomM = this.playerStands && sameLevel ? this.roomToPlayer(world, cops, id, body, player.position, distToPlayer) : Infinity;
        // Once there it stays, until the player drives off or is well clear.
        p.holding = this.playerStands && sameLevel && roomM < (p.holding ? this.tuning.bust.rangeM - this.tuning.bust.pullUpM : 0);
        if (this.arresting || p.holding) {
          this.holdBeside(body, world.requireComponent(id, KinematicBodyComponent), player.position, distToPlayer, steer);
          continue;
        }
        if (this.playerStands && straight && felt) {
          // Up to a stopped car, braking for it: at full tilt the cop would fly past and have to come round again.
          const left = Math.max(0, roomM);
          steer.seek(player.position.x, player.position.z, this.tuning.bust.creepMs + Math.sqrt(2 * this.tuning.bust.brakeMs2 * left), 3.2, CHASE_CORNER_ACCEL);
          continue;
        }
        const baseSpeed = this.tuning.chase.speedMs;
        const chaseSpeed = baseSpeed * this.tuning.chase.heatFactor[Math.max(1, this.heatLevel) - 1];
        if (!felt) {
          const place = this.searchPlace(city, p, i, body, ctx.dt);
          const wp = this.chaseWaypoint(city, p, body.position.x, body.position.y, body.position.z, body.headingRad, Math.hypot(body.velocity.x, body.velocity.z), place.x, place.y, place.z, ctx.dt);
          steer.seek(wp.x, wp.z, this.tuning.search.speedMs, 3.2, CHASE_CORNER_ACCEL);
          continue;
        }
        p.lastKnownX = player.position.x;
        p.lastKnownY = player.position.y;
        p.lastKnownZ = player.position.z;
        if (teamed && sameLevel && (inTeam || distToPlayer < this.tuning.team.rangeM) && this.driveInTeam(city, id, p, body, chaseSpeed, steer, ctx.dt)) continue;
        // Straight at the player across pavement and grass is fine; across the river is not.
        const ramX = player.position.x + player.velocity.x * 0.12;
        const ramZ = player.position.z + player.velocity.z * 0.12;
        const closeIn = straight && distToPlayer < this.tuning.chase.ramRangeM && !crossesWater(city, body.position.x, body.position.z, ramX, ramZ);

        if (closeIn && (p.ramCooldown > 0 || this.noPinSec > 0)) {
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
          steer.seek(ramX, ramZ, baseSpeed * this.tuning.chase.lungeFactor, 4.6, CHASE_CORNER_ACCEL);
        } else {
          let goalX = player.position.x + player.velocity.x * 0.4;
          let goalZ = player.position.z + player.velocity.z * 0.4;
          if (p.role === 'flanker' && this.heatLevel >= 2 && distToPlayer > this.tuning.chase.ramRangeM * 0.7) {
            const sideSign: 1 | -1 = flankIndex++ % 2 === 0 ? 1 : -1;
            const flank = flankInterceptPoint(player.position.x, player.position.z, player.velocity.x, player.velocity.z, sideSign, this.heatLevel);
            if (!crossesWater(city, body.position.x, body.position.z, flank.x, flank.z)) {
              goalX = flank.x;
              goalZ = flank.z;
            }
          }
          const wp = this.chaseWaypoint(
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
          const wp = this.chaseWaypoint(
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
      } else {
        if (p.offRoute) resumePatrol(city.roadGraph, route, body.position);
        p.offRoute = false;
        // Keep idle police evenly spaced around the player's city bubble instead of clumping or wandering far away (off-camera).
        if (city.halfExtent >= 700 && distToPlayer > 480) {
          const nodes = city.roadGraph.nodes;
          if (nodes.length > 0) {
            const seed = i * 19 + Math.floor(ctx.elapsedTime * 3);
            const cand = pickSpacedPatrolNode(nodes, player.position.x, player.position.z, 190, 380, this.otherCopCoords, 120, seed);
            if (cand && isPatrolNode(cand) && !isSpotVisibleToPlayer(city, this.frustum, player.position.x, player.position.z, cand.x, cand.z, this.sightScratch)) {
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
                route.nextNodeId = -1;
                route.prevNodeId = -1;
                world.requireComponent(id, KinematicBodyComponent).capturePrev();
              }
            }
          }
        }
        this.patrol(id, city, route, body.position.x, body.position.z, i, ctx.elapsedTime, steer, body);
      }
    }

    this.anyChasing = chasingNow;
    this.searching = chasingNow && !felt;
  }

  /** Whether nothing solid or wet is between a cop and the player near it, looked at every so often. */
  private straightThere(city: CitySim, p: PoliceBrainComponent, at: Readonly<Vec3>, player: Readonly<Vec3>, dt: number): boolean {
    p.straightCheckSec -= dt;
    if (p.straightCheckSec > 0) return p.straightClear;
    p.straightCheckSec = this.tuning.sight.checkSec;
    const low = Math.max(0, Math.min(at.y, player.y) - DEFAULT_RIDE_M);
    const high = Math.max(0, Math.max(at.y, player.y) - DEFAULT_RIDE_M);
    const reach = Math.hypot(player.x - at.x, player.z - at.z) / 2 + 2;
    const cols = city.spatialGrid.queryRadius((at.x + player.x) / 2, (at.z + player.z) / 2, reach, this.nearby);
    p.straightClear = lineOfSightClear(cols, at.x, at.z, player.x, player.z, low, high) && !crossesWater(city, at.x, at.z, player.x, player.z, high + DEFAULT_RIDE_M) && staysOnLevel(city, at.x, at.y, at.z, player.x, player.y, player.z);
    return p.straightClear;
  }

  /** Metres a cop can still drive towards a player who stands still: up to them, or to the cop who got there before it. */
  private roomToPlayer(world: ECSWorld, cops: readonly EntityId[], me: EntityId, body: Readonly<AgentPhysicsBody>, player: Readonly<Vec3>, dist: number): number {
    let room = dist - this.tuning.bust.pullUpM;
    if (dist > this.tuning.bust.brakeFromM) return room;
    const toX = (player.x - body.position.x) / dist;
    const toZ = (player.z - body.position.z) / dist;
    for (const id of cops) {
      if (id === me || !world.requireComponent(id, ActiveComponent).active) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const dx = position.x - body.position.x;
      const dz = position.z - body.position.z;
      const along = dx * toX + dz * toZ;
      if (along <= 0 || along > dist || Math.abs(dx * toZ - dz * toX) > COP_QUEUE_WIDTH_M) continue;
      room = Math.min(room, along - this.tuning.bust.pullUpM);
    }
    return room;
  }

  /** Waits beside a player who stands still, with a gap left to drive off through. */
  private holdBeside(body: Readonly<AgentPhysicsBody>, kin: KinematicBodyComponent, player: Readonly<Vec3>, dist: number, steer: SteeringComponent): void {
    steer.stop();
    if (this.arresting || dist >= this.tuning.bust.backOffM || dist < 0.1) return;
    const ahead = (-Math.sin(body.headingRad) * (player.x - body.position.x) - Math.cos(body.headingRad) * (player.z - body.position.z)) / dist;
    // Only as fast as it can stop by itself: a car told to wait does not brake while rolling back.
    if (ahead < NOSE_TO_COS || Math.hypot(body.velocity.x, body.velocity.z) > BACK_OFF_MS) return;
    steer.seek(player.x, player.z, 1, 3.2);
    kin.reverseSec = Math.max(kin.reverseSec, 0.1);
  }

  /** Has the cops round the player work together, if the chase is hot and fast enough: who boxes in from where, and when to squeeze or nudge. */
  private updateTeam(world: ECSWorld, player: { position: Vec3; velocity: Vec3 }, speed: number, dt: number): boolean {
    this.squeezeRestSec = Math.max(0, this.squeezeRestSec - dt);
    this.nudgeRestSec = Math.max(0, this.nudgeRestSec - dt);
    if (this.heatLevel < this.tuning.team.minHeat || speed < this.tuning.team.minSpeedMs || this.arresting) return false;
    const f = this.frame;
    f.x = player.position.x;
    f.z = player.position.z;
    f.dirX = player.velocity.x / speed;
    f.dirZ = player.velocity.z / speed;
    f.speedMs = speed;

    // Everyone keeps their job until they fall away: the nearest cop changes all the time while they jostle for places.
    const near = this.chaseCandidates.filter((c) => c.dist < this.tuning.team.rangeM).sort((a, b) => a.dist - b.dist);
    const stays = (id: number): boolean => this.chaseCandidates.some((c) => c.id === id && c.dist < this.tuning.team.rangeM * KEEPS_PLACE);
    if (!stays(this.tail)) this.tail = near.find((c) => c.id !== this.boxers[0] && c.id !== this.boxers[1])?.id ?? -1;
    for (const k of [0, 1] as const) if (this.boxers[k] === this.tail || !stays(this.boxers[k])) this.boxers[k] = -1;
    for (const { id } of near) {
      if (id === this.tail || id === this.boxers[0] || id === this.boxers[1]) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      // The side it is on, if that is free.
      const side = inTeamFrame(f, position.x, position.z).rightM < 0 ? 0 : 1;
      if (this.boxers[side] < 0) this.boxers[side] = id;
      else if (this.boxers[1 - side] < 0) this.boxers[1 - side] = id;
    }
    if (this.tail >= 0) world.requireComponent(this.tail, PoliceBrainComponent).role = 'primary';
    let inPlace = 0;
    for (const k of [0, 1] as const) {
      const id = this.boxers[k];
      if (id < 0) continue;
      const p = world.requireComponent(id, PoliceBrainComponent);
      p.role = 'flanker';
      p.side = k === 0 ? -1 : 1;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const at = inTeamFrame(f, position.x, position.z);
      const place = teamPlace('box', p.side, this.tuning);
      if (Math.abs(at.alongM - place.alongM) < IN_PLACE_M && Math.abs(at.rightM - place.rightM) < IN_PLACE_M) inPlace++;
    }
    if (this.squeezeSec > 0) {
      this.squeezeSec += dt;
      if (inPlace === 0 || this.squeezeSec > this.tuning.team.squeezeSec) {
        this.squeezeSec = 0;
        this.squeezeRestSec = this.tuning.team.squeezeAgainSec;
      }
    } else if (inPlace === 2 && this.squeezeRestSec <= 0 && this.noPinSec <= 0) {
      this.squeezeSec = dt;
    }

    if (this.nudge) {
      this.nudge.ageSec += dt;
      if (this.nudge.cop !== this.tail || this.nudge.ageSec > this.tuning.nudge.maxSec || this.nudge.turnInSec > this.tuning.nudge.turnInSec) this.endNudge();
    } else if (this.tail >= 0 && this.nudgeRestSec <= 0 && this.squeezeSec === 0 && this.noPinSec <= 0) {
      const { position } = world.requireComponent(this.tail, KinematicBodyComponent).body;
      const at = inTeamFrame(f, position.x, position.z);
      if (at.alongM < 0 && at.alongM > -this.tuning.team.followM * 1.6) {
        world.requireComponent(this.tail, PoliceBrainComponent).side = at.rightM > 0 ? 1 : -1;
        this.nudge = { cop: this.tail, ageSec: 0, turnInSec: 0 };
      }
    }
    return true;
  }

  private endNudge(): void {
    this.nudge = null;
    this.nudgeRestSec = this.tuning.nudge.againSec;
  }

  /** Steers a cop near the player to its place in the team. False when something solid is in the way. */
  private driveInTeam(city: CitySim, id: number, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, topMs: number, steer: SteeringComponent, dt: number): boolean {
    const f = this.frame;
    const { x, y, z } = body.position;
    const ownMs = Math.hypot(body.velocity.x, body.velocity.z);
    let move: TeamMove = 'follow';
    if (id !== this.tail && id !== this.boxers[0] && id !== this.boxers[1]) move = 'reserve';
    else if (p.role === 'flanker') move = this.squeezeSec > 0 ? 'squeeze' : this.squeezeRestSec > 0 ? 'rest' : 'box';
    else if (this.nudge?.cop === id) {
      const at = inTeamFrame(f, x, z);
      const place = teamPlace('lineUp', p.side, this.tuning);
      if (this.nudge.turnInSec > 0 || (Math.abs(at.alongM - place.alongM) < LINED_UP_M && Math.abs(at.rightM - place.rightM) < LINED_UP_M)) this.nudge.turnInSec += dt;
      move = this.nudge.turnInSec > 0 ? 'turnIn' : 'lineUp';
    }
    let aim = teamAim(f, x, z, ownMs, move, p.side, this.tuning);
    p.placeCheckSec -= dt;
    if (p.placeCheckSec <= 0) {
      p.placeCheckSec = this.tuning.sight.checkSec;
      p.placeClear = this.corridorClear(city, x, y, z, aim.x, y, aim.z);
    }
    if (!p.placeClear) {
      // No room at the side: in behind the player, who fits through there.
      aim = teamAim(f, x, z, ownMs, 'follow', p.side, this.tuning);
      if (move === 'follow' || !this.corridorClear(city, x, y, z, aim.x, y, aim.z)) return false;
    }
    steer.seek(aim.x, aim.z, Math.min(aim.speedMs, topMs), 3.6, CHASE_CORNER_ACCEL);
    return true;
  }

  /** Whether a cop sees the player, looked at every so often: near enough, and nothing solid between the two cars. */
  private look(city: CitySim, p: PoliceBrainComponent, body: Readonly<AgentPhysicsBody>, player: { position: Vec3 }, near: boolean, dt: number): void {
    if (!near) {
      p.seesPlayer = false;
      p.lookSec = 0;
      return;
    }
    p.lookSec -= dt;
    if (p.lookSec > 0) return;
    p.lookSec = this.tuning.sight.checkSec;
    vec3.set(this.eye, body.position.x, body.position.y + COP_EYE_M, body.position.z);
    vec3.set(this.gaze, player.position.x - body.position.x, player.position.y - body.position.y, player.position.z - body.position.z);
    const dist = Math.hypot(this.gaze.x, this.gaze.y, this.gaze.z);
    if (dist < 1) {
      p.seesPlayer = true;
      return;
    }
    vec3.scale(this.gaze, this.gaze, 1 / dist);
    const cols = city.spatialGrid.queryRadius((body.position.x + player.position.x) / 2, (body.position.z + player.position.z) / 2, dist / 2 + 2, this.sightScratch);
    p.seesPlayer = raycastWorld(this.eye, this.gaze, dist, cols) === null;
  }

  /** Where a cop looks for a player nobody sees: where they were last seen heading, then junctions ever further round that. */
  private searchPlace(city: CitySim, p: PoliceBrainComponent, index: number, body: Readonly<AgentPhysicsBody>, dt: number): Readonly<Vec3> {
    const { nodes } = city.roadGraph;
    p.searchLegSec += dt;
    const there = Math.hypot(p.lastKnownX - body.position.x, p.lastKnownZ - body.position.z) < SEARCH_REACHED_M;
    if (p.searchLeg === 0 || there || p.searchLegSec > SEARCH_LEG_SEC) {
      let x = this.seenX + this.seenVx * SEARCH_GUESS_SEC;
      let y = this.seenY;
      let z = this.seenZ + this.seenVz * SEARCH_GUESS_SEC;
      if (p.searchLeg > 0) {
        const { startM, growMs, maxM } = this.tuning.search;
        const reach = Math.min(maxM, startM + growMs * this.hiddenSec);
        const angle = Math.atan2(this.seenVz, this.seenVx) + (index + p.searchLeg) * SEARCH_TURN_RAD;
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

  private edgesFor: readonly CityRoadEdge[] | undefined;
  private edges = new Map<string, CityRoadEdge>();

  private edgeBetween(graph: CitySim['roadGraph'], a: number, b: number): CityRoadEdge | undefined {
    if (this.edgesFor !== graph.edges) {
      this.edgesFor = graph.edges;
      this.edges = buildEdgeLookup(graph.edges);
    }
    return this.edges.get(roadEdgeKey(a, b));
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
    body: Readonly<AgentPhysicsBody>,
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
        route.targetNodeId = pickNextNode(patrolWays(tgt), -1, seed);
        route.nextNodeId = -1;
        tgt = nodes[route.targetNodeId];
      } else {
        steer.seek(tgt.x, tgt.z, PATROL_SPEED_MS, 2.6, PATROL_CORNER_ACCEL);
        return;
      }
    }
    const from = nodes[route.currentNodeId];
    const edge = this.edgeBetween(city.roadGraph, from.id, tgt.id);
    const halfRoad = edge?.halfWidth ?? 8;
    route.laneOffset = laneFor(edge, id, route.laneOffset);
    const sx = tgt.x - from.x;
    const sz = tgt.z - from.z;
    const sLen = Math.hypot(sx, sz) || 1;
    const ux = sx / sLen;
    const uz = sz / sLen;
    const laneX = tgt.x - uz * route.laneOffset;
    const laneZ = tgt.z + ux * route.laneOffset;
    if (Math.hypot(laneX - x, laneZ - z) < clamp(halfRoad * 0.85, 6.5, 10.5) && tgt.neighbors.length > 0 && depth < 2) {
      advanceRoute(route, nodes, seed);
      this.patrol(id, city, route, x, z, index, elapsedTime, steer, body, depth + 1);
      return;
    }
    const distToCentre = ((tgt.x - x) * sx + (tgt.z - z) * sz) / sLen;
    const approach = approachOf(city.roadGraph, from.id, tgt.id);
    const junction = approach?.node ?? tgt;
    const light = signalLight(junction, approach?.axis ?? travelAxis(sx, sz, tgt.axisRad), elapsedTime);
    let speed = signalSpeedLimit(light, distToCentre + (approach?.beyondM ?? 0), PATROL_SPEED_MS, approach?.stopM);
    const bridgeLimit = drawbridgeSpeedLimit(city, from, tgt, x, PATROL_SPEED_MS, elapsedTime);
    if (bridgeLimit !== null) speed = Math.min(speed, bridgeLimit);
    // Queue behind the cars ahead, as traffic does.
    if (self) speed = Math.min(speed, followSpeedLimit(self, this.obstacles, PATROL_SPEED_MS));
    speed = Math.min(speed, turnSpeedLimit(nodes, route, from, tgt, distToCentre, halfRoad, body.headingRad, DEFAULT_TRAFFIC_PROFILE.turning));
    if (self) speed = Math.min(speed, crossersSpeedLimit(nodes, route, from, tgt, distToCentre, self, body, steer, this.crossers, PATROL_SPEED_MS));
    const along = (x - from.x) * ux + (z - from.z) * uz;
    const carrot = clamp(8 + Math.hypot(body.velocity.x, body.velocity.z) * 0.4, 8, 16);
    const aheadT = clamp(along + carrot, 2, sLen);
    const curve = turnCurveAim(nodes, route, from, tgt, along, route.laneOffset, halfRoad, carrot);
    steer.seek(
      curve?.x ?? from.x + ux * aheadT - uz * route.laneOffset,
      curve?.z ?? from.z + uz * aheadT + ux * route.laneOffset,
      speed,
      2.6,
      PATROL_CORNER_ACCEL,
    );
    laneAfter(route, nodes, seed, steer);
  }

  /** Whether a car can drive straight from a to b (heights are the cars'): at one level, with nothing solid or wet between. */
  private corridorClear(city: CitySim, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    if (Math.abs(by - ay) > SAME_ROAD_M) return false;
    const low = Math.max(0, Math.min(ay, by) - DEFAULT_RIDE_M);
    const high = Math.max(0, Math.max(ay, by) - DEFAULT_RIDE_M);
    const midX = (ax + bx) * 0.5;
    const midZ = (az + bz) * 0.5;
    const reach = Math.hypot(bx - ax, bz - az) * 0.5 + 4;
    const cols = city.spatialGrid.queryRadius(midX, midZ, reach, this.nearby);
    const len = Math.hypot(bx - ax, bz - az) || 1;
    const ox = (-(bz - az) / len) * CAR_HALF_LANE_M;
    const oz = ((bx - ax) / len) * CAR_HALF_LANE_M;
    return (
      lineOfSightClear(cols, ax, az, bx, bz, low, high) &&
      lineOfSightClear(cols, ax + ox, az + oz, bx + ox, bz + oz, low, high) &&
      lineOfSightClear(cols, ax - ox, az - oz, bx - ox, bz - oz, low, high) &&
      !crossesWater(city, ax, az, bx, bz, (ay + by) / 2) &&
      staysOnLevel(city, ax, ay, az, bx, by, bz)
    );
  }

  /** Steer cleanly around stopped civilian cars blocking a pursuing cop's path while respecting buildings & water. */
  private weaveTraffic(city: CitySim, x: number, y: number, z: number, headingRad: number, target: { x: number; z: number }): { x: number; z: number } {
    if (y > 2.2) return target;
    const tx = target.x - x;
    const tz = target.z - z;
    const tDist = Math.hypot(tx, tz);
    if (tDist < 6) return target;
    const ux = tx / tDist;
    const uz = tz / tDist;
    const rx = -uz;
    const rz = ux;

    let nearestAlong = Infinity;
    let nearestLat = 0;
    for (let i = 0; i < this.obstacles.length; i++) {
      const o = this.obstacles[i];
      if (Math.abs((o.y ?? 0) - y) > 2.5) continue;
      if ((o.speedMs ?? 0) > 12) continue;
      const dx = o.x - x;
      const dz = o.z - z;
      if (dx * dx + dz * dz < 1.5) continue; // self
      const along = dx * ux + dz * uz;
      if (along <= 1.5 || along >= Math.min(24, tDist - 2)) continue;
      const lat = dx * rx + dz * rz;
      if (Math.abs(lat) < 2.6 && along < nearestAlong) {
        nearestAlong = along;
        nearestLat = lat;
      }
    }
    if (!Number.isFinite(nearestAlong)) return target;

    const preferredSign = nearestLat >= 0 ? -1 : 1;
    for (const sign of [preferredSign, -preferredSign]) {
      const probeDist = Math.min(nearestAlong + 6, tDist);
      const wx = x + ux * probeDist + rx * (3.9 * sign);
      const wz = z + uz * probeDist + rz * (3.9 * sign);
      if (Math.cos(headingRad - Math.atan2(-(wx - x), -(wz - z))) > -0.2 && this.corridorClear(city, x, y, z, wx, y, wz)) {
        this.leadPoint.x = wx;
        this.leadPoint.z = wz;
        return this.leadPoint;
      }
    }
    return target;
  }

  /**
   * Where a chasing cop steers: straight at the player while nothing stands
   * in between, or string-pulling shortcuts across open parks/plazas when following
   * a road route, weaving around stalled traffic and respecting red lights only on patrol.
   */
  private chaseWaypoint(
    city: CitySim,
    p: PoliceBrainComponent,
    x: number,
    y: number,
    z: number,
    headingRad: number,
    speed: number,
    leadX: number,
    leadY: number,
    leadZ: number,
    dt: number,
  ): { x: number; z: number } {
    p.sightCheckSec -= dt;
    if (p.sightCheckSec <= 0) {
      p.sightCheckSec = this.tuning.sight.checkSec;
      const inSight = this.corridorClear(city, x, y, z, leadX, leadY, leadZ);
      if (!inSight && p.playerInSight) p.replanSec = 0;
      p.playerInSight = inSight;
    }
    this.leadPoint.x = leadX;
    this.leadPoint.z = leadZ;
    if (p.playerInSight) {
      p.route.length = 0;
      return this.weaveTraffic(city, x, y, z, headingRad, this.leadPoint);
    }
    p.replanSec -= dt;
    if (p.replanSec <= 0 || p.routeIndex >= p.route.length) {
      p.replanSec = CHASE_REPLAN_SEC;
      p.route = planRoadRoute(city.roadGraph, x, z, leadX, leadZ, 1, { from: y - DEFAULT_RIDE_M, to: leadY - DEFAULT_RIDE_M });
      p.routeIndex = 0;
    }
    let wp = p.route[p.routeIndex];
    while (p.routeIndex < p.route.length - 1 && Math.hypot(wp.x - x, wp.z - z) < waypointRadius(CHASE_WAYPOINT_RADIUS, speed)) {
      wp = p.route[++p.routeIndex];
    }
    // Diagonal shortcut / string-pull across open plazas, parks & alleys when on street level.
    if (y < 2.2 && p.route.length > p.routeIndex + 1) {
      const maxJump = Math.min(p.route.length - 1, p.routeIndex + 3);
      for (let k = maxJump; k > p.routeIndex; k--) {
        const cand = p.route[k];
        if (Math.hypot(cand.x - x, cand.z - z) <= 130 && this.corridorClear(city, x, y, z, cand.x, (cand.y ?? 0) + DEFAULT_RIDE_M, cand.z)) {
          p.routeIndex = k;
          wp = cand;
          break;
        }
      }
    }
    return this.weaveTraffic(city, x, y, z, headingRad, wp ?? this.leadPoint);
  }

  /**
   * Roadblocks: while a chase is on, out-of-sight patrol cars park across the
   * street the player is fleeing down, short of the next junction, as many as
   * it takes to span it with one way through. They join the chase once the player has passed, turned
   * round or stopped in their sight; else it is lifted when the player is long
   * past, the chase ends, or it times out.
   */
  private updateRoadblock(
    world: ECSWorld,
    cops: readonly number[],
    player: { position: { x: number; y: number; z: number }; velocity: { x: number; z: number }; config: { halfWidth: number } },
    dt: number,
  ): void {
    const { city } = world.requireResource(CityResource);
    // Without a camera (a server, a test) nobody is watching.
    const inView = (x: number, z: number): boolean =>
      this.frustum !== null && isSpotVisibleToPlayer(city, this.frustum, player.position.x, player.position.z, x, z, this.sightScratch);
    this.roadblockCooldown = Math.max(0, this.roadblockCooldown - dt);

    const block = this.roadblock;
    if (block) {
      block.age += dt;
      let manned = 0;
      const leave = leavesRoadblock(block.site, player.position, player.velocity, this.tuning);
      for (const id of block.cops) {
        const brain = world.getComponent(id, PoliceBrainComponent);
        if (!brain?.roadblock) continue;
        if (leave && brain.seesPlayer && this.anyChasing) {
          brain.roadblock = false;
          brain.chasing = true;
        } else manned++;
      }
      if (
        !this.anyChasing ||
        manned === 0 ||
        block.age > this.tuning.roadblock.maxSec ||
        distancePastRoadblock(block.site, player.position.x, player.position.z) > this.tuning.roadblock.clearPastM
      ) {
        this.liftRoadblock(world);
      }
      return;
    }

    // What is left of the last one goes once nobody sees it.
    city.roadBarriers?.clearUnseen(inView);
    if (!this.anyChasing || this.searching || this.heatLevel < this.tuning.roadblock.minHeat || this.roadblockCooldown > 0) return;
    // Try again shortly if there's nowhere to put one right now.
    this.roadblockCooldown = 2;
    const speed = Math.hypot(player.velocity.x, player.velocity.z);
    if (speed < 8) return;
    const site = pickRoadblockSite(city.roadGraph, player.position, player.velocity.x, player.velocity.z, this.tuning.roadblock);
    if (!site || inView(site.x, site.z)) return;
    // Not on top of someone driving there.
    if (this.obstacles.some((o) => Math.hypot(o.x - site.x, o.z - site.z) < (site.halfWidth ?? 10) + 4 && Math.abs((o.y ?? 0) - (site.y ?? 0)) < 3)) return;
    const carWidth = 2 * (cops.length > 0 ? (world.requireComponent(cops[0], KinematicBodyComponent).body.halfWidth ?? 0.98) : 0.98);
    const carLength = 2 * (cops.length > 0 ? (world.requireComponent(cops[0], KinematicBodyComponent).body.halfLength ?? 2.2) : 2.2);
    const slots = roadblockSlots(site, { lengthM: carLength, widthM: carWidth }, 2 * player.config.halfWidth, this.tuning.roadblock, this.random);
    if (!slots) return;
    const wanted = slots.length;

    // Prefer dedicated blocker-role units first, then out-of-sight idle patrol cars.
    const available: number[] = [];
    for (const pass of ['blocker', 'patrol'] as const) {
      for (const id of cops) {
        if (available.length === wanted) break;
        if (available.includes(id)) continue;
        if (!world.requireComponent(id, ActiveComponent).active) continue;
        const brain = world.requireComponent(id, PoliceBrainComponent);
        if (brain.roadblock) continue;
        if (pass === 'blocker' ? brain.role !== 'blocker' : brain.chasing) continue;
        const { position } = world.requireComponent(id, KinematicBodyComponent).body;
        if (Math.hypot(position.x - player.position.x, position.z - player.position.z) < this.tuning.roadblock.callInM) continue;
        if (inView(position.x, position.z)) continue;
        available.push(id);
      }
    }
    // Half a roadblock stops nobody.
    if (available.length < wanted) return;

    // Each stands on this road, not on another that passes over or under it.
    const roadY = site.y ?? 0;
    const heights = slots.map((s) => (city.groundHeightAt ? city.groundHeightAt(s.x, s.z, roadY + 0.5) : roadY));
    if (heights.some((h) => Math.abs(h - roadY) > 1)) return;
    for (let i = 0; i < available.length; i++) {
      const id = available[i];
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      body.position.x = slots[i].x;
      body.position.z = slots[i].z;
      body.position.y = (body.rideHeight ?? 0.65) + heights[i];
      body.headingRad = slots[i].headingRad;
      vec3.set(body.velocity, 0, 0, 0);
      body.stunTimer = 0;
      const brain = world.requireComponent(id, PoliceBrainComponent);
      brain.roadblock = true;
      brain.role = 'blocker';
    }
    // Raised roads have rails instead.
    if (city.roadBarriers && Math.abs(roadY) < 0.1) {
      const poses = barriersBeside(site, slots, { lengthM: carLength, widthM: carWidth }, city.roadBarriers.size, this.tuning.roadblock.closeBesideM, this.tuning.roadblock.maxGapM, groundBeside(city));
      city.roadBarriers.setOut(poses);
    }
    this.roadblock = { site, cops: available, age: 0 };
    this.roadblockCooldown = this.heatLevel >= 3 ? this.tuning.roadblock.againTopSec : this.tuning.roadblock.againSec;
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
      resumePatrol(graph, route, body.position);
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
  at: Readonly<Vec3>,
): void {
  const nearest = nearestNodeAt(graph, at.x, at.y - DEFAULT_RIDE_M, at.z);
  if (nearest < 0) return;
  route.currentNodeId = nearest;
  route.targetNodeId = nearest;
  route.prevNodeId = -1;
}

/** The roads on from `tgt` a driver from `cameFrom` would take: not one that doubles back or only leads back, unless that is all there is. */
function gentleWays(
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
  let len = Math.hypot(node.x - from.x, node.z - from.z);
  for (let m = len; m < HAIRPIN_LOOK_M && node.neighbors.length === 2; m += len) {
    const next = nodes[node.neighbors[0] === from.id ? node.neighbors[1] : node.neighbors[0]];
    if (!next || next === at) break;
    [from, node] = [node, next];
    len = Math.hypot(node.x - from.x, node.z - from.z);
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
function collectCrossers(world: ECSWorld, dt: number, out: PersonOnRoad[]): void {
  out.length = 0;
  for (const id of world.query(PedestrianBrainComponent)) {
    const { crossing, walkT, position, prevPosition } = world.requireComponent(id, PedestrianBrainComponent);
    if (!crossing || walkT <= 0 || walkT >= 1) continue;
    out.push({ x: position.x, z: position.z, vx: (position.x - prevPosition.x) / dt, vz: (position.z - prevPosition.z) / dt });
  }
}

type RoadNode = CitySim['roadGraph']['nodes'][number];
type Turning = Readonly<TrafficProfile['turning']>;
/** What going on to a junction costs, 0 for a way as good as any. */
type WayCosts = (to: number) => number;

/** The speed that takes the turn ahead, and the rest of the one just begun, on the road. */
function turnSpeedLimit(nodes: readonly RoadNode[], route: RouteFollowerComponent, cur: RoadNode, tgt: RoadNode, distToCentre: number, halfRoad: number, headingRad: number, turning: Turning): number {
  let limit = Infinity;
  const turnTo = nodes[route.nextNodeId];
  if (turnTo) {
    const corner = trafficCornerSpeed(cur, tgt, turnTo, turning);
    const room = Math.max(0, distToCentre - halfRoad);
    limit = Math.sqrt(corner * corner + 2 * turning.brakeAccel * room);
  }
  const cameFrom = nodes[route.prevNodeId];
  if (cameFrom && Math.hypot(tgt.x - cur.x, tgt.z - cur.z) - distToCentre < TURN_EXIT_M) limit = Math.min(limit, trafficCornerSpeed(cameFrom, cur, tgt, turning));
  // A turn can run over several short pieces of road: it is not done until the car faces along its road.
  const facing = { x: cur.x - Math.sin(headingRad), z: cur.z - Math.cos(headingRad) };
  const off = Math.hypot(tgt.x - cur.x, tgt.z - cur.z) > 0 ? turnAngle({ x: 2 * cur.x - facing.x, z: 2 * cur.z - facing.z }, cur, tgt) : 0;
  if (off > TURN_DONE_RAD) limit = Math.min(limit, cornerSpeed(Math.min(off * 2, Math.PI / 2), turning.cornerAccel));
  return limit;
}

/** The speed that stops short of people crossing the car's path, round the turn as well. */
function crossersSpeedLimit(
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
  const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const via = steer.hasTarget ? { x: steer.targetX, z: steer.targetZ } : body.position;
  return peopleSpeedLimit(self, via, (b.x - a.x) / len, (b.z - a.z) / len, crossers, cruise, body.halfWidth ?? 0.9, body.halfLength ?? 2.2);
}

/** Where to steer on the curve of a turn: the rest of the one just begun, else the one ahead; null on the straight. */
function turnCurveAim(
  nodes: readonly RoadNode[],
  route: RouteFollowerComponent,
  cur: RoadNode,
  tgt: RoadNode,
  along: number,
  laneOffset: number,
  halfRoad: number,
  carrot: number,
  swing = 0,
  radius = 0,
): { x: number; z: number } | null {
  const cameFrom = nodes[route.prevNodeId];
  if (cameFrom && along + carrot * 0.55 < TURN_EXIT_M) {
    const inLen = Math.hypot(cur.x - cameFrom.x, cur.z - cameFrom.z);
    const rest = sampleTurnSpline(cameFrom, cur, tgt, laneOffset, halfRoad, inLen + along, carrot, swing, radius);
    if (rest) return rest;
  }
  const next = tgt.neighbors.includes(route.nextNodeId) ? nodes[route.nextNodeId] : undefined;
  return next ? sampleTurnSpline(cur, tgt, next, laneOffset, halfRoad, along, carrot, swing, radius) : null;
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
  const ways = patrolWays(tgt);
  const next = route.nextNodeId >= 0 && ways.includes(route.nextNodeId) ? route.nextNodeId : pickNextNode(gentleWays(nodes, route.currentNodeId, tgt, ways), route.currentNodeId, seed);
  route.prevNodeId = route.currentNodeId;
  route.currentNodeId = route.targetNodeId;
  route.targetNodeId = next;
  route.nextNodeId = -1;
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
): number {
  const distToPlayer = Math.hypot(tgt.x - playerX, tgt.z - playerZ);
  if (halfExtent < 700 || distToPlayer <= 460 || (seed & 3) === 0) {
    return pickNextNode(gentleWays(nodes, cameFrom, tgt, trafficWays(tgt)), cameFrom, seed, costOf);
  }
  let best = -1;
  let bestDist = Infinity;
  for (const n of gentleWays(nodes, cameFrom, tgt, trafficWays(tgt))) {
    if (n === cameFrom) continue;
    const node = nodes[n];
    if (!node) continue;
    const dist = Math.hypot(node.x - playerX, node.z - playerZ) + costOf(n) * DEAR_WAY_M;
    if (dist < bestDist) {
      bestDist = dist;
      best = n;
    }
  }
  return best >= 0 ? best : pickNextNode(gentleWays(nodes, cameFrom, tgt, trafficWays(tgt)), cameFrom, seed, costOf);
}

function advanceRouteStreamed(
  route: RouteFollowerComponent,
  nodes: CitySim['roadGraph']['nodes'],
  seed: number,
  playerX: number,
  playerZ: number,
  halfExtent: number,
  costOf: WayCosts,
): void {
  const tgt = nodes[route.targetNodeId];
  const next = route.nextNodeId >= 0 && trafficWays(tgt).includes(route.nextNodeId)
    ? route.nextNodeId
    : pickStreamedNode(nodes, tgt, route.currentNodeId, seed, playerX, playerZ, halfExtent, costOf);
  route.prevNodeId = route.currentNodeId;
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
  if (route.nextNodeId < 0 || !patrolWays(tgt).includes(route.nextNodeId)) {
    route.nextNodeId = pickNextNode(gentleWays(nodes, route.currentNodeId, tgt, patrolWays(tgt)), route.currentNodeId, seed);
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

function laneAfterStreamed(
  route: RouteFollowerComponent,
  nodes: CitySim['roadGraph']['nodes'],
  seed: number,
  steer: SteeringComponent,
  playerX: number,
  playerZ: number,
  halfExtent: number,
  costOf: WayCosts,
): void {
  const tgt = nodes[route.targetNodeId];
  if (!tgt || tgt.neighbors.length === 0) return;
  if (route.nextNodeId < 0 || !trafficWays(tgt).includes(route.nextNodeId)) {
    route.nextNodeId = pickStreamedNode(nodes, tgt, route.currentNodeId, seed, playerX, playerZ, halfExtent, costOf);
  }
  const nxt = nodes[route.nextNodeId];
  if (!nxt) return;
  const dx = nxt.x - tgt.x;
  const dz = nxt.z - tgt.z;
  const len = Math.hypot(dx, dz) || 1;
  const into = Math.min(20, len);
  steer.then(
    tgt.x + (dx / len) * into - (dz / len) * route.laneOffset,
    tgt.z + (dz / len) * into + (dx / len) * route.laneOffset,
  );
}

/** True when the straight line between two points runs over open water (the river, away from its bridges). */
export function crossesWater(city: Partial<Pick<CitySim, 'getSurfaceAt'>>, x0: number, z0: number, x1: number, z1: number, y?: number): boolean {
  if (!city.getSurfaceAt) return false; // bare test cities have no surfaces
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.ceil(len / 3));
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    if (city.getSurfaceAt(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, y) === 'water') return true;
  }
  return false;
}

/** Whether a car that drives straight from a to b (heights are the cars') comes out at b's height, not on a ramp it met on the way or below a road it left. */
function staysOnLevel(city: Partial<Pick<CitySim, 'groundHeightAt'>>, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  if (!city.groundHeightAt) return true; // bare test cities are flat
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / LEVEL_LOOK_M));
  let y = ay - DEFAULT_RIDE_M;
  for (let k = 1; k <= n; k++) y = city.groundHeightAt(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, y, LOOK_CLIMB_M);
  return Math.abs(y - (by - DEFAULT_RIDE_M)) < SAME_ROAD_M;
}

/** A corner counts as reached sooner the faster the car comes at it, so it starts turning in time. */
function waypointRadius(base: number, speed: number): number {
  return Math.max(base, speed * 0.75);
}

/** How hard the player and this car hit each other in the last step, m/s; 0 if they did not touch. */
function impactSpeed(impacts: readonly AgentImpactEvent[], entity: number): number {
  let most = 0;
  for (const hit of impacts) if (hit.entity === entity) most = Math.max(most, hit.impactSpeed);
  return most;
}

function hasImpact(impacts: readonly AgentImpactEvent[], entity: number): boolean {
  for (let i = 0; i < impacts.length; i++) if (impacts[i].entity === entity) return true;
  return false;
}

function surfaceFrictionFromCity(city: CitySim, x: number, z: number): number {
  if (!city.getSurfaceAt) return 1.0;
  const surf = city.getSurfaceAt(x, z);
  if (surf === 'sidewalk') return 0.92;
  if (surf === 'grass') return 0.62;
  if (surf === 'water') return 0.35;
  return 1.0;
}

/** Rivals aim a little wide of a gate's middle; and further than this in a step is a reset, not driving. */
const RIVAL_GATES = { slackM: 3.5, anyWay: true };
const RIVAL_JUMP_M = 6;
/** However tight the corner, a rival aims at least this far ahead. */
const RIVAL_AIM_MIN_M = 9;

/**
 * Once an event's result is put away, its cars (rivals, a tailed car) are off
 * the streets as soon as the player can't see them. True when `id` is one of
 * those, gone or still waiting to go.
 */
function leavesUnseen(world: ECSWorld, city: CitySim | undefined, manager: MissionManager, id: EntityId, player: Readonly<Vec3>, scratch: StaticCollider[]): boolean {
  if (manager.eventRunning || manager.resultShown) return false;
  const active = world.requireComponent(id, ActiveComponent);
  const { x, z } = world.requireComponent(id, KinematicBodyComponent).body.position;
  if (active.active && (!city || !isSpotVisibleToPlayer(city, null, player.x, player.z, x, z, scratch))) active.active = false;
  return true;
}

/** The line's sample nearest each gate, looking on from the gate before, as the line may come by a place twice. */
function samplesAtGates(ribbon: TrackRibbon, course: RaceCourse): number[] {
  const { samples } = ribbon;
  let from = 0;
  return course.gates.map((g) => {
    let best = -1;
    let bestDist = Infinity;
    for (let i = from; i < samples.length; i++) {
      const d = Math.hypot(samples[i].cx - g.x, samples[i].cz - g.z);
      if (d < bestDist && d < g.radius + g.reachM + 10) {
        best = i;
        bestDist = d;
      } else if (best >= 0 && d > bestDist + 20) break;
    }
    if (best >= 0) from = best;
    return from;
  });
}

export class RivalRaceSystem extends System {
  public readonly name = 'RivalRaceSystem';
  public difficulty: DifficultyTier = 'amateur';
  /** Off during an online race: the other cars are people, not AI. */
  public enabled = true;

  private ribbonCity: CitySim | null = null;
  private ribbonMissionId = '';
  private ribbonCircuitActive = false;
  private cachedRibbon: TrackRibbon | null = null;
  /** On an open race, the line's sample at each gate; empty on a circuit. */
  private gateSamples: number[] = [];

  private readonly losScratch: StaticCollider[] = [];
  private readonly raceObstacles: DynamicObstacle[] = [];
  private readonly raceObstaclePool: DynamicObstacle[] = [];
  private readonly speedProfiles = new Map<number, TrackSpeedProfile>();

  private getOrBuildRibbon(city: CitySim, mission: ReturnType<MissionResource['manager']['getCurrentMission']>, course: RaceCourse): TrackRibbon | null {
    const circuitActive = Boolean(city.circuitActive);
    if (
      this.cachedRibbon &&
      this.ribbonCity === city &&
      this.ribbonMissionId === mission.id &&
      this.ribbonCircuitActive === circuitActive
    ) {
      return this.cachedRibbon;
    }
    this.ribbonCity = city;
    this.ribbonMissionId = mission.id;
    this.ribbonCircuitActive = circuitActive;
    if (!city.roadGraph || city.roadGraph.nodes.length === 0 || mission.checkpoints.length === 0) {
      this.cachedRibbon = null;
      return null;
    }
    const closed = mission.kind === 'circuit';
    const options: TrackRibbonOptions = {
      closed,
      roadGraph: city.roadGraph,
      spatialGrid: city.spatialGrid,
      stepM: 10,
      getSurfaceGrip: (x, z) => surfaceFrictionFromCity(city, x, z),
    };
    // An open race's line starts at the grid, like the course: one that began at the first junction could be too far off to follow.
    this.cachedRibbon = closed
      ? solveMissionRibbon(city.roadGraph, mission.spawn, mission.checkpoints, options)
      : buildTrackRibbon(course.legs.flatMap((leg, i) => (i === 0 ? leg.points : leg.points.slice(1))), options);
    this.gateSamples = closed ? [] : samplesAtGates(this.cachedRibbon, course);
    return this.cachedRibbon;
  }

  private collectDynamicObstacles(world: ECSWorld, player: PlayerVehicleComponent['vehicle']): void {
    const out = this.raceObstacles;
    const pool = this.raceObstaclePool;
    out.length = 0;

    const pushObs = (
      id: number,
      x: number,
      y: number,
      z: number,
      vx: number,
      vz: number,
      radius: number,
      headingRad: number,
    ) => {
      let o = pool[out.length];
      if (!o) {
        o = { id: 0, x: 0, y: 0, z: 0, vx: 0, vz: 0, radius: 1.8, headingRad: 0 };
        pool.push(o);
      }
      o.id = id;
      o.x = x;
      o.y = y;
      o.z = z;
      o.vx = vx;
      o.vz = vz;
      o.radius = radius;
      o.headingRad = headingRad;
      out.push(o);
    };

    const pRadius = Math.max(1.5, (player.config.halfLength + player.config.halfWidth) * 0.52);
    pushObs(
      -1,
      player.position.x,
      player.position.y,
      player.position.z,
      player.velocity.x,
      player.velocity.z,
      pRadius,
      vehicleHeading(player),
    );

    const vehicles = world.query(KinematicBodyComponent, SteeringComponent, ActiveComponent);
    for (let i = 0; i < vehicles.length; i++) {
      const id = vehicles[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      if (world.hasComponent(id, PedestrianBrainComponent)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      pushObs(
        id,
        body.position.x,
        body.position.y,
        body.position.z,
        body.velocity.x,
        body.velocity.z,
        body.radius,
        body.headingRad,
      );
    }
  }

  private isVisibleToPlayer(city: CitySim, px: number, pz: number, ax: number, az: number): boolean {
    const dist = Math.hypot(ax - px, az - pz);
    if (dist > 165) return false;
    if (!city.spatialGrid) return dist <= 120;
    this.losScratch.length = 0;
    const cols = city.spatialGrid.queryRadius((px + ax) * 0.5, (pz + az) * 0.5, dist * 0.5 + 4, this.losScratch);
    return lineOfSightClear(cols, px, pz, ax, az);
  }

  /** Works out the racing line of the mission just chosen, so its first step does not have to. */
  public prepare(city: CitySim, manager: MissionResource['manager']): void {
    const mission = manager.getCurrentMission();
    if (this.enabled && mission.hasRivals && mission.checkpoints.length > 0) this.getOrBuildRibbon(city, mission, manager.course);
  }

  public update(world: ECSWorld, ctx?: SystemContext): void {
    const dt = ctx?.dt ?? 1 / 60;
    const missionRes = world.getResource(MissionResource);
    const city = world.getResource(CityResource)?.city;
    const graph = city?.roadGraph;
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

    const { course } = manager;
    const hud = manager.getHudState(player.position, { x: 0, y: 0, z: -1 });
    const playerDist = manager.playerCourseDistance(player.position.x, player.position.z);

    const ribbon = city ? this.getOrBuildRibbon(city, mission, course) : null;
    const useRibbon = Boolean(ribbon && ribbon.samples.length >= 4 && ribbon.totalLengthM > 15);

    if (useRibbon) {
      this.collectDynamicObstacles(world, player);
    }

    const packLanes = [-0.36, 0.36, -0.65, 0.65, 0] as const;
    let racing = 0;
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
      if (leavesUnseen(world, city, manager, id, player.position, this.losScratch)) {
        steer.stop();
        continue;
      }
      racing++;
      if (r.laneSlotFraction === 0 && racing > 1) {
        r.laneSlotFraction = packLanes[(racing - 1) % packLanes.length];
      }

      const { body } = world.requireComponent(id, KinematicBodyComponent);
      world.requireComponent(id, ActiveComponent).active = true;
      steer.stop();

      if (!r.finished && hud.status === 'active') {
        const at = { x: body.position.x, z: body.position.z };
        const from = r.lastAt && Math.hypot(at.x - r.lastAt.x, at.z - r.lastAt.z) < RIVAL_JUMP_M ? r.lastAt : at;
        r.lastAt = at;
        // Pushed past a gate they turn back for it, so rivals may take one from either side.
        advanceGates(course, r, from.x, from.z, at.x, at.z, hud.elapsedSec, hud.elapsedSec + dt, RIVAL_GATES);
        if (!r.finished) {
          const target = mission.checkpoints[r.checkpointIndex];
          if (target) {
            const speedNow = Math.hypot(body.velocity.x, body.velocity.z);
            const pro = this.difficulty === 'professional';
            const diffBoost = pro ? 1.18 : 0.92;
            const baseTopSpeed = r.baseSpeed * diffBoost;
            let steeredViaRibbon = false;

            if (city && useRibbon && ribbon) {
              const proj = projectOntoRibbon(ribbon, body.position.x, body.position.z, r.ribbonSampleHint);
              // Where the road turns back at a gate, the way in is as near as the way out: a passed gate settles which.
              const passedAt = r.checkpointIndex > 0 ? (this.gateSamples[r.checkpointIndex - 1] ?? 0) : 0;
              if (proj.sampleIndex < passedAt) proj.sampleIndex = passedAt;
              r.ribbonSampleHint = proj.sampleIndex;

              if (proj.distSq <= 75 * 75) {
                const gapMeters = playerDist - courseDistance(course, r, body.position.x, body.position.z);
                const visible = this.isVisibleToPlayer(
                  city,
                  player.position.x,
                  player.position.z,
                  body.position.x,
                  body.position.z,
                );
                r.visibleToPlayer = visible;

                const pacing = computeAdaptivePacing({
                  gapMeters,
                  visibleToPlayer: visible,
                  difficulty: this.difficulty,
                  referenceSpeedMs: speedNow,
                });
                r.hiddenBoostActive = pacing.hiddenEngineBoost > 1.005 || pacing.hiddenGripBoost > 1.005;

                const existingProf = this.speedProfiles.get(id);
                const prof = solveSpeedProfileInto(
                  ribbon,
                  {
                    topSpeedMs: baseTopSpeed * pacing.topSpeedScale,
                    mu: 1.05,
                    brakeDecelMs2: 11.5,
                    corneringConfidence: pacing.corneringConfidence,
                    brakingMargin: pacing.brakingMargin,
                  },
                  existingProf,
                );
                if (!existingProf) this.speedProfiles.set(id, prof);

                const lookAheadM = clamp(24 + speedNow * 0.85, 22, 46);
                const lookIdx = sightedRibbonIndex(ribbon, proj.sampleIndex, body.position.x, body.position.z, r.currentLateralOffsetM, RIVAL_AIM_MIN_M, lookAheadM);
                const afterIdx = advanceRibbonIndex(ribbon, lookIdx, 24);
                const thirdIdx = advanceRibbonIndex(ribbon, afterIdx, 28);
                const curSample = ribbon.samples[proj.sampleIndex];
                const lookSample = ribbon.samples[lookIdx];
                const afterSample = ribbon.samples[afterIdx];

                // Hold staggered pack corridors when racing closely; settle onto racing apex when clear.
                let nearestRacerDist = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z);
                for (let j = 0; j < rivals.length; j++) {
                  const otherId = rivals[j];
                  if (otherId === id || !world.requireComponent(otherId, ActiveComponent).active) continue;
                  const ob = world.requireComponent(otherId, KinematicBodyComponent).body;
                  const d = Math.hypot(ob.position.x - body.position.x, ob.position.z - body.position.z);
                  if (d < nearestRacerDist) nearestRacerDist = d;
                }
                const packBlend = clamp(1 - nearestRacerDist / 20, 0, 1);
                const slotOffset = corridorFractionToOffset(lookSample, r.laneSlotFraction);
                const preferredOffsetM = lerp(lookSample.racingOffsetM, slotOffset, packBlend * 0.72);

                // Multi-corner brake profiling across three chained lookahead horizons.
                const ribbonSpeed = Math.min(
                  prof.targetSpeeds[proj.sampleIndex],
                  prof.targetSpeeds[lookIdx] + 2.5,
                  prof.targetSpeeds[afterIdx] + 5.0,
                  prof.targetSpeeds[thirdIdx] + 7.5,
                );

                const decision = evaluateRibbonOvertake({
                  selfId: id,
                  x: body.position.x,
                  y: body.position.y,
                  z: body.position.z,
                  vx: body.velocity.x,
                  vz: body.velocity.z,
                  headingRad: body.headingRad,
                  preferredOffsetM,
                  currentOffsetM: r.currentLateralOffsetM,
                  sample: curSample,
                  targetSpeedMs: ribbonSpeed,
                  aggression: pacing.aggressionScale,
                  obstacles: this.raceObstacles,
                  dt,
                });

                r.currentLateralOffsetM = decision.lateralOffsetM;
                r.overtaking = decision.overtaking;
                r.drafting = decision.drafting;
                r.defending = decision.defending;

                const aimPt = sampleCorridorPoint(lookSample, decision.lateralOffsetM);
                const nextPt = sampleCorridorPoint(afterSample, decision.lateralOffsetM);
                steer.seek(aimPt.x, aimPt.z, decision.targetSpeedMs, 3.6, RIVAL_CORNER_ACCEL * pacing.corneringConfidence);
                steer.then(nextPt.x, nextPt.z);
                steer.setRaceModifiers(
                  pro ? 'physics' : 'assisted',
                  clamp(pacing.shiftThrottleScale * decision.draftBoost, 0.5, 1.08),
                  pacing.hiddenEngineBoost,
                  pacing.hiddenGripBoost,
                );
                steeredViaRibbon = true;
              }
            }

            if (!steeredViaRibbon) {
              r.overtaking = false;
              r.drafting = false;
              r.defending = false;
              r.hiddenBoostActive = false;
              const wp = this.nextWaypoint(city, r, body.position.x, body.position.y, body.position.z, speedNow, target, graph);
              steer.seek(wp.x, wp.z, baseTopSpeed, 3.6, RIVAL_CORNER_ACCEL);
              const after = r.route[r.routeIndex + 1];
              if (after) steer.then(after.x, after.z);
            }
          }
        }
      }

      if (r.finished || courseDistance(course, r, body.position.x, body.position.z) > playerDist) aheadCount++;
    }

    manager.setRaceStandings(1 + aheadCount, 1 + racing);
  }

  /**
   * Fallback road waypoint router with string-pull corner shortcuts when open ground is clear.
   */
  private nextWaypoint(
    city: CitySim | undefined,
    r: RivalBrainComponent,
    x: number,
    y: number,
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
    if (city && y < 2.2 && r.route.length > r.routeIndex + 1) {
      const maxJump = Math.min(r.route.length - 1, r.routeIndex + 2);
      for (let k = maxJump; k > r.routeIndex; k--) {
        const cand = r.route[k];
        if (Math.hypot(cand.x - x, cand.z - z) > 120) continue;
        const midX = (x + cand.x) * 0.5;
        const midZ = (z + cand.z) * 0.5;
        const reach = Math.hypot(cand.x - x, cand.z - z) * 0.5 + 4;
        const cols = city.spatialGrid.queryRadius(midX, midZ, reach, this.losScratch);
        if (lineOfSightClear(cols, x, z, cand.x, cand.z) && !crossesWater(city, x, z, cand.x, cand.z)) {
          r.routeIndex = k;
          wp = cand;
          break;
        }
      }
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
      const mine = t.missionId === mission.id && mission.tail !== undefined;
      steer.stop();
      if (mine && leavesUnseen(world, city, manager, id, player.position, this.scratch)) continue;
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
      t.route = planRoadRoute(graph, x, z, target.x, target.z, TAIL_WRONG_WAY_COST);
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

/** A walker takes a few centimetres a step, so these needn't be checked on every one. */
const WALL_CHECK_EVERY_STEPS = 4;
const STREAM_EVERY_STEPS = 12;
/** A next leg starting further away than this gets a leg of its own to walk there. */
const LINK_MIN_M = 0.8;
/** Walls lower than this can be seen over. */
const EYE_HEIGHT_M = 1.7;
/** Someone behind their line catches up at most this much faster than they walk, or at an easy stroll. */
const CATCH_UP_PACE = 1.2;
const CATCH_UP_MIN_MS = 1.1;
/** A walker further than this from where they should be stops and walks back to their line. */
const OFF_LINE_M = 2;

const sidewalkNetworkCache = new WeakMap<CityBake, SidewalkNetwork>();

/** Works out where people may walk ahead of the first step, which otherwise does it in one go. */
export function* prepareSidewalks(city: CitySim): Steps<void> {
  const { bake } = city;
  if (bake.sidewalkEdges.length === 0 || sidewalkNetworkCache.has(bake)) return;
  const near: StaticCollider[] = [];
  const isBlocked = (x: number, z: number) => pointInsideWallOrWater(city, x, z, near);
  sidewalkNetworkCache.set(bake, yield* sidewalkNetworkSteps(bake.roadGraph.nodes, bake.sidewalkEdges, bake.roadGraph.crosswalks ?? [], bake.groundEdges, isBlocked));
}

function getSidewalkNetwork(
  bake: CityBake | undefined,
  isBlocked: ((x: number, z: number) => boolean) | undefined,
): SidewalkNetwork | null {
  if (!bake || !bake.sidewalkEdges || bake.sidewalkEdges.length === 0) return null;
  let net = sidewalkNetworkCache.get(bake);
  if (!net) {
    net = buildSidewalkNetwork(
      bake.roadGraph.nodes,
      bake.sidewalkEdges,
      bake.roadGraph.crosswalks ?? [],
      bake.groundEdges,
      isBlocked,
    );
    sidewalkNetworkCache.set(bake, net);
  }
  return net;
}

/** Puts a walker down on a sidewalk strip, part of the way along it. */
function placeOnStrip(ped: PedestrianBrainComponent, seg: SidewalkSegment, walkT: number, walkDir: number): void {
  vec3.set(ped.homeA, seg.ax, 0, seg.az);
  vec3.set(ped.homeB, seg.bx, 0, seg.bz);
  ped.walkT = walkT;
  ped.walkDir = walkDir;
  ped.routeSegKey = seg.key;
  ped.errandQueue.length = 0;
  ped.crossing = null;
  ped.walkSpeed = ped.baseWalkSpeed;
  vec3.set(ped.position, lerp(seg.ax, seg.bx, walkT), 0, lerp(seg.az, seg.bz, walkT));
  ped.headingRad = Math.atan2(-(seg.bx - seg.ax) * walkDir, -(seg.bz - seg.az) * walkDir);
  vec3.copy(ped.prevPosition, ped.position);
  ped.prevHeadingRad = ped.headingRad;
}

/** Walkers whose laid-out walk leads over a road start on the nearest sidewalk instead. */
function settleWalkers(world: ECSWorld, net: SidewalkNetwork): void {
  const peds = world.query(PedestrianBrainComponent);
  for (let i = 0; i < peds.length; i++) {
    const ped = world.requireComponent(peds[i], PedestrianBrainComponent);
    if (ped.pauseMaxSec > 0) continue;
    const { homeA: a, homeB: b } = ped;
    if (ped.crossing ? !net.onRoad(a.x, a.z) && !net.onRoad(b.x, b.z) : isWalkClear(net, a.x, a.z, b.x, b.z)) continue;
    let best: SidewalkSegment | null = null;
    let bestDist = Infinity;
    for (const seg of net.segments) {
      if (seg.crossing) continue;
      const d = Math.hypot((seg.ax + seg.bx) * 0.5 - ped.position.x, (seg.az + seg.bz) * 0.5 - ped.position.z);
      if (d < bestDist) {
        best = seg;
        bestDist = d;
      }
    }
    if (best) placeOnStrip(ped, best, 0.1 + ((i * 17) % 80) * 0.01, i % 2 === 0 ? 1 : -1);
  }
}

function pointInsideWallOrWater(
  city: CitySim,
  x: number,
  z: number,
  scratch: StaticCollider[],
): boolean {
  return pointInsideWall(city, x, z, scratch) || (city.isWaterAt ? city.isWaterAt(x, z) : city.getSurfaceAt?.(x, z) === 'water');
}

function pointInsideWall(city: CitySim, x: number, z: number, scratch: StaticCollider[]): boolean {
  if (!city.spatialGrid) return false;
  scratch.length = 0;
  const cols = city.spatialGrid.queryRadius(x, z, 1.0, scratch);
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    if (c.kind !== 'box' || c.max.y <= 0.9 || c.min.y > 2.2) continue;
    let px = x;
    let pz = z;
    if (c.turn) {
      const dx = x - c.turn.cx;
      const dz = z - c.turn.cz;
      px = dx * c.turn.cos - dz * c.turn.sin + c.turn.cx;
      pz = dx * c.turn.sin + dz * c.turn.cos + c.turn.cz;
    }
    if (px >= c.min.x - 0.35 && px <= c.max.x + 0.35 && pz >= c.min.z - 0.35 && pz <= c.max.z + 0.35) {
      return true;
    }
  }
  return false;
}

function keepPedestrianOutOfWalls(
  ped: PedestrianBrainComponent,
  pedBody: AgentPhysicsBody,
  city: CitySim,
  nearbyColliders: StaticCollider[],
): boolean {
  if (!city.spatialGrid) return false;
  pedBody.position.x = ped.position.x;
  pedBody.position.y = 0.8;
  pedBody.position.z = ped.position.z;
  pedBody.velocity.x = ped.diveTimer > 0 ? ped.diveVel.x : 0;
  pedBody.velocity.z = ped.diveTimer > 0 ? ped.diveVel.z : 0;
  nearbyColliders.length = 0;
  const cols = city.spatialGrid.queryRadius(ped.position.x, ped.position.z, 2.5, nearbyColliders);
  let moved = false;
  for (let pass = 0; pass < 2; pass++) {
    if (!resolveAgentStaticCollision(pedBody, cols)) break;
    moved = true;
  }
  if (moved) {
    ped.position.x = pedBody.position.x;
    ped.position.z = pedBody.position.z;
    if (ped.diveTimer > 0) {
      ped.diveVel.x = pedBody.velocity.x;
      ped.diveVel.z = pedBody.velocity.z;
    }
  }
  return moved;
}

/** Pushes any pedestrians spawned inside a building footprint out onto open ground. */
export function keepPedestriansOutOfWalls(ecs: ECSWorld, city: CitySim): void {
  if (!city.spatialGrid) return;
  const scratch: StaticCollider[] = [];
  const pedBody: AgentPhysicsBody = {
    position: vec3.create(),
    velocity: vec3.create(),
    mass: 70,
    radius: 0.5,
    stunTimer: 0,
    headingRad: 0,
  };
  const peds = ecs.query(PedestrianBrainComponent);
  for (let i = 0; i < peds.length; i++) {
    const ped = ecs.requireComponent(peds[i], PedestrianBrainComponent);
    if (keepPedestrianOutOfWalls(ped, pedBody, city, scratch)) {
      vec3.copy(ped.prevPosition, ped.position);
    }
  }
}

export class PedestrianAISystem extends System {
  public readonly name = 'PedestrianAISystem';
  /** Pooled: a step reuses these objects, so it allocates nothing once warm. */
  private readonly hazards: Array<{ x: number; z: number; vx: number; vz: number; y: number; turnRate: number; halfWidth: number; halfLength: number }> = [];
  private hazardCount = 0;
  /** The same, by place: a walker looks only at the vehicles near them. */
  private readonly hazardsNear = new NearbyIndex<(typeof this.hazards)[number]>();
  private readonly nearbyColliders: StaticCollider[] = [];
  private readonly checkColliders: StaticCollider[] = [];
  private readonly walls: StaticCollider[] = [];
  private readonly nearbyProps: DynamicPropBody[] = [];
  private readonly crosswalkQueueCounts = new Map<string, number>();
  private settledFor: SidewalkNetwork | null = null;
  /** Counts steps, to share the slower checks out between walkers. */
  private tick = 0;
  /** The player's camera, so nobody is moved into or out of view. */
  public frustum: VelocityCameraFrustum | null = null;
  private readonly pedBody: AgentPhysicsBody = {
    position: vec3.create(),
    velocity: vec3.create(),
    mass: 70,
    radius: 0.5,
    stunTimer: 0,
    headingRad: 0,
  };

  private addHazard(x: number, z: number, vx: number, vz: number, y: number, turnRate: number, halfWidth: number, halfLength: number): void {
    let h = this.hazards[this.hazardCount];
    if (!h) {
      h = { x: 0, z: 0, vx: 0, vz: 0, y: 0, turnRate: 0, halfWidth: 0, halfLength: 0 };
      this.hazards.push(h);
    }
    h.x = x;
    h.z = z;
    h.vx = vx;
    h.vz = vz;
    h.y = y;
    h.turnRate = turnRate;
    h.halfWidth = halfWidth;
    h.halfLength = halfLength;
    this.hazardsNear.add(x, z, h);
    this.hazardCount++;
  }

  /** Whether someone standing at (px, pz) sees what is at (x, z): people look over rails and cars, not through buildings. */
  private canSee(city: CitySim | undefined, px: number, pz: number, x: number, z: number): boolean {
    if (!city?.spatialGrid) return true;
    this.checkColliders.length = 0;
    const near = city.spatialGrid.queryRadius(px, pz, Math.hypot(x - px, z - pz), this.checkColliders);
    this.walls.length = 0;
    for (const c of near) if (c.kind === 'box' && c.max.y > EYE_HEIGHT_M) this.walls.push(c);
    return lineOfSightClear(this.walls, px, pz, x, z);
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return;

    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const city = world.getResource(CityResource)?.city;

    this.crosswalkQueueCounts.clear();
    this.tick++;

    // Gather every moving vehicle (including elevation Y so overpass traffic never scares street walkers).
    this.hazardsNear.clear();
    this.hazardCount = 0;
    this.addHazard(player.position.x, player.position.z, player.velocity.x, player.velocity.z, player.position.y, player.angularVelocity.y, player.config.halfWidth, player.config.halfLength);
    const agents = world.query(KinematicBodyComponent, ActiveComponent);
    for (let i = 0; i < agents.length; i++) {
      if (!world.requireComponent(agents[i], ActiveComponent).active) continue;
      const { body, prevHeadingRad } = world.requireComponent(agents[i], KinematicBodyComponent);
      const turned = body.headingRad - prevHeadingRad;
      const turnRate = Math.atan2(Math.sin(turned), Math.cos(turned)) / ctx.dt;
      this.addHazard(body.position.x, body.position.z, body.velocity.x, body.velocity.z, body.position.y, turnRate, body.halfWidth ?? body.radius * 0.56, body.halfLength ?? body.radius * 1.15);
    }

    const honks = world.events.read(HonkEvent);
    const peds = world.query(PedestrianBrainComponent);
    const isBlocked = city ? (px: number, pz: number) => pointInsideWallOrWater(city, px, pz, this.checkColliders) : undefined;
    const sidewalkNet = getSidewalkNetwork(city?.bake, isBlocked);
    if (sidewalkNet && this.settledFor !== sidewalkNet) {
      this.settledFor = sidewalkNet;
      settleWalkers(world, sidewalkNet);
    }
    const canStream = city !== undefined && city.halfExtent >= 700 && sidewalkNet !== null && sidewalkNet.segments.length > 0;

    for (let i = 0; i < peds.length; i++) {
      const ped = world.requireComponent(peds[i], PedestrianBrainComponent);
      // Start of this step's pose, for render interpolation (AgentVisualSyncSystem).
      vec3.copy(ped.prevPosition, ped.position);
      ped.prevHeadingRad = ped.headingRad;
      ped.hopCooldown = Math.max(0, ped.hopCooldown - ctx.dt);

      // Stream distant sidewalk walkers back into a 160-380 m ring around the player.
      if (
        canStream &&
        (this.tick + i) % STREAM_EVERY_STEPS === 0 &&
        ped.crossing === null &&
        ped.pauseMaxSec === 0 &&
        ped.diveTimer <= 0 &&
        ped.hopTimer <= 0 &&
        Math.hypot(ped.position.x - player.position.x, ped.position.z - player.position.z) > 440
      ) {
        const { segments } = sidewalkNet!;
        const step = Math.max(1, Math.floor(segments.length / 24));
        const start = (i * 13 + Math.floor(ctx.elapsedTime * 5)) % segments.length;
        for (let k = 0; k < 24; k++) {
          const seg = segments[(start + k * step) % segments.length];
          if (seg.crossing) continue;
          const walkT = 0.25 + ((i * 17) % 50) * 0.01;
          const px = lerp(seg.ax, seg.bx, walkT);
          const pz = lerp(seg.az, seg.bz, walkT);
          const d = Math.hypot(px - player.position.x, pz - player.position.z);
          if (d < 160 || d > 380) continue;
          if (isSpotVisibleToPlayer(city!, this.frustum, player.position.x, player.position.z, px, pz, this.checkColliders)) continue;
          placeOnStrip(ped, seg, walkT, i % 2 === 0 ? 1 : -1);
          break;
        }
      }

      // Every reaction to a vehicle below is within `NearbyIndex.REACH_M`.
      const hazards = this.hazardsNear.near(ped.position.x, ped.position.z);

      // Tier 2: vehicle bearing down on them -> sideways leap out of its path.
      // Tier 1: vehicle approaching nearby or horn honked -> startled hop & look.
      if (ped.diveTimer <= 0) {
        let hopped = false;
        for (let h = 0; h < hazards.length; h++) {
          const hz = hazards[h];
          const dx = ped.position.x - hz.x;
          const dz = ped.position.z - hz.z;
          if (dx > 22 || dx < -22 || dz > 22 || dz < -22) continue;
          if (isDiveThreat(ped.position.x, ped.position.z, hz) && this.canSee(city, ped.position.x, ped.position.z, hz.x, hz.z)) {
            ped.diveTimer = ped.diveDuration;
            ped.hopTimer = 0;
            const leap = pickDive(ped.position.x, ped.position.z, hz, sidewalkNet?.onRoad);
            ped.diveVel.x = leap.x;
            ped.diveVel.z = leap.z;
            ped.headingRad = Math.atan2(-ped.diveVel.x, -ped.diveVel.z);
            break;
          }
          if (!hopped && ped.hopTimer <= 0 && ped.hopCooldown <= 0 && isHopThreat(ped.position.x, ped.position.z, hz) && this.canSee(city, ped.position.x, ped.position.z, hz.x, hz.z)) {
            ped.hopTimer = ped.hopDuration;
            ped.hopCooldown = 1.6;
            ped.headingRad = Math.atan2(dx, dz);
            hopped = true;
          }
        }
        if (ped.diveTimer <= 0 && !hopped && ped.hopTimer <= 0 && ped.hopCooldown <= 0 && honks.length > 0) {
          for (let k = 0; k < honks.length; k++) {
            const h = honks[k];
            if (Math.abs((h.y ?? 0) - ped.position.y) > 2.8) continue;
            const dx = ped.position.x - h.x;
            const dz = ped.position.z - h.z;
            if (isHonkedAt(ped.position.x, ped.position.z, h) && this.canSee(city, ped.position.x, ped.position.z, h.x, h.z)) {
              ped.hopTimer = ped.hopDuration;
              ped.hopCooldown = 1.8;
              ped.headingRad = Math.atan2(dx, dz);
              break;
            }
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
        if (ped.hopTimer > 0) {
          ped.hopTimer = Math.max(0, ped.hopTimer - ctx.dt);
          const progress = 1 - ped.hopTimer / ped.hopDuration;
          ped.position.y = Math.sin(progress * Math.PI) * 0.45;
        } else {
          ped.position.y = 0;
        }
        if (ped.pauseSec > 0) {
          // Standing about: turn to face what the crowd is looking at.
          ped.pauseSec = Math.max(0, ped.pauseSec - ctx.dt);
          if (ped.facing) {
            const want = Math.atan2(-(ped.facing.x - ped.position.x), -(ped.facing.z - ped.position.z));
            let diff = want - ped.headingRad;
            diff = Math.atan2(Math.sin(diff), Math.cos(diff));
            ped.headingRad += diff * Math.min(1, 3 * ctx.dt);
          }
        } else {
          const segLen = Math.hypot(ped.homeB.x - ped.homeA.x, ped.homeB.z - ped.homeA.z) || 1;
          // A crosser at the curb waits for the traffic they cross to have a long enough red.
          const atCurb = (ped.walkT <= 0 && ped.walkDir > 0) || (ped.walkT >= 1 && ped.walkDir < 0);
          const waiting =
            ped.crossing !== null && atCurb && !mayStartCrossing(ped.crossing.node, ped.crossing.span, ctx.elapsedTime);
          // Knocked off their line (a dive, a parked car): they walk back to it before going on.
          const offLine = Math.hypot(
            lerp(ped.homeA.x, ped.homeB.x, ped.walkT) - ped.position.x,
            lerp(ped.homeA.z, ped.homeB.z, ped.walkT) - ped.position.z,
          );
          if (!waiting && offLine < OFF_LINE_M) ped.walkT += (ped.walkSpeed / segLen) * ped.walkDir * ctx.dt;
          // At the end they walk to: one knocked off the start of a leg still has it all to walk.
          const arrived = ped.walkDir > 0 ? ped.walkT >= 1 : ped.walkT <= 0;
          if (!waiting && arrived) {
            const endPt = ped.walkT >= 1 ? ped.homeB : ped.homeA;
            if (ped.pauseMaxSec === 0 && sidewalkNet) {
              ped.pauseSeed = (ped.pauseSeed * 1103515245 + 12345) % 2147483648;
              let next = ped.errandQueue.shift();
              if (next && isBlocked && (isBlocked(next.ax, next.az) || isBlocked(next.bx, next.bz))) {
                ped.errandQueue.length = 0;
                next = undefined;
              }
              if (!next) {
                const errand = planSidewalkErrand(sidewalkNet, endPt.x, endPt.z, ped.routeSegKey, ped.pauseSeed, isBlocked);
                if (errand.length > 0) {
                  next = errand.shift();
                  for (let eIdx = 0; eIdx < errand.length; eIdx++) {
                    ped.errandQueue.push(errand[eIdx]);
                  }
                } else {
                  next = pickNextSidewalkSegment(sidewalkNet, endPt.x, endPt.z, ped.routeSegKey, ped.pauseSeed, isBlocked) ?? undefined;
                }
              }
              if (next && Math.hypot(next.ax - endPt.x, next.az - endPt.z) > LINK_MIN_M) {
                // Walk over to where the next leg starts first, rather than cutting the corner through the road.
                ped.errandQueue.unshift(next);
                vec3.copy(ped.homeA, endPt);
                vec3.set(ped.homeB, next.ax, 0, next.az);
                ped.walkT = 0;
                ped.walkDir = 1;
                ped.crossing = null;
                ped.walkSpeed = ped.baseWalkSpeed;
              } else if (next) {
                vec3.set(ped.homeA, next.ax, 0, next.az);
                vec3.set(ped.homeB, next.bx, 0, next.bz);
                ped.walkT = 0;
                ped.walkDir = 1;
                ped.routeSegKey = next.segKey;
                ped.crossing = next.crossing;
                ped.walkSpeed = next.crossing ? CROSSING_SPEED : ped.baseWalkSpeed;
              } else if (ped.walkT >= 1) {
                ped.walkT = 1;
                ped.walkDir = -1;
              } else {
                ped.walkT = 0;
                ped.walkDir = 1;
              }
            } else if (ped.walkT >= 1) {
              ped.walkT = 1;
              ped.walkDir = -1;
              startPause(ped);
            } else {
              ped.walkT = 0;
              ped.walkDir = 1;
              startPause(ped);
            }
          }
          let targetX = lerp(ped.homeA.x, ped.homeB.x, ped.walkT);
          let targetZ = lerp(ped.homeA.z, ped.homeB.z, ped.walkT);
          // Stagger multiple pedestrians waiting at a red crosswalk signal onto neat curb rows.
          if (ped.crossing !== null && waiting) {
            const curbPt = ped.walkT >= 1 ? ped.homeB : ped.homeA;
            const span = ped.crossing.span;
            const dA = Math.hypot(curbPt.x - span.a.x, curbPt.z - span.a.z);
            const dB = Math.hypot(curbPt.x - span.b.x, curbPt.z - span.b.z);
            const atEndB = dB < dA;
            const qKey = `${ped.crossing.node.id}:${atEndB ? 1 : 0}`;
            const slot = this.crosswalkQueueCounts.get(qKey) ?? 0;
            this.crosswalkQueueCounts.set(qKey, slot + 1);
            const qOff = crosswalkQueueOffset(span, atEndB, slot);
            targetX += qOff.ox;
            targetZ += qOff.oz;
          } else if (!waiting) {
            // Dynamic steering smoothly around stopped/yielded ground vehicles & street props.
            this.nearbyProps.length = 0;
            const props = city?.propGrid
              ? city.propGrid.query(ped.position.x, ped.position.z, 3.0, this.nearbyProps)
              : undefined;
            const avoid = computePedestrianAvoidance(ped.position.x, ped.position.z, hazards, hazards.length, props);
            targetX += avoid.sx * 0.85;
            targetZ += avoid.sz * 0.85;
          }
          // Cap per-step displacement so corner transitions and post-dive recovery never fast-forward/slide across blocks.
          const dpx = targetX - ped.position.x;
          const dpz = targetZ - ped.position.z;
          const dLen = Math.hypot(dpx, dpz);
          const maxStep = Math.max(ped.walkSpeed * CATCH_UP_PACE, CATCH_UP_MIN_MS) * ctx.dt;
          if (dLen > 0.001) {
            const move = Math.min(dLen, Math.min(maxStep, dLen * Math.min(1, 4 * ctx.dt)));
            ped.position.x += (dpx / dLen) * move;
            ped.position.z += (dpz / dLen) * move;
          }
          const dirX = (ped.homeB.x - ped.homeA.x) * ped.walkDir;
          const dirZ = (ped.homeB.z - ped.homeA.z) * ped.walkDir;
          if (ped.hopTimer <= 0) ped.headingRad = Math.atan2(-dirX, -dirZ);
        }
      }

      // Keep pedestrians out of solid buildings and walls: every step of a dive or along a wall, now and then otherwise.
      if (city?.spatialGrid && (ped.diveTimer > 0 || ped.touchingWall || (this.tick + i) % WALL_CHECK_EVERY_STEPS === 0)) {
        ped.touchingWall = keepPedestrianOutOfWalls(ped, this.pedBody, city, this.nearbyColliders);
      }
    }
  }
}

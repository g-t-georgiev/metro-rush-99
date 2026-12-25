import type { Steps } from '../engine/steps';
import { DEFAULT_DIFFICULTY, type TrafficProfile } from '@metro/content';
import { ECSWorld, type EntityId, System, SystemContext } from '@metro/shared';
import { clamp, lerp, quat, vec3, Vec3 } from '../engine/math';
import { difficultyLevel } from '../game/content/difficulty';
import type { DifficultyTier, MissionManager } from '../game/missions';
import { CROSSING_SPEED, mayStartCrossing } from '../game/crosswalks';
import { BlockReason, stepHonk } from '../game/honkRules';
import type { CityBake } from '../game/cityBake';
import type { CitySim } from '../game/citySim';
import type { StaticCollider, AgentPhysicsBody, DynamicPropBody } from '../engine/physics';
import { boxLocalPoint, resolveAgentStaticCollision } from '../engine/physics';
import { drawbridgeGateClosed } from '../game/drawbridge';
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
import { lineOfSightClear, planRoadRoute } from '../game/roadRoute';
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
import { raceLine } from '../sim/raceLine';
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
  RivalBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TailTargetComponent,
  TrafficBrainComponent,
} from './components';
import { AgentImpactEvent, HonkEvent } from './events';
import { reentryExit } from '../game/edgeExits';
import { backToLane, shouldTurnAbout } from '../game/laneKeeping';
import { TownExits } from '../game/townExits';
import { advanceGates, courseDistance, RaceCourse } from '../game/raceGates';
import { isTrafficNode, patrolWays, trafficWays } from '../game/oneWay';
import { laneFor, laneToJoin, START_STREET_M } from '../game/lanes';
import { pickNextNode, type TurningCar, wayCost } from '../game/trafficRouting';
import { minTurnRadiusFor } from './agentSystems';
import { CityResource, MissionResource } from './resources';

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
/** What a side road without lights does where it meets the road running through. */
const GIVES_WAY = { yieldsToArterial: true } as const;
const RIVAL_CORNER_ACCEL = 9;

/** A rival counts a road waypoint as reached inside this radius (metres). */
const RIVAL_WAYPOINT_RADIUS = 9;
/** Pushed this far from its next waypoint, a rival plans a new route. */
const RIVAL_REPLAN_DISTANCE = 70;
/** Tail missions: seconds the target waits at each stop on its way. */
export const TAIL_STOP_WAIT_SEC = 2.5;
/** Tail missions: the target eases to this share of its speed while the player trails far behind. */
const TAIL_WAIT_FOR_PLAYER = 0.7;
const TAIL_CORNER_ACCEL = 6.5;
/** Tail missions: the target drives round this many times as far rather than against a one-way road. */
const TAIL_WRONG_WAY_COST = 6;
/** Traffic drives out of town only where the player is at least this far away... */
const LEAVE_UNSEEN_M = 90;
/** This far before a junction a driver can still pick another way on. */
const RETHINK_M = 25;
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

  private readonly exits = new TownExits();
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
        return d2 >= minSq && d2 <= maxSq && isTrafficNode(n) && (n.y ?? 0) < 0.3 && trafficWays(n).some((to) => !this.exits.leadsToClosed(n.id, to)) ? 1 : 0;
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
    const open = ways.filter((n) => !this.exits.leadsToClosed(node.id, n));
    // Not onto a short link: the car would start in the middle of a junction.
    const streets = open.filter((n) => Math.hypot(nodes[n].x - node.x, nodes[n].z - node.z) >= START_STREET_M);
    const from = streets.length > 0 ? streets : open.length > 0 ? open : ways;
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
    return (to) =>
      this.exits.leadsToClosed(route.targetNodeId, to)
        ? Infinity
        : wayCost(car, graph.nodes, (a, b) => this.getEdge(graph, a, b), trafficWays, route.prevNodeId, route.currentNodeId, route.targetNodeId, to);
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
    if (this.exits.byNode.size < 2) return false;
    const out = this.exits.byNode.get(route.targetNodeId);
    if (!out || Math.hypot(out.x - player.x, out.z - player.z) < LEAVE_UNSEEN_M) return false;
    if (isSpotVisibleToPlayer(city, this.frustum, player.x, player.z, kin.body.position.x, kin.body.position.z, this.losScratch)) {
      return false;
    }
    const back = reentryExit(this.exits.waysIn, out.node, player.x, player.z, REENTER_UNSEEN_M, seed);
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
    const { x: px, z: pz } = player.position;
    this.exits.begin(city, (e) => Math.hypot(e.x - px, e.z - pz) < LEAVE_UNSEEN_M || isSpotVisibleToPlayer(city, this.frustum, px, pz, e.x, e.z, this.losScratch));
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

      const facingBack = nodes[route.targetNodeId];
      if (facingBack && shouldTurnAbout(city.roadGraph, edge, route.currentNodeId, route.targetNodeId, trafficWays(facingBack), body.position, body.headingRad)) turnAbout(route);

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
        if (tgtNode.trafficOut?.length === 0 && this.exits.byNode.has(tgtNode.id)) {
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

      // The road it meant to take has been closed since: think again, while there is time.
      if (route.nextNodeId >= 0 && distToNode > RETHINK_M && this.exits.leadsToClosed(tgtNode.id, route.nextNodeId) && !this.exits.leadsToClosed(curNode.id, tgtNode.id)) route.nextNodeId = -1;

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
      const back = isPullingOut || brain.dodging ? null : backToLane(edge, curNode, tgtNode, body.position, profile.lane);
      if (back) desiredSpeed = Math.min(desiredSpeed, back.speedMs);
      const carrotDist = brain.dodging ? Math.max(DODGE_AIM_M, speedNow * DODGE_AIM_SEC) : brain.swerveTimer > 0 ? PASS_AIM_M : isPullingOut ? Math.max(baseCarrot, Math.min(14, segLen - along)) : (back?.aimM ?? baseCarrot);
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
    o.speedMs = Math.hypot(body.velocity.x, body.velocity.z);
    o.halfLength = body.halfLength ?? 2.2;
    o.halfWidth = body.halfWidth ?? 1;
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
/** What going on to a junction costs, 0 for a way as good as any, Infinity for one that is closed. */
type WayCosts = (to: number) => number;

/** The speed that takes the turn ahead, and the rest of the one just begun, on the road. */
export function turnSpeedLimit(nodes: readonly RoadNode[], route: RouteFollowerComponent, cur: RoadNode, tgt: RoadNode, distToCentre: number, halfRoad: number, headingRad: number, turning: Turning): number {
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
  const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const via = steer.hasTarget ? { x: steer.targetX, z: steer.targetZ } : body.position;
  return peopleSpeedLimit(self, via, (b.x - a.x) / len, (b.z - a.z) / len, crossers, cruise, body.halfWidth ?? 0.9, body.halfLength ?? 2.2);
}

/** Where to steer on the curve of a turn: the rest of the one just begun, else the one ahead; null on the straight. */
export function turnCurveAim(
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
  route.nextNodeId = -1;
  route.prevNodeId = -1;
}

/** Moves a route on to its next junction (the one picked ahead, if any). */
export function advanceRoute(route: RouteFollowerComponent, nodes: CitySim['roadGraph']['nodes'], seed: number): void {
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
  const all = trafficWays(tgt);
  const open = all.filter((n) => n !== cameFrom && costOf(n) < Infinity);
  // Everything ahead closed: on to the gate, to wait there.
  const costs: WayCosts = open.length > 0 ? costOf : () => 0;
  const ways = gentleWays(nodes, cameFrom, tgt, open.length > 0 ? open : all);
  if (halfExtent < 700 || distToPlayer <= 460 || (seed & 3) === 0) return pickNextNode(ways, cameFrom, seed, costs);
  let best = -1;
  let bestDist = Infinity;
  for (const n of ways) {
    if (n === cameFrom) continue;
    const node = nodes[n];
    if (!node) continue;
    const dist = Math.hypot(node.x - playerX, node.z - playerZ) + costs(n) * DEAR_WAY_M;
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
export function staysOnLevel(city: Partial<Pick<CitySim, 'groundHeightAt'>>, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  if (!city.groundHeightAt) return true; // bare test cities are flat
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / LEVEL_LOOK_M));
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
/** Past the finish: how far the first car goes, how much less each one after it, clear of the road's end, and how fast. */
const ROLL_OUT = { firstM: 85, gapM: 11, endM: 6, speedMs: 14, brakeMs2: 3 };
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
  public difficulty: DifficultyTier = DEFAULT_DIFFICULTY;
  /** Off during an online race: the other cars are people, not AI. */
  public enabled = true;

  private ribbonCity: CitySim | null = null;
  private ribbonMissionId = '';
  private ribbonCircuitActive = false;
  private cachedRibbon: TrackRibbon | null = null;
  /** On an open race, the line's sample at each gate; empty on a circuit. */
  private gateSamples: number[] = [];
  /** The first sample a car can be at once through each gate: the same, or where the loop round it begins. */
  private passedSamples: number[] = [];
  /** How many have finished this race. */
  private parked = 0;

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
    let loops: ReadonlyMap<number, { x: number; z: number }> = new Map();
    if (closed) this.cachedRibbon = solveMissionRibbon(city.roadGraph, mission.spawn, mission.checkpoints, options);
    else {
      // An open race's line starts at the grid, like the course: one that began at the first junction could be too far off to follow.
      const line = raceLine(city, course);
      loops = line.loopStarts;
      this.cachedRibbon = buildTrackRibbon(line.points, { ...options, halfWidthAt: line.halfWidthAt });
    }
    const { samples } = this.cachedRibbon;
    this.gateSamples = closed ? [] : samplesAtGates(this.cachedRibbon, course);
    this.passedSamples = this.gateSamples.map((at, gate) => {
      const start = loops.get(gate);
      if (!start) return at;
      const off = (i: number) => Math.hypot(samples[i].cx - start.x, samples[i].cz - start.z);
      let best = at;
      for (let i = at; i >= 0 && at - i < 12; i--) if (off(i) < off(best)) best = i;
      return best;
    });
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
    this.parked = rivals.filter((id) => world.requireComponent(id, RivalBrainComponent).parkAtM !== null).length;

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
            const pace = difficultyLevel(this.difficulty).rivals;
            const baseTopSpeed = r.baseSpeed * pace.topSpeedFactor;
            let steeredViaRibbon = false;

            if (city && useRibbon && ribbon) {
              // Where the road turns back at a gate, the way in is as near as the way out: the gate passed last settles which.
              const passedAt = r.checkpointIndex > 0 ? (this.passedSamples[r.checkpointIndex - 1] ?? 0) : 0;
              // And round the loop it goes bit by bit, not across to the way out.
              const inLoop = r.checkpointIndex > 0 && passedAt < this.gateSamples[r.checkpointIndex - 1] && r.ribbonSampleHint <= this.gateSamples[r.checkpointIndex - 1];
              const proj = projectOntoRibbon(ribbon, body.position.x, body.position.z, r.ribbonSampleHint, passedAt, inLoop ? Math.max(passedAt, r.ribbonSampleHint) + 2 : this.gateSamples[r.checkpointIndex]);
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
                  pace,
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
                  pace.steadied ? 'assisted' : 'physics',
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

      if (!r.finished) r.parkAtM = null;
      else if (ribbon && useRibbon) this.rollOut(ribbon, r, body, steer, id, dt);

      if (r.finished || courseDistance(course, r, body.position.x, body.position.z) > playerDist) aheadCount++;
    }

    manager.setRaceStandings(1 + aheadCount, 1 + racing);
  }

  /**
   * Past the finish a rival drives on, off the pace, and pulls up at the kerb:
   * the first ones furthest on, so that nobody stands where others still race.
   */
  private rollOut(ribbon: TrackRibbon, r: RivalBrainComponent, body: AgentPhysicsBody, steer: SteeringComponent, id: number, dt: number): void {
    const { samples, closed, totalLengthM } = ribbon;
    const { x, y, z } = body.position;
    const proj = projectOntoRibbon(ribbon, x, z, r.ribbonSampleHint);
    r.ribbonSampleHint = proj.sampleIndex;
    if (r.parkAtM === null) {
      const place = this.parked++;
      const room = closed ? Infinity : totalLengthM - proj.s - ROLL_OUT.endM;
      r.parkAtM = proj.s + Math.max(0, Math.min(ROLL_OUT.firstM, room) - place * ROLL_OUT.gapM);
    }
    const left = r.parkAtM - proj.s - (closed && proj.s > r.parkAtM + totalLengthM / 2 ? -totalLengthM : 0);
    if (left < 1 || proj.distSq > 75 * 75) return;
    const speedNow = Math.hypot(body.velocity.x, body.velocity.z);
    const ahead = clamp(speedNow, RIVAL_AIM_MIN_M, 24);
    const aim = samples[sightedRibbonIndex(ribbon, proj.sampleIndex, x, z, r.currentLateralOffsetM, RIVAL_AIM_MIN_M, ahead)];
    const decision = evaluateRibbonOvertake({
      selfId: id, x, y, z, vx: body.velocity.x, vz: body.velocity.z, headingRad: body.headingRad,
      preferredOffsetM: corridorFractionToOffset(aim, 1),
      currentOffsetM: r.currentLateralOffsetM,
      sample: samples[proj.sampleIndex],
      targetSpeedMs: Math.min(ROLL_OUT.speedMs, Math.sqrt(2 * ROLL_OUT.brakeMs2 * left)),
      aggression: 1,
      obstacles: this.raceObstacles,
      dt,
    });
    r.currentLateralOffsetM = decision.lateralOffsetM;
    const at = sampleCorridorPoint(aim, decision.lateralOffsetM);
    steer.seek(at.x, at.z, decision.targetSpeedMs, 3.6, RIVAL_CORNER_ACCEL);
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

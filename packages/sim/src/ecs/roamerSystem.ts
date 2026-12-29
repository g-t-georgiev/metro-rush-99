import { pickStreetFinish } from '../game/streetFinish';
import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { clamp, type Vec3, vec3 } from '../engine/math';
import { AgentPhysicsBody, restRideHeight, StaticCollider } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import { RACER_CHARACTERS } from '../game/content/racerCharacters';
import { RACER_TUNING } from '../game/content/racerTuning';
import { AgentDresser, vehicleShadow } from '../game/prefabs';
import { distanceToEdge, edgesNear } from '../game/roadNetwork';
import { findRoadPath, nearestRoadNode, planRoadRoute } from '../game/roadRoute';
import {
  BubbleRingConfig,
  computeTrafficBubbleCenter,
  DEFAULT_BUBBLE_RING_CONFIG,
  effectiveBubbleConfig,
  isSpotVisibleToPlayer,
  pickTrafficPaintTint,
  VehiclePhysicsPool,
  VelocityCameraFrustum,
} from '../game/trafficBubble';
import { ribbonTurnSignal, type TrafficObstacle, turnSignalAhead } from '../game/trafficRules';
import { vehicleHeading } from '../sim/aiDriver';
import { DynamicObstacle, evaluateRibbonOvertake } from '../sim/overtakeAvoidance';
import {
  advanceRibbonIndex,
  buildTrackRibbon,
  projectOntoRibbon,
  sampleCorridorPoint,
  solveSpeedProfileInto,
  TrackRibbon,
  TrackSpeedProfile,
} from '../sim/racingLine';
import { findVehicleSpec, isPoliceCar, VEHICLE_ROSTER, VehicleArchetypeId, VehicleArchetypeSpec } from '../game/vehicles';
import { CarPasser, type WayPast } from './carPasser';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PedestrianBrainComponent,
  PlayerVehicleComponent,
  RoamerBrainComponent,
  SlipstreamComponent,
  SteeringComponent,
} from './components';
import { CityResource, MissionResource } from './resources';

type Point = { x: number; z: number };

const { street: STREET, duel: DUEL } = RACER_TUNING;
export const MIN_ACTIVE_ROAMERS = STREET.fewest;
export const MAX_ACTIVE_ROAMERS = STREET.most;
const ROAMER_WAYPOINT_RADIUS_M = 11;
/** Against a one-way road only where there is no other way (each metre counts as this many): a car cannot turn from one ramp down the next. */
export const ROAMER_WRONG_WAY_COST = 40;
/** A roamer that stays within this of one spot for this long is stuck. */
const STUCK_REACH_M = 15;
const STUCK_GIVE_UP_SEC = 15;

const ROAMER_CALLSIGNS: readonly string[] = [
  'Viper',
  'Maverick',
  'Apex',
  'Nova',
  'Blaze',
  'Drift',
  'Sierra',
  'Razor',
  'Comet',
  'Phantom',
  'Nitro',
  'Bullet',
];

export interface RoamerChallengeCandidate {
  roamerEntity: EntityId;
  roamerName: string;
  vehicleName: string;
  distanceM: number;
}

export interface RoamerChallengeState {
  status: 'active' | 'won' | 'lost';
  roamerEntity: EntityId;
  roamerName: string;
  vehicleName: string;
  finishX: number;
  finishZ: number;
  distanceRemainingM: number;
  roamerDistanceM: number;
  elapsedSec: number;
  outcomeTimerSec: number;
}

export interface RoamerTelemetrySummary {
  activeCount: number;
  promotedCount: number;
  assetBudgetUsed: number;
  assetBudgetMax: number;
  candidate: RoamerChallengeCandidate | null;
  challenge: RoamerChallengeState | null;
}

/**
 * Where a car steers for that has left the line from `from` to `to`, as one does
 * in a bend: a little way ahead on it. Straight for `to` it would drive along
 * the sidewalk for the rest of the street. Null while it is on the line.
 */
export function backToLine(from: Readonly<Point> | undefined, to: Readonly<Point>, at: Readonly<Point>, speedMs: number): Point | null {
  if (!from) return null;
  const [dx, dz] = [to.x - from.x, to.z - from.z];
  const length = Math.hypot(dx, dz);
  if (length < 1) return null;
  const [ux, uz] = [dx / length, dz / length];
  const along = (at.x - from.x) * ux + (at.z - from.z) * uz;
  const off = Math.abs((at.x - from.x) * uz - (at.z - from.z) * ux);
  const aim = Math.max(0, along) + Math.max(STREET.backAimM, speedMs * STREET.backAimSec);
  return off < STREET.onLineM || aim >= length ? null : { x: from.x + ux * aim, z: from.z + uz * aim };
}

/** Whether a car has come off the road, onto a sidewalk say, where people walk. */
function isBesideRoad({ roadGraph: { nodes, edges } }: CitySim, { x, z }: Readonly<Vec3>): boolean {
  return edges !== undefined && edgesNear(nodes, edges, x, z).every((e) => distanceToEdge(nodes, e, x, z) > e.halfWidth + STREET.offRoadM);
}

/**
 * Manages 4–12 free-roam AI street drivers ("Drivatars") cruising city routes
 * with LOD physics promotion, budget-aware roster streaming, and Cruise
 * Head-to-Head sprint challenges.
 */
export class RoamerDirectorSystem extends System {
  public readonly name = 'RoamerDirectorSystem';
  public enabled = true;
  /** Desired active roamer count in [4, 12]. */
  public desiredCount = 8;
  /** Maximum distinct player-roster car archetypes streamed simultaneously. */
  public assetBudget = 8;
  /** 0.35..1.0 rolling performance scale. */
  public frameBudgetScale = 1.0;
  public frustum: VelocityCameraFrustum | null = null;
  public bubbleConfig: BubbleRingConfig = { ...DEFAULT_BUBBLE_RING_CONFIG };
  public dresser: AgentDresser | null = null;
  public onPrefetchVehicle: ((spec: VehicleArchetypeSpec) => void) | null = null;

  public readonly physicsPool = new VehiclePhysicsPool(MAX_ACTIVE_ROAMERS);
  public readonly bubbleCenter = { x: 0, z: 0 };

  private initialized = false;
  private challenge: RoamerChallengeState | null = null;
  private readonly loadedSpecs = new Set<VehicleArchetypeId>();
  private readonly losScratch: StaticCollider[] = [];
  private readonly passer = new CarPasser();
  private readonly obstacles: TrafficObstacle[] = [];
  private readonly obstaclePool: TrafficObstacle[] = [];
  private readonly dynamicObstacles: DynamicObstacle[] = [];
  private readonly dynamicObstaclePool: DynamicObstacle[] = [];
  private readonly challengeRibbons = new Map<EntityId, { ribbon: TrackRibbon; profile: TrackSpeedProfile }>();

  public getChallenge(): RoamerChallengeState | null {
    return this.challenge ? { ...this.challenge } : null;
  }

  public cancelChallenge(world: ECSWorld): void {
    if (this.challenge) {
      this.challengeRibbons.delete(this.challenge.roamerEntity);
      const brain = world.getComponent(this.challenge.roamerEntity, RoamerBrainComponent);
      if (brain) {
        brain.challenged = false;
        brain.overtaking = false;
        brain.drafting = false;
      }
      this.challenge = null;
    }
  }

  /** Nearest free-roaming driver close enough to challenge in Cruise. */
  public getChallengeCandidate(world: ECSWorld): RoamerChallengeCandidate | null {
    if (!this.enabled || this.challenge) return null;
    if (world.getResource(MissionResource)?.manager.eventRunning) return null;

    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return null;
    const player = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;

    const roamers = world.query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent);
    let best: RoamerChallengeCandidate | null = null;
    let bestDist = DUEL.offerM;

    for (let i = 0; i < roamers.length; i++) {
      const id = roamers[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const brain = world.requireComponent(id, RoamerBrainComponent);
      if (!brain.assetReady) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      if (Math.abs(body.position.y - player.position.y) > 4) continue;
      const d = Math.hypot(body.position.x - player.position.x, body.position.z - player.position.z);
      if (d < bestDist) {
        bestDist = d;
        const spec = findVehicleSpec(brain.specId);
        best = {
          roamerEntity: id,
          roamerName: brain.name,
          vehicleName: spec?.name ?? brain.specId,
          distanceM: Math.round(d),
        };
      }
    }
    return best;
  }

  /** Starts an impromptu point-to-point Head-to-Head street sprint with the nearest roamer. */
  public triggerChallenge(world: ECSWorld): boolean {
    const candidate = this.getChallengeCandidate(world);
    const city = world.getResource(CityResource)?.city;
    const players = world.query(PlayerVehicleComponent);
    if (!candidate || !city || players.length === 0) return false;

    const player = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;
    const roamerId = candidate.roamerEntity;
    const brain = world.requireComponent(roamerId, RoamerBrainComponent);
    const kin = world.requireComponent(roamerId, KinematicBodyComponent);

    const pHeading = vehicleHeading(player);
    const goal = pickStreetFinish(city.roadGraph, city.halfExtent, player.position.x, player.position.z, -Math.sin(pHeading), -Math.cos(pHeading), DUEL);
    if (!goal) return false;
    brain.challenged = true;
    brain.destNodeId = goal.id;
    brain.route = planRoadRoute(city.roadGraph, kin.body.position.x, kin.body.position.z, goal.x, goal.z);
    brain.routeIndex = 0;
    brain.currentLateralOffsetM = 0;
    this.promotePhysics(brain, kin);

    if (brain.route.length >= 4) {
      const ribbon = buildTrackRibbon(brain.route, {
        closed: false,
        stepM: 10,
        roadGraph: city.roadGraph,
        spatialGrid: city.spatialGrid,
      });
      const profile = solveSpeedProfileInto(ribbon, {
        topSpeedMs: brain.baseSpeedMs * DUEL.topSpeed,
        mu: DUEL.grip,
        brakeDecelMs2: DUEL.brakeMs2,
        corneringConfidence: DUEL.confidence + brain.personality.cornering * DUEL.confidenceSkill,
      });
      this.challengeRibbons.set(roamerId, { ribbon, profile });
    } else {
      this.challengeRibbons.delete(roamerId);
    }

    this.challenge = {
      status: 'active',
      roamerEntity: roamerId,
      roamerName: candidate.roamerName,
      vehicleName: candidate.vehicleName,
      finishX: goal.x,
      finishZ: goal.z,
      distanceRemainingM: Math.round(Math.hypot(goal.x - player.position.x, goal.z - player.position.z)),
      roamerDistanceM: Math.round(Math.hypot(goal.x - kin.body.position.x, goal.z - kin.body.position.z)),
      elapsedSec: 0,
      outcomeTimerSec: 0,
    };
    return true;
  }

  public getSummary(world: ECSWorld): RoamerTelemetrySummary {
    const roamers = world.query(RoamerBrainComponent, ActiveComponent);
    let activeCount = 0;
    let promotedCount = 0;
    for (let i = 0; i < roamers.length; i++) {
      const id = roamers[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      activeCount++;
      if (world.requireComponent(id, RoamerBrainComponent).physicsPromoted) promotedCount++;
    }
    return {
      activeCount,
      promotedCount,
      assetBudgetUsed: this.loadedSpecs.size,
      assetBudgetMax: this.assetBudget,
      candidate: this.getChallengeCandidate(world),
      challenge: this.getChallenge(),
    };
  }

  private spawnPoolIfNeeded(world: ECSWorld, city: CitySim): void {
    if (this.initialized) return;
    this.initialized = true;
    const nodes = city.roadGraph.nodes.filter((n) => n.neighbors.length > 0 && (n.y ?? 0) < 0.3);
    if (nodes.length < 6 || VEHICLE_ROSTER.length === 0) return;

    const poolSize = MAX_ACTIVE_ROAMERS;
    const budgetSpecs = this.startingSpecs;

    for (let i = 0; i < poolSize; i++) {
      const spec = budgetSpecs[i % budgetSpecs.length];
      this.loadedSpecs.add(spec.id);
      this.onPrefetchVehicle?.(spec);

      const node = nodes[(i * 11 + 5) % nodes.length];
      const nextNode = city.roadGraph.nodes[node.neighbors[0]] ?? node;
      const heading = Math.atan2(-(nextNode.x - node.x), -(nextNode.z - node.z));
      const y = restRideHeight(spec) + (city.groundHeightAt ? city.groundHeightAt(node.x, node.z) : 0);

      const eid = world.createEntity();
      const body: AgentPhysicsBody = {
        position: vec3.create(node.x, y, node.z),
        velocity: vec3.create(),
        mass: spec.mass,
        radius: Math.max(1.5, (spec.halfLength + spec.halfWidth) * 0.52),
        halfWidth: spec.halfWidth * 0.95,
        halfLength: spec.halfLength * 0.95,
        stunTimer: 0,
        headingRad: heading,
        rideHeight: restRideHeight(spec),
      };
      const kin = new KinematicBodyComponent(body, null);
      const { street: personality } = RACER_CHARACTERS[i % RACER_CHARACTERS.length];
      const brain = new RoamerBrainComponent(
        `roamer-${i + 1}`,
        ROAMER_CALLSIGNS[i % ROAMER_CALLSIGNS.length],
        spec.id,
        personality,
        clamp((spec.topSpeedMs * 0.65) * personality.topSpeed, 17, 36),
      );
      brain.destNodeId = nextNode.id;
      brain.assetReady = true;
      brain.assetWarmProgress = 1;

      world
        .addComponent(eid, KinematicBodyComponent, kin)
        .addComponent(eid, SteeringComponent, new SteeringComponent())
        .addComponent(eid, ActiveComponent, new ActiveComponent(i < clamp(this.desiredCount, MIN_ACTIVE_ROAMERS, MAX_ACTIVE_ROAMERS)))
        .addComponent(eid, RoamerBrainComponent, brain)
        .addComponent(eid, SlipstreamComponent, new SlipstreamComponent('racers'));

      if (this.dresser) {
        this.dresser.dressVehicle(world, eid, body, {
          spec,
          tint: pickTrafficPaintTint(i * 19 + 3),
          reflectStrength: 0.42,
          shadowAlpha: 0.55,
          shadow: vehicleShadow(spec),
        });
      }
    }
  }

  /** The cars it starts with, so their meshes can be made ahead. */
  public get startingSpecs(): VehicleArchetypeSpec[] {
    return this.selectBudgetRosterSpecs(this.assetBudget);
  }

  /** Street racers drive the player's cars, but never a police car. */
  private selectBudgetRosterSpecs(budget: number): VehicleArchetypeSpec[] {
    const civilian = VEHICLE_ROSTER.filter((v) => !isPoliceCar(v));
    const cap = clamp(Math.round(budget), 2, civilian.length);
    const eligible = civilian.filter((v) => v.carClass === 'sport' || v.carClass === 'compact' || v.carClass === 'special');
    const source = eligible.length > 0 ? eligible : civilian;
    const picked: VehicleArchetypeSpec[] = [];
    for (let i = 0; i < source.length && picked.length < cap; i++) {
      picked.push(source[i]);
    }
    return picked;
  }

  private promotePhysics(brain: RoamerBrainComponent, kin: KinematicBodyComponent): void {
    if (kin.vehicle) {
      brain.physicsPromoted = true;
      return;
    }
    const spec = findVehicleSpec(brain.specId);
    if (!spec) return;
    const v = this.physicsPool.acquire(
      spec,
      kin.body.position.x,
      kin.body.position.y,
      kin.body.position.z,
      kin.body.headingRad,
      kin.body.velocity.x,
      kin.body.velocity.z,
    );
    if (v) {
      kin.vehicle = v;
      kin.pooledPhysics = true;
      kin.syncedX = kin.body.position.x;
      kin.syncedZ = kin.body.position.z;
      kin.syncedHeadingRad = kin.body.headingRad;
      brain.physicsPromoted = true;
    }
  }

  private demotePhysics(brain: RoamerBrainComponent, kin: KinematicBodyComponent): void {
    if (kin.pooledPhysics && kin.vehicle) {
      this.physicsPool.release(kin.vehicle);
      kin.vehicle = null;
      kin.pooledPhysics = false;
    }
    brain.physicsPromoted = false;
  }

  private pickRouteNode(
    city: CitySim,
    fromX: number,
    fromZ: number,
    minR: number,
    maxR: number,
    seed: number,
    hideFromPlayer: boolean,
    playerX: number,
    playerZ: number,
  ): number {
    const nodes = city.roadGraph.nodes;
    if (nodes.length === 0) return -1;
    const minSq = minR * minR;
    const maxSq = maxR * maxR;
    const start = Math.abs(seed) % nodes.length;
    let fallback = -1;
    for (let k = 0; k < nodes.length; k++) {
      const n = nodes[(start + k * 5) % nodes.length];
      if (!n || n.neighbors.length === 0 || (n.y ?? 0) >= 0.3) continue;
      const dx = n.x - fromX;
      const dz = n.z - fromZ;
      const d2 = dx * dx + dz * dz;
      if (d2 < minSq || d2 > maxSq) continue;
      if (fallback < 0) fallback = n.id;
      if (!hideFromPlayer || !isSpotVisibleToPlayer(city, this.frustum, playerX, playerZ, n.x, n.z, this.losScratch)) {
        return n.id;
      }
    }
    return fallback;
  }

  private addObstacle(at: Readonly<Vec3>, headingRad: number, speedMs: number, halfLength = 2.2, halfWidth = 1): void {
    let o = this.obstaclePool[this.obstacles.length];
    if (!o) {
      o = { x: 0, z: 0, headingRad: 0 };
      this.obstaclePool.push(o);
    }
    Object.assign(o, { x: at.x, y: at.y, z: at.z, headingRad, speedMs, halfLength, halfWidth });
    this.obstacles.push(o);
  }

  /** Every car a street racer has to mind, the player's among them. */
  private collectTrafficObstacles(world: ECSWorld, player: PlayerVehicleComponent['vehicle']): void {
    this.obstacles.length = 0;
    this.dynamicObstacles.length = 0;

    let pObs = this.dynamicObstaclePool[0];
    if (!pObs) {
      pObs = { id: -1, x: 0, y: 0, z: 0, vx: 0, vz: 0, radius: 1.8, headingRad: 0 };
      this.dynamicObstaclePool.push(pObs);
    }
    pObs.id = -1;
    pObs.x = player.position.x;
    pObs.y = player.position.y;
    pObs.z = player.position.z;
    pObs.vx = player.velocity.x;
    pObs.vz = player.velocity.z;
    pObs.radius = Math.max(1.5, (player.config.halfLength + player.config.halfWidth) * 0.52);
    pObs.headingRad = vehicleHeading(player);
    this.dynamicObstacles.push(pObs);
    const { halfLength, halfWidth } = player.config;
    this.addObstacle(player.position, pObs.headingRad, Math.hypot(player.velocity.x, player.velocity.z), halfLength, halfWidth);

    const agents = world.query(KinematicBodyComponent, ActiveComponent);
    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      if (world.hasComponent(id, PedestrianBrainComponent)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      this.addObstacle(body.position, body.headingRad, Math.hypot(body.velocity.x, body.velocity.z), body.halfLength, body.halfWidth);

      let dyn = this.dynamicObstaclePool[this.dynamicObstacles.length];
      if (!dyn) {
        dyn = { id: 0, x: 0, y: 0, z: 0, vx: 0, vz: 0, radius: 1.8, headingRad: 0 };
        this.dynamicObstaclePool.push(dyn);
      }
      dyn.id = id;
      dyn.x = body.position.x;
      dyn.y = body.position.y;
      dyn.z = body.position.z;
      dyn.vx = body.velocity.x;
      dyn.vz = body.velocity.z;
      dyn.radius = body.radius;
      dyn.headingRad = body.headingRad;
      this.dynamicObstacles.push(dyn);
    }
  }

  private pastCars(city: CitySim, brain: RoamerBrainComponent, body: Readonly<AgentPhysicsBody>, target: Readonly<{ x: number; z: number }>): WayPast {
    const way = this.passer.past(city, body, target, this.obstacles, RACER_TUNING.pass, brain.passM);
    brain.passM = way.offsetM;
    return way;
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const city = world.getResource(CityResource)?.city;
    const players = world.query(PlayerVehicleComponent);
    if (!city || players.length === 0) return;

    const nodes = city.roadGraph.nodes;
    if (nodes.length < 8) return;

    this.spawnPoolIfNeeded(world, city);
    const player = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;
    const allowRoamers = this.enabled && !world.getResource(MissionResource)?.manager.eventRunning;

    const roamers = world.query(RoamerBrainComponent, KinematicBodyComponent, SteeringComponent, ActiveComponent);
    if (!allowRoamers) {
      this.cancelChallenge(world);
      for (let i = 0; i < roamers.length; i++) {
        const id = roamers[i];
        world.requireComponent(id, ActiveComponent).active = false;
        this.demotePhysics(world.requireComponent(id, RoamerBrainComponent), world.requireComponent(id, KinematicBodyComponent));
      }
      return;
    }

    const ring = effectiveBubbleConfig(city.halfExtent || 1000, this.bubbleConfig);
    computeTrafficBubbleCenter(
      player.position.x,
      player.position.z,
      player.velocity.x,
      player.velocity.z,
      this.bubbleCenter,
      ring.velocityBiasMaxM,
    );

    const activeTarget = clamp(
      Math.round(clamp(this.desiredCount, MIN_ACTIVE_ROAMERS, MAX_ACTIVE_ROAMERS) * clamp(this.frameBudgetScale, 0.5, 1)),
      MIN_ACTIVE_ROAMERS,
      Math.min(MAX_ACTIVE_ROAMERS, roamers.length),
    );
    const innerPromoteM = Math.min(ring.innerRadiusM, 200);
    this.collectTrafficObstacles(world, player);

    for (let i = 0; i < roamers.length; i++) {
      const id = roamers[i];
      const act = world.requireComponent(id, ActiveComponent);
      const brain = world.requireComponent(id, RoamerBrainComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const steer = world.requireComponent(id, SteeringComponent);

      const wanted = i < activeTarget || brain.challenged;
      // Coming back after an event, none appears before the player's eyes: it waits where it was until they look away.
      const inView = () => isSpotVisibleToPlayer(city, this.frustum, player.position.x, player.position.z, kin.body.position.x, kin.body.position.z, this.losScratch);
      const shouldBeActive = wanted && (act.active || brain.challenged || !inView());
      act.active = shouldBeActive;
      if (!shouldBeActive) {
        this.demotePhysics(brain, kin);
        steer.stop();
        continue;
      }

      if (!brain.assetReady) {
        brain.assetWarmProgress = Math.min(1, brain.assetWarmProgress + ctx.dt * 4);
        if (brain.assetWarmProgress >= 1) brain.assetReady = true;
      }

      const distToBubble = Math.hypot(kin.body.position.x - this.bubbleCenter.x, kin.body.position.z - this.bubbleCenter.z);
      const distToPlayer = Math.hypot(kin.body.position.x - player.position.x, kin.body.position.z - player.position.z);

      // One that gets nowhere (wedged between the rails of a ramp, say) would hold up everyone behind it.
      brain.stuckSec += ctx.dt;
      if (Math.hypot(kin.body.position.x - brain.stuckX, kin.body.position.z - brain.stuckZ) > STUCK_REACH_M) {
        brain.stuckX = kin.body.position.x;
        brain.stuckZ = kin.body.position.z;
        brain.stuckSec = 0;
      }

      // Recycle far and stuck roamers back onto outer-ring patrol routes out of camera view.
      if (!brain.challenged && (distToBubble > ring.outerDespawnRadiusM || brain.stuckSec > STUCK_GIVE_UP_SEC)) {
        if (!isSpotVisibleToPlayer(city, this.frustum, player.position.x, player.position.z, kin.body.position.x, kin.body.position.z, this.losScratch) || distToBubble > ring.outerDespawnRadiusM * 1.15) {
          const spawnId = this.pickRouteNode(
            city,
            this.bubbleCenter.x,
            this.bubbleCenter.z,
            ring.innerRadiusM * 0.85,
            ring.outerSpawnRadiusM,
            i * 31 + Math.floor(ctx.elapsedTime * 7),
            true,
            player.position.x,
            player.position.z,
          );
          if (spawnId >= 0) {
            const sn = nodes[spawnId];
            this.demotePhysics(brain, kin);
            kin.body.position.x = sn.x;
            kin.body.position.z = sn.z;
            kin.body.position.y = (kin.body.rideHeight ?? 0.65) + (city.groundHeightAt ? city.groundHeightAt(sn.x, sn.z) : 0);
            vec3.set(kin.body.velocity, 0, 0, 0);
            kin.capturePrev();
            brain.route.length = 0;
            brain.routeIndex = 0;
            brain.destNodeId = -1;
            brain.stuckSec = 0;
          }
        }
      }

      // LOD physics promotion near player or in Head-to-Head challenge; kinematic fallback when far.
      if (distToPlayer <= innerPromoteM || brain.challenged) {
        this.promotePhysics(brain, kin);
      } else if (distToPlayer > innerPromoteM + 55) {
        this.demotePhysics(brain, kin);
      }

      // Ensure roamer holds a valid patrol/destination spline route on the road graph.
      brain.replanSec = Math.max(0, brain.replanSec - ctx.dt);
      const destNode = nodes[brain.destNodeId];
      if (
        !destNode ||
        brain.route.length === 0 ||
        brain.routeIndex >= brain.route.length ||
        Math.hypot(destNode.x - kin.body.position.x, destNode.z - kin.body.position.z) < ROAMER_WAYPOINT_RADIUS_M * 1.6
      ) {
        if (!brain.challenged) {
          const nextDest = this.pickRouteNode(
            city,
            this.bubbleCenter.x,
            this.bubbleCenter.z,
            90,
            ring.outerSpawnRadiusM,
            i * 53 + Math.floor(ctx.elapsedTime * 13),
            false,
            player.position.x,
            player.position.z,
          );
          if (nextDest >= 0) {
            brain.destNodeId = nextDest;
            const startId = nearestRoadNode(city.roadGraph, kin.body.position.x, kin.body.position.z);
            const pathIds = startId >= 0 ? findRoadPath(city.roadGraph, startId, nextDest, ROAMER_WRONG_WAY_COST) : [];
            brain.route = pathIds.map((pid) => ({ x: nodes[pid].x, z: nodes[pid].z }));
            brain.routeIndex = 0;
          }
        }
      }

      let wp = brain.route[brain.routeIndex];
      const speedNow = Math.hypot(kin.body.velocity.x, kin.body.velocity.z);
      const wpRad = Math.max(ROAMER_WAYPOINT_RADIUS_M, speedNow * 0.72);
      while (wp && brain.routeIndex < brain.route.length - 1 && Math.hypot(wp.x - kin.body.position.x, wp.z - kin.body.position.z) < wpRad) {
        wp = brain.route[++brain.routeIndex];
      }

      const chData = brain.challenged ? this.challengeRibbons.get(id) : undefined;
      if (chData && chData.ribbon.samples.length >= 4) {
        const { ribbon, profile } = chData;
        const speedNow = Math.hypot(kin.body.velocity.x, kin.body.velocity.z);
        const proj = projectOntoRibbon(ribbon, kin.body.position.x, kin.body.position.z);
        if (proj.distSq <= 75 * 75) {
          const lookIdx = advanceRibbonIndex(ribbon, proj.sampleIndex, clamp(22 + speedNow * 0.8, 20, 42));
          const afterIdx = advanceRibbonIndex(ribbon, lookIdx, 22);
          const curSample = ribbon.samples[proj.sampleIndex];
          const lookSample = ribbon.samples[lookIdx];
          const afterSample = ribbon.samples[afterIdx];
          // Only where the road lets it go flat out: in a bend its tires set the pace.
          const pull = profile.targetSpeeds[lookIdx] >= profile.targetSpeeds[proj.sampleIndex] - 0.5 ? (kin.vehicle?.pull.topSpeed ?? 1) : 1;
          const ribbonSpeed = Math.min(profile.targetSpeeds[proj.sampleIndex], profile.targetSpeeds[lookIdx] + 2.5);
          const decision = evaluateRibbonOvertake({
            selfId: id,
            x: kin.body.position.x,
            y: kin.body.position.y,
            z: kin.body.position.z,
            vx: kin.body.velocity.x,
            vz: kin.body.velocity.z,
            headingRad: kin.body.headingRad,
            preferredOffsetM: lookSample.racingOffsetM,
            currentOffsetM: brain.currentLateralOffsetM,
            sample: curSample,
            targetSpeedMs: ribbonSpeed,
            aggression: DUEL.aggression + brain.personality.aggression * DUEL.aggressionSkill,
            obstacles: this.dynamicObstacles,
            dt: ctx.dt,
          });
          brain.currentLateralOffsetM = decision.lateralOffsetM;
          brain.overtaking = decision.overtaking;
          brain.drafting = decision.drafting;
          const aimPt = sampleCorridorPoint(lookSample, decision.lateralOffsetM);
          const nextPt = sampleCorridorPoint(afterSample, decision.lateralOffsetM);
          const cornerAccel = DUEL.cornerMs2 + brain.personality.cornering * DUEL.cornerSkillMs2;
          const way = this.pastCars(city, brain, kin.body, aimPt);
          steer.seek(way.x, way.z, Math.min(decision.targetSpeedMs * pull, way.limitMs), 3.6, cornerAccel);
          steer.then(nextPt.x, nextPt.z);
          steer.signal = ribbonTurnSignal(ribbon, proj.sampleIndex);
          continue;
        }
      }

      if (wp) {
        brain.overtaking = false;
        brain.drafting = false;
        const paceBoost = brain.challenged ? DUEL.pace : 1;
        const cornerAccel = STREET.cornerMs2 + brain.personality.cornering * STREET.cornerSkillMs2;
        const line = brain.passM === 0 ? backToLine(brain.route[brain.routeIndex - 1], wp, kin.body.position, speedNow) : null;
        const way = this.pastCars(city, brain, kin.body, line ?? wp);
        steer.seek(way.x, way.z, Math.min(brain.baseSpeedMs * paceBoost, way.limitMs, isBesideRoad(city, kin.body.position) ? STREET.offRoadMs : Infinity), 3.4, cornerAccel);
        const nextWp = brain.route[brain.routeIndex + 1];
        if (line) steer.then(wp.x, wp.z);
        else if (nextWp) steer.then(nextWp.x, nextWp.z);
        steer.signal = turnSignalAhead(kin.body.position, wp, nextWp);
      } else {
        brain.overtaking = false;
        brain.drafting = false;
        steer.stop();
      }
    }

    // Update Head-to-Head challenge state if active.
    if (this.challenge) {
      const ch = this.challenge;
      if (ch.status !== 'active') {
        ch.outcomeTimerSec += ctx.dt;
        if (ch.outcomeTimerSec >= DUEL.resultSec) {
          this.cancelChallenge(world);
        }
      } else {
        ch.elapsedSec += ctx.dt;
        const roamerBody = world.requireComponent(ch.roamerEntity, KinematicBodyComponent).body;
        const playerDist = Math.hypot(ch.finishX - player.position.x, ch.finishZ - player.position.z);
        const roamerDist = Math.hypot(ch.finishX - roamerBody.position.x, ch.finishZ - roamerBody.position.z);
        ch.distanceRemainingM = Math.round(playerDist);
        ch.roamerDistanceM = Math.round(roamerDist);
        if (playerDist <= DUEL.finishM) {
          ch.status = 'won';
          world.requireComponent(ch.roamerEntity, RoamerBrainComponent).challenged = false;
        } else if (roamerDist <= DUEL.finishM || ch.elapsedSec > DUEL.giveUpSec) {
          ch.status = 'lost';
          world.requireComponent(ch.roamerEntity, RoamerBrainComponent).challenged = false;
        }
      }
    }
  }
}

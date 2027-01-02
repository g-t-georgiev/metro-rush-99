import { pickStreetFinish } from '../game/streetFinish';
import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { clamp, flatLength, type Vec3, vec3 } from '../engine/math';
import { AgentPhysicsBody, restRideHeight, StaticCollider } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import { type Help, helpFor, NO_HELP } from '../game/help';
import { RACER_CHARACTERS } from '../game/content/racerCharacters';
import { drivingRules } from '../game/content/drivingRules';
import { RACER_TUNING } from '../game/content/racerTuning';
import { AgentDresser, vehicleShadow } from '../game/prefabs';
import { distanceToEdge, edgesNear } from '../game/roadNetwork';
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
import { type TrafficObstacle, turnSignalAhead } from '../game/trafficRules';
import { vehicleHeading } from '../sim/aiDriver';
import { findVehicleSpec, isPoliceCar, VEHICLE_ROSTER, VehicleArchetypeId, VehicleArchetypeSpec } from '../game/vehicles';
import { CarPasser, type WayPast } from './carPasser';
import { type BoxedCar, keepStandoff } from './rivals/standoff';
import { junctionsWithWaysOn } from '../game/roadRoute';
import { aimAtPoint, type AimAt } from './lookAhead';
import { PlayerCarGuard } from './playerCarGuard';
import { RouteKeeper } from './routeKeeper';
import { racesHard, StreetPilot, streetPace } from './streetPilot';
import { StreetRaces } from './streetRaces';
import type { CarsAbout } from './linePilot';
import { difficultyLevel } from '../game/content/difficulty';
import type { DifficultyTier } from '../game/missions';
import { DEFAULT_DIFFICULTY } from '@metro/content';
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

const { route: ROUTE, street: STREET, duel: DUEL, standing: STANDING, among: AMONG } = RACER_TUNING;
export const MIN_ACTIVE_ROAMERS = STREET.fewest;
export const MAX_ACTIVE_ROAMERS = STREET.most;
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
  /** Whether they may race each other; not with other players about. */
  public mayRaceEachOther = true;
  public difficulty: DifficultyTier = DEFAULT_DIFFICULTY;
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
  private readonly ways = new RouteKeeper(drivingRules('racer'));
  private readonly obstacles: TrafficObstacle[] = [];
  private readonly obstaclePool: TrafficObstacle[] = [];
  private readonly dynamicObstacles: BoxedCar[] = [];
  private readonly dynamicObstaclePool: BoxedCar[] = [];
  /** Where each has last looked for a way on to. */
  private readonly triedNodes: number[] = [];
  private readonly pilot = new StreetPilot();
  private readonly guard = new PlayerCarGuard();
  /** Races they have among themselves. */
  public readonly races = new StreetRaces(this.ways);
  private readonly standing: TrafficObstacle[] = [];
  private readonly going: BoxedCar[] = [];
  private readonly cars: CarsAbout = { all: this.dynamicObstacles, going: this.going, standing: this.standing };

  public getChallenge(): RoamerChallengeState | null {
    return this.challenge ? { ...this.challenge } : null;
  }

  public cancelChallenge(world: ECSWorld): void {
    if (this.challenge) {
      const brain = world.getComponent(this.challenge.roamerEntity, RoamerBrainComponent);
      if (brain) {
        brain.challenged = false;
        brain.overtaking = false;
        brain.drafting = false;
      }
      this.challenge = null;
    }
  }

  /** Nearest free-roaming driver close enough to challenge in Cruise, who is not racing somebody else. */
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
      if (!brain.assetReady || brain.race) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      if (Math.abs(body.position.y - player.position.y) > 4) continue;
      const d = flatLength(body.position.x - player.position.x, body.position.z - player.position.z);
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
    this.races.stop(world);
    brain.challenged = true;
    brain.destNodeId = goal.id;
    brain.wedges = 0;
    this.ways.plan(city, kin.body, brain, goal);
    brain.currentLateralOffsetM = 0;
    this.promotePhysics(brain, kin);

    this.challenge = {
      status: 'active',
      roamerEntity: roamerId,
      roamerName: candidate.roamerName,
      vehicleName: candidate.vehicleName,
      finishX: goal.x,
      finishZ: goal.z,
      distanceRemainingM: Math.round(flatLength(goal.x - player.position.x, goal.z - player.position.z)),
      roamerDistanceM: Math.round(flatLength(goal.x - kin.body.position.x, goal.z - kin.body.position.z)),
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

  /** Takes them all off the streets, and ends their races. A system that is off does not do so itself. */
  public sendAway(world: ECSWorld): void {
    this.cancelChallenge(world);
    this.races.stop(world);
    for (const id of world.query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent)) {
      world.requireComponent(id, ActiveComponent).active = false;
      this.demotePhysics(world.requireComponent(id, RoamerBrainComponent), world.requireComponent(id, KinematicBodyComponent));
    }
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
        clamp(spec.topSpeedMs * STREET.topShare * personality.topSpeed, ...STREET.topMs),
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
    from?: Readonly<{ x: number; z: number }>,
  ): number {
    const nodes = city.roadGraph.nodes;
    if (nodes.length === 0) return -1;
    const minSq = minR * minR;
    const maxSq = maxR * maxR;
    const start = Math.abs(seed) % nodes.length;
    const waysOn = junctionsWithWaysOn(city.roadGraph);
    let fallback = -1;
    for (let k = 0; k < nodes.length; k++) {
      const n = nodes[(start + k * 5) % nodes.length];
      // Nowhere up on a ramp, nor where it would have to turn round.
      if (!n || !waysOn.has(n.id) || (n.y ?? 0) >= 0.3) continue;
      // Where it is about to be anyway is nowhere to go to next.
      if (from && flatLength(n.x - from.x, n.z - from.z) < STREET.nextM) continue;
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
    this.standing.length = 0;
    this.going.length = 0;

    let pObs = this.dynamicObstaclePool[0];
    if (!pObs) {
      pObs = { id: -1, x: 0, y: 0, z: 0, vx: 0, vz: 0, radius: 1.8, headingRad: 0, halfLength: 2.2, halfWidth: 1 };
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
    pObs.racing = this.challenge !== null;
    this.dynamicObstacles.push(pObs);
    const { halfLength, halfWidth } = player.config;
    Object.assign(pObs, { halfLength, halfWidth });
    this.addObstacle(player.position, pObs.headingRad, flatLength(player.velocity.x, player.velocity.z), halfLength, halfWidth);

    const agents = world.query(KinematicBodyComponent, ActiveComponent);
    for (let i = 0; i < agents.length; i++) {
      const id = agents[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      if (world.hasComponent(id, PedestrianBrainComponent)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      this.addObstacle(body.position, body.headingRad, flatLength(body.velocity.x, body.velocity.z), body.halfLength, body.halfWidth);

      let dyn = this.dynamicObstaclePool[this.dynamicObstacles.length];
      if (!dyn) {
        dyn = { id: 0, x: 0, y: 0, z: 0, vx: 0, vz: 0, radius: 1.8, headingRad: 0, halfLength: 2.2, halfWidth: 1 };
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
      const roamer = world.getComponent(id, RoamerBrainComponent);
      dyn.racing = roamer !== undefined && racesHard(roamer);
      dyn.halfLength = body.halfLength ?? 2.2;
      dyn.halfWidth = body.halfWidth ?? 1;
      this.dynamicObstacles.push(dyn);
    }
    // The two lists hold the same cars in the same order.
    this.dynamicObstacles.forEach((o, i) => {
      if (flatLength(o.vx, o.vz) > STANDING.belowMs) this.going.push(o);
      else this.standing.push(this.obstacles[i]);
    });
  }

  /** Round the cars it stands in front of, or comes up to on a line that is `full`; null with none in its way. */
  private roundCar(city: CitySim, brain: RoamerBrainComponent, body: Readonly<AgentPhysicsBody>, aim: Readonly<{ x: number; z: number }>, full: boolean): WayPast | null {
    const { x, z } = body.position;
    const speedMs = flatLength(body.velocity.x, body.velocity.z);
    const reachM = STANDING.pass.lookMinM + 7 + (full ? speedMs : 0);
    if ((speedMs > STANDING.belowMs && !full) || !this.standing.some((o) => flatLength(o.x - x, o.z - z) < reachM)) return null;
    const way = this.pastCars(city, brain, body, aim);
    return way.offsetM === 0 && way.limitMs === Infinity ? null : way;
  }

  private pastCars(city: CitySim, brain: RoamerBrainComponent, body: Readonly<AgentPhysicsBody>, target: Readonly<{ x: number; z: number }>): WayPast {
    const way = this.passer.past(city, body, target, this.obstacles, RACER_TUNING.pass, brain.passM);
    brain.passM = way.offsetM;
    return way;
  }

  /** What the one who races the player gets when far behind them. */
  private helpOf(city: CitySim, id: EntityId, at: Readonly<Vec3>, player: Readonly<Vec3>): Help {
    const ch = this.challenge;
    if (ch?.status !== 'active' || ch.roamerEntity !== id) return NO_HELP;
    const behindM = flatLength(ch.finishX - at.x, ch.finishZ - at.z) - flatLength(ch.finishX - player.x, ch.finishZ - player.z);
    return helpFor(difficultyLevel(this.difficulty).help.racers, behindM, () => isSpotVisibleToPlayer(city, this.frustum, player.x, player.z, at.x, at.z, this.losScratch));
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
      this.sendAway(world);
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
    this.pilot.beginStep();
    this.guard.begin(player, ctx.dt);
    this.races.update(world, city, player.position, this.mayRaceEachOther && !this.challenge, ctx.dt);

    for (let i = 0; i < roamers.length; i++) {
      const id = roamers[i];
      const act = world.requireComponent(id, ActiveComponent);
      const brain = world.requireComponent(id, RoamerBrainComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const steer = world.requireComponent(id, SteeringComponent);

      const wanted = i < activeTarget || brain.challenged || brain.race !== null;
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

      const distToBubble = flatLength(kin.body.position.x - this.bubbleCenter.x, kin.body.position.z - this.bubbleCenter.z);
      const distToPlayer = flatLength(kin.body.position.x - player.position.x, kin.body.position.z - player.position.z);

      // One that gets nowhere (wedged between the rails of a ramp, say) would hold up everyone behind it.
      brain.stuckSec += ctx.dt;
      if (flatLength(kin.body.position.x - brain.stuckX, kin.body.position.z - brain.stuckZ) > STUCK_REACH_M) {
        brain.stuckX = kin.body.position.x;
        brain.stuckZ = kin.body.position.z;
        brain.stuckSec = 0;
      }

      // Recycle far and stuck roamers back onto outer-ring patrol routes out of camera view.
      if (!brain.challenged && ((distToBubble > ring.outerDespawnRadiusM && !brain.race) || brain.stuckSec > STUCK_GIVE_UP_SEC)) {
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
            brain.race = null;
            this.demotePhysics(brain, kin);
            kin.body.position.x = sn.x;
            kin.body.position.z = sn.z;
            kin.body.position.y = (kin.body.rideHeight ?? 0.65) + (city.groundHeightAt ? city.groundHeightAt(sn.x, sn.z) : 0);
            vec3.set(kin.body.velocity, 0, 0, 0);
            const on = nodes[(sn.trafficOut?.length ? sn.trafficOut : sn.neighbors)[0]];
            kin.body.headingRad = Math.atan2(sn.x - on.x, sn.z - on.z);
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
      // After a rewind it knows only where it was going.
      const lost = this.ways.lost(kin, brain, ctx.dt) || (brain.destNodeId >= 0 && brain.route.length === 0);
      // It may have planned on from the finish already, which another way need not pass.
      if (lost && brain.race) brain.destNodeId = this.races.current?.goalId ?? brain.destNodeId;
      const destNode = nodes[brain.destNodeId];
      const toGoM = destNode ? flatLength(destNode.x - kin.body.position.x, destNode.z - kin.body.position.z) : 0;
      const pickNext = (): number =>
        this.pickRouteNode(city, this.bubbleCenter.x, this.bubbleCenter.z, 90, ring.outerSpawnRadiusM, i * 53 + Math.floor(ctx.elapsedTime * 13), false, player.position.x, player.position.z, kin.body.position);
      if (!destNode || (brain.route.length > 0 && brain.routeIndex >= brain.route.length) || toGoM < ROUTE.reachM * 1.6 || (lost && brain.wedges > 2)) {
        const nextDest = brain.challenged ? -1 : pickNext();
        if (nextDest >= 0) {
          brain.destNodeId = nextDest;
          this.ways.plan(city, kin.body, brain, nodes[nextDest]);
        }
      } else if (!lost && !brain.challenged && toGoM < STREET.nextM) {
        // Nearly there, it knows already where to go on to, and that is nowhere it would have to turn round for.
        const nextDest = pickNext();
        if (nextDest >= 0 && this.triedNodes[i] !== nextDest && this.ways.goOn(city, brain, destNode.id, nextDest)) brain.destNodeId = nextDest;
        this.triedNodes[i] = nextDest;
      } else if (lost) {
        this.ways.plan(city, kin.body, brain, destNode);
      }

      const speedNow = flatLength(kin.body.velocity.x, kin.body.velocity.z);
      this.ways.advance(kin.body, brain, Math.max(ROUTE.reachM, speedNow * ROUTE.reachSec));
      const wp = brain.route[brain.routeIndex];

      const pace = streetPace(brain, difficultyLevel(this.difficulty).street);
      const help = this.helpOf(city, id, kin.body.position, player.position);
      pace.topMs *= help.topSpeed;
      let heededMs = Infinity;
      const heed = (ways: readonly AimAt[]): number => (heededMs = Math.min(...ways.map((way) => this.guard.limitMs(kin.body, pace.cornerMs2, way))));
      const holdBack = (): void => {
        const backed = kin.reverseSec > 0;
        brain.heldByPlayerSec = this.guard.holdBack(kin, steer, heededMs, brain.heldByPlayerSec, this.dynamicObstacles, ctx.dt);
        if (!backed && brain.heldByPlayerSec === 0 && heededMs === 0 && kin.reverseSec > 0) this.ways.makesRoom(kin.body, brain);
      };
      if (wp && this.pilot.drive(world, city, id, brain, kin, steer, pace, this.cars, (aim, full) => this.roundCar(city, brain, kin.body, aim, full), heed, distToPlayer < STANDING.ahead.nearM, ctx.dt)) {
        holdBack();
        steer.setHelp(help);
        continue;
      }

      if (wp) {
        brain.overtaking = false;
        brain.drafting = false;
        const paceBoost = racesHard(brain) ? DUEL.pace : brain.race === 'wait' ? AMONG.gather.waitPace : 1;
        const cornerAccel = STREET.cornerMs2 + brain.personality.cornering * STREET.cornerSkillMs2;
        const line = brain.passM === 0 ? this.ways.backToLine(city, kin.body, brain, speedNow) : null;
        const way = this.pastCars(city, brain, kin.body, line ?? wp);
        const stands = keepStandoff(id, kin, brain, this.dynamicObstacles, brain.passM !== 0, ctx.dt);
        steer.seek(way.x, way.z, stands ? 0 : Math.min(brain.baseSpeedMs * paceBoost, way.limitMs, heed([aimAtPoint(kin.body, way)]), isBesideRoad(city, kin.body.position) ? STREET.offRoadMs : Infinity), 3.4, cornerAccel);
        const nextWp = brain.route[brain.routeIndex + 1];
        if (line) steer.then(wp.x, wp.z);
        else if (nextWp) steer.then(nextWp.x, nextWp.z);
        steer.signal = turnSignalAhead(kin.body.position, wp, nextWp);
        holdBack();
        steer.setHelp(help);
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
        const playerDist = flatLength(ch.finishX - player.position.x, ch.finishZ - player.position.z);
        const roamerDist = flatLength(ch.finishX - roamerBody.position.x, ch.finishZ - roamerBody.position.z);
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

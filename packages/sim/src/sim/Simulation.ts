import { runKey } from '../game/mission/stages';
import { createRng, type ContentCatalog, type Level, type Theme, type TimeOfDay } from '@metro/content';
import { ECSWorld, EntityId } from '@metro/shared';
import { keepPedestriansOutOfWalls, PedestrianAISystem, RivalRaceSystem, TailTargetSystem, TrafficAISystem } from '../ecs/aiSystems';
import { PedestrianClearSystem } from '../ecs/pedestrians/pedestrianClearSystem';
import { beaconFlashes } from '../ecs/police/beacon';
import { PolicePursuitSystem } from '../ecs/police/policePursuitSystem';
import { ParkedCarSystem } from '../ecs/traffic/parkedCarSystem';
import { SignalControlSystem } from '../ecs/traffic/signalControlSystem';
import {
  AgentLocomotionSystem,
  AgentPlayerCollisionSystem,
  AgentStaticCollisionSystem,
  AgentTrafficCollisionSystem,
} from '../ecs/agentSystems';
import { PoliceBustSystem } from '../ecs/policeBustSystem';
import { FreeRoamSystem } from '../ecs/freeRoamSystem';
import { PoliceRecoverySystem } from '../ecs/policeRecoverySystem';
import { PoliceReserveSystem } from '../ecs/police/policeReserveSystem';
import { RoamerChallengeCandidate, RoamerChallengeState, RoamerDirectorSystem, RoamerTelemetrySummary } from '../ecs/roamerSystem';
import {
  ActiveComponent,
  HelicopterComponent,
  KinematicBodyComponent,
  ParkedCarComponent,
  PlayerVehicleComponent,
  SlipstreamComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  RoamerBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TailTargetComponent,
  TrafficBrainComponent,
  TransformComponent,
  VehicleInputComponent,
} from '../ecs/components';
import { AgentCrashEvent } from '../ecs/events';
import { CityResource, MissionResource, SignalDemandResource } from '../ecs/resources';
import { MissionSystem, PropSimulationSystem, VehiclePhysicsSystem } from '../ecs/simSystems';
import type { DriveInputs } from '../engine/input/types';
import { clamp, quat, Quat, vec3, Vec3 } from '../engine/math';
import { SlipstreamSystem } from '../ecs/slipstreamSystem';
import { RaycastVehicle } from '../engine/physics';
import { pickBustSpot } from '../game/bustSpot';
import { bakeLevel, type CityBake } from '../game/cityBake';
import { CitySim, createCitySim } from '../game/citySim';
import { resolvePopulation, ResolvedPopulation } from '../game/content/population';
import { STREET_RULES } from '../game/content/streetRules';
import { difficultyLevel } from '../game/content/difficulty';
import { closesStreets, goalOf, noTraffic, stepOf } from '../game/mission/blocks';
import { layCones } from '../game/slalomCones';
import type { RaceSetup } from '../game/raceSetup';
import { DEFAULT_ESCAPE_COPS, DifficultyTier, MissionDefinition, MissionManager, missionsFromLevel } from '../game/missions';
import { resetGateProgress } from '../game/raceGates';
import { missionPlaces } from '../game/curbSpots';
import { nearestRoadNode } from '../game/roadRoute';
import { AgentDresser, EntityFactory } from '../game/prefabs';
import type { VelocityCameraFrustum } from '../game/trafficBubble';
import { findVehicleSpec, getVehicleArchetype, VehicleArchetypeId, VehicleArchetypeSpec } from '../game/vehicles';
import { CarPose, PlayerCar } from './playerCar';
import {
  DEFAULT_REPLAY_HZ,
  MAX_REPLAY_CARS,
  RaceReplayRecorder,
  ReplayCarRosterEntry,
  ReplayCarSampleInput,
} from './raceReplay';
import { crossingPlans } from './replaySignals';
import type { SignalPlan } from '../game/trafficRules';
import { DEFAULT_REWIND_DURATION_SEC, RewindRingBuffer } from './rewindBuffer';

/** A correction moving the car further than this is shown as the jump it is. */
const MAX_SMOOTHED_CORRECTION_M = 6;

export interface SimulationOptions {
  level: Level;
  catalog: ContentCatalog;
  /** Picks the pedestrians' shirt colours; the level's own theme by default. Nothing else in the sim depends on it. */
  theme?: Theme;
  vehicleId: VehicleArchetypeId;
  /** This level's bake, made beforehand (`bakeLevelSteps`) for this world alone. */
  bake?: CityBake;
  /**
   * Gives the AI entities their looks, made for the resolved population. The
   * client passes it so its entities can be drawn; a headless sim leaves it out.
   */
  dresser?: (population: ResolvedPopulation) => AgentDresser;
  /** Called by RoamerDirectorSystem ahead of outer-ring activation to stream/upload roster vehicle meshes. */
  onPrefetchVehicle?: (spec: VehicleArchetypeSpec) => void;
}

/** What happened in a step that presentation (sound, particles, camera) may want to show. */
export interface SimulationStepEvents {
  /** The player's car went into the river this step. */
  splashed: boolean;
  /** The player's car was put back on the bank this step. */
  backOnBank: boolean;
  /** The police caught the player this step. */
  busted: boolean;
  /** The player's car was put back on the road after that, this step. */
  released: boolean;
  /** A wrecked car was patched up to half its health this step. */
  repaired: boolean;
}

/**
 * One running game world without any presentation: the city, the player's
 * car, AI traffic, police, rivals and pedestrians, and the mission, advanced
 * a fixed step at a time from the player's inputs. The browser client wraps
 * it with rendering, audio, input devices and networking (`GameWorld`); the
 * game server (to come) and `bun test` run it as is.
 */
export class Simulation {
  public readonly ecs = new ECSWorld();
  public readonly city: CitySim;
  public readonly missions: MissionManager;
  public readonly vehicle: RaycastVehicle;
  public readonly population: ResolvedPopulation;
  public readonly playerEntity: EntityId;

  public readonly traffic: TrafficAISystem;
  /** Cars at the curb. */
  private readonly parked: ParkedCarSystem;
  public readonly police: PolicePursuitSystem;
  /** "Busted"; its `enabled` says whether the rule is on at all. */
  public readonly bust: PoliceBustSystem;
  public readonly recovery: PoliceRecoverySystem;
  private readonly freeRoam = new FreeRoamSystem();
  public readonly rivals: RivalRaceSystem;
  public readonly roamers: RoamerDirectorSystem;
  public readonly pedestrians: PedestrianAISystem;

  /** Seconds simulated so far. */
  public elapsedTime = 0;
  public topSpeedKmh = 0;
  /** When enabled, missions lock the gearbox into Manual (Stick Shift challenge). */
  public stickShiftMode = false;

  /** The player's car with its grid hold and river rules (shared with the server's sim). */
  public readonly car: PlayerCar;
  /** Pre-allocated circular rewind ring buffer (15-60s of snapshots, zero runtime allocs). */
  public readonly rewind: RewindRingBuffer;
  /** Bit-packed hybrid keyframe + input + discrete event race replay recorder (up to 20 cars / 10 min). */
  public readonly raceReplay = new RaceReplayRecorder(DEFAULT_REPLAY_HZ);
  public replayHeadlightsOn = false;
  public replayRecordingSuspended = false;

  private readonly levelId: string;
  private readonly input: VehicleInputComponent;
  private readonly agentPlayerCollisions = new AgentPlayerCollisionSystem();
  /** The pull behind the car ahead, for everybody who races. */
  public readonly slipstream = new SlipstreamSystem();
  private readonly vehiclePhysics = new VehiclePhysicsSystem();
  /** The plan of every signaled crossing, always in the same order. */
  public readonly crossingPlans: SignalPlan[];
  private readonly signals = new SignalControlSystem(DEFAULT_REWIND_DURATION_SEC);

  private readonly replaySlotEntities: Array<EntityId | null> = [];
  private readonly replayEntityToSlot = new Map<EntityId, number>();
  private readonly replaySamplesScratch: Array<
    Omit<ReplayCarSampleInput, 'suspension' | 'deformLevels'> & {
      suspension: [number, number, number, number];
      deformLevels: [number, number, number, number];
    }
  > = Array.from({ length: MAX_REPLAY_CARS }, (_, slot) => ({
    slot,
    x: 0,
    y: 0,
    z: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 0,
    vy: 0,
    vz: 0,
    avx: 0,
    avy: 0,
    avz: 0,
    steerRad: 0,
    wheelSpinRad: 0,
    suspension: [0.35, 0.35, 0.35, 0.35],
    deformLevels: [0, 0, 0, 0],
    braking: false,
    drifting: false,
    airborne: false,
    detachedFrontBumper: false,
    detachedRearBumper: false,
    detachedSpoiler: false,
    detachedHood: false,
    headlightsOn: false,
  }));
  private readonly replaySamplesActive: ReplayCarSampleInput[] = [];
  private readonly replayQuatScratch = quat.identity();
  private readonly replayUpAxis = { x: 0, y: 1, z: 0 };
  /** The replay's slots whose police car is a wreck. */
  private readonly replayWrecks = new Set<number>();
  private prevReplayGear: number | null = null;
  private prevReplayThrottle = 0;
  private prevReplayDrifting = false;
  private replayCollisionCooldown = 0;
  private replaySparkCooldown = 0;
  private replaySmokeCooldown = 0;
  private replayBackfireCooldown = 0;

  constructor(options: SimulationOptions) {
    const { level, catalog } = options;
    this.levelId = level.id;
    this.city = createCitySim(options.bake ?? bakeLevel(level, catalog));
    this.crossingPlans = crossingPlans(this.city.roadGraph);
    this.missions = new MissionManager(missionsFromLevel(level), this.city.roadGraph);
    const first = this.missions.getCurrentMission();
    this.city.setCircuitMode(closesStreets(first));

    this.vehicle = new RaycastVehicle(first.spawn.x, first.spawn.y, first.spawn.z, first.spawn.yawRad);
    this.vehicle.applyArchetype(getVehicleArchetype(options.vehicleId));
    this.car = new PlayerCar(this.vehicle, this.city);

    this.ecs
      .setResource(CityResource, new CityResource(this.city))
      .setResource(MissionResource, new MissionResource(this.missions))
      .setResource(SignalDemandResource, new SignalDemandResource(this.signals.demand));

    // The player's car.
    this.playerEntity = this.ecs.createEntity();
    this.input = new VehicleInputComponent();
    this.ecs
      .addComponent(this.playerEntity, TransformComponent, new TransformComponent())
      .addComponent(this.playerEntity, VehicleInputComponent, this.input)
      .addComponent(this.playerEntity, PlayerVehicleComponent, new PlayerVehicleComponent(this.vehicle))
      .addComponent(this.playerEntity, SlipstreamComponent, new SlipstreamComponent('player'));
    this.showPlayerWhereItIs();

    // AI traffic, police, rivals and pedestrians.
    this.population = resolvePopulation(level, catalog, options.theme);
    const agentDresser = options.dresser?.(this.population) ?? null;
    new EntityFactory(this.ecs, agentDresser, this.population).spawnAll(this.city.roadGraph);
    keepPedestriansOutOfWalls(this.ecs, this.city);

    this.traffic = new TrafficAISystem();
    this.parked = new ParkedCarSystem(this.traffic, missionPlaces(level, STREET_RULES.parked));
    this.police = new PolicePursuitSystem();
    this.police.random = createRng(options.level.seed);
    this.bust = new PoliceBustSystem(this.police);
    this.recovery = new PoliceRecoverySystem(this.police);
    this.rivals = new RivalRaceSystem();
    this.rivals.random = createRng(options.level.seed);
    this.roamers = new RoamerDirectorSystem();
    this.roamers.dresser = agentDresser;
    this.roamers.onPrefetchVehicle = options.onPrefetchVehicle ?? null;
    this.pedestrians = new PedestrianAISystem();
    this.ecs
      .addFixedSystem(this.slipstream)
      .addFixedSystem(this.vehiclePhysics)
      .addFixedSystem(new PropSimulationSystem())
      .addFixedSystem(this.traffic)
      .addFixedSystem(this.parked)
      .addFixedSystem(this.recovery)
      .addFixedSystem(new PoliceReserveSystem(this.police))
      .addFixedSystem(this.police)
      .addFixedSystem(this.rivals)
      .addFixedSystem(this.roamers)
      .addFixedSystem(new TailTargetSystem())
      .addFixedSystem(this.signals)
      .addFixedSystem(this.pedestrians)
      .addFixedSystem(new AgentLocomotionSystem())
      .addFixedSystem(new AgentTrafficCollisionSystem())
      .addFixedSystem(new AgentStaticCollisionSystem())
      .addFixedSystem(this.agentPlayerCollisions)
      .addFixedSystem(new PedestrianClearSystem())
      .addFixedSystem(new MissionSystem())
      .addFixedSystem(this.freeRoam)
      .addFixedSystem(this.bust);

    this.rewind = new RewindRingBuffer(DEFAULT_REWIND_DURATION_SEC, Math.max(256, this.city.props.length), first.id);
    this.rewind.recordIfDue(this, true);
    this.restartReplaySession();
  }

  /** Syncs camera frustum, time of day, and performance budget into the traffic & roamer bubble directors. */
  public setBubbleView(frustum: VelocityCameraFrustum | null, timeOfDay: TimeOfDay, frameBudgetScale: number): void {
    this.traffic.frustum = frustum;
    this.traffic.timeOfDay = timeOfDay;
    this.traffic.frameBudgetScale = frameBudgetScale;
    this.roamers.frustum = frustum;
    this.police.frustum = frustum;
    this.rivals.recovery.frustum = frustum;
    this.pedestrians.frustum = frustum;
    this.roamers.frameBudgetScale = frameBudgetScale;
  }

  public getRoamerSummary(): RoamerTelemetrySummary {
    return this.roamers.getSummary(this.ecs);
  }

  public getRoamerChallengeCandidate(): RoamerChallengeCandidate | null {
    return this.roamers.getChallengeCandidate(this.ecs);
  }

  public getRoamerChallenge(): RoamerChallengeState | null {
    return this.roamers.getChallenge();
  }

  public triggerNearestRoamerChallenge(): boolean {
    return this.roamers.triggerChallenge(this.ecs);
  }

  /** The player's controls for the next steps. */
  public setPlayerInput(inputs: DriveInputs): void {
    this.input.inputs = inputs;
  }

  public get playerInput(): DriveInputs {
    return this.input.inputs;
  }

  public get sinking(): boolean {
    return this.car.sinking;
  }

  /** True while the car is held on a start grid. */
  public get held(): boolean {
    return this.car.held !== null;
  }

  /**
   * Puts the car on `pose` and keeps it there, whatever the inputs, until
   * called with null: a race grid before GO.
   */
  public holdAt(pose: CarPose | null): void {
    this.car.holdAt(pose);
  }

  /**
   * Whether AI traffic, police and pedestrians push the player's car about.
   * Off when the server owns the car's physics: it has no traffic, so a bump
   * here would only be undone by its next correction. The pull behind other
   * cars goes with it, and so do traffic lights that react.
   */
  public get agentCollisions(): boolean {
    return this.agentPlayerCollisions.enabled;
  }

  public set agentCollisions(on: boolean) {
    this.agentPlayerCollisions.enabled = on;
    this.slipstream.playerToo = on;
    this.parked.allowed = on;
    this.signals.allowed = on;
    if (!on) this.parked.startAfresh(this.ecs);
  }

  /**
   * Called at the start of each physics step, once the inputs systems have set
   * the step's controls and any reset has happened (`PredictedCar` records the
   * step here). Null when nothing listens.
   */
  public set onBeforePhysics(fn: (() => void) | null) {
    this.vehiclePhysics.beforeStep = fn;
  }

  /** Where the player's car is drawn now: its pose plus what is left of a correction's offset. */
  public drawnPose(): { position: Vec3; rotation: Quat } {
    const pv = this.ecs.requireComponent(this.playerEntity, PlayerVehicleComponent);
    const position = vec3.add(vec3.create(), this.vehicle.position, pv.renderOffset);
    const rotation = quat.multiply(quat.identity(), pv.renderTurn, this.vehicle.rotation);
    return { position, rotation };
  }

  /**
   * The car was just moved by a correction while it was drawn at `from`:
   * keep drawing it there and let the offset fade, unless the move is a
   * jump no glide would make sense of.
   */
  public smoothCorrection(from: { position: Vec3; rotation: Quat }): void {
    const pv = this.ecs.requireComponent(this.playerEntity, PlayerVehicleComponent);
    vec3.sub(pv.renderOffset, from.position, this.vehicle.position);
    const r = this.vehicle.rotation;
    // from.rotation × conjugate(rotation): the turn from where it is to where it was drawn.
    quat.normalize(pv.renderTurn, quat.multiply(pv.renderTurn, from.rotation, { x: -r.x, y: -r.y, z: -r.z, w: r.w }));
    if (pv.renderTurn.w < 0) {
      pv.renderTurn.x *= -1;
      pv.renderTurn.y *= -1;
      pv.renderTurn.z *= -1;
      pv.renderTurn.w *= -1;
    }
    if (vec3.len(pv.renderOffset) > MAX_SMOOTHED_CORRECTION_M) {
      vec3.set(pv.renderOffset, 0, 0, 0);
      quat.setIdentity(pv.renderTurn);
    }
  }

  /** The police are after the player but have lost sight of them. */
  public get policeSearching(): boolean {
    return this.police.searching;
  }

  /** The police have caught the player, who can do nothing until they are let go. */
  public get busted(): boolean {
    return this.bust.busted;
  }

  /** Seconds left before a cop beside the player catches them; null when none is about to. */
  public get bustLeftSec(): number | null {
    return this.bust.leftSec;
  }

  /** Whether the police may catch the player in free roam: only for a player alone. */
  public set bustAllowed(on: boolean) {
    this.bust.allowed = on && this.roamers.getChallenge()?.status !== 'active';
  }

  /** An online race or a time trial decides itself what follows its end: its streets and result stay. */
  public set eventEndHeld(on: boolean) {
    this.freeRoam.held = on;
  }

  public get anyPoliceChasing(): boolean {
    return this.police.anyChasing;
  }

  /** Advances the world by one fixed step of `dt` seconds. */
  public step(dt: number): SimulationStepEvents {
    this.elapsedTime += dt;
    const wasBusted = this.busted;
    this.vehiclePhysics.braked = wasBusted;
    const wasWrecked = this.vehicle.disabledTimer > 0;
    this.ecs.stepFixed(dt, this.elapsedTime);
    const events: SimulationStepEvents = { ...this.car.afterPhysics(dt), busted: this.busted && !wasBusted, released: this.bust.takeRelease(), repaired: wasWrecked && this.vehicle.disabledTimer <= 0 };
    if (events.released) this.releasePlayer();
    if (this.missions.takeEnteredStep()) this.setNextStep(this.missions.getCurrentMission());
    if (this.car.held) return events;

    const speedKmh = Math.round(Math.abs(this.vehicle.forwardSpeedMs) * 3.6);
    if (speedKmh > this.topSpeedKmh) this.topSpeedKmh = speedKmh;
    this.rewind.recordIfDue(this);
    if (!this.replayRecordingSuspended && !this.rewind.isRewinding) {
      this.recordReplayStep(dt);
    }
    return events;
  }

  /** After "Busted": the car is repaired and stands on a street nearby, and the police have gone back to work. */
  private releasePlayer(): void {
    this.police.standDown(this.police.tuning.bust.calmSec);
    const { x, y, z } = this.vehicle.position;
    const cars: { x: number; z: number }[] = [];
    for (const id of this.ecs.query(KinematicBodyComponent)) {
      if (this.ecs.getComponent(id, ActiveComponent)?.active !== false) cars.push(this.ecs.requireComponent(id, KinematicBodyComponent).body.position);
    }
    const spot = pickBustSpot(this.city.roadGraph, this.vehicle.position, cars, (px, py, pz) =>
      this.city.getSurfaceAt(px, pz, py + 0.5) !== 'water' && Math.abs(this.city.groundHeightAt(px, pz, py + 0.5) - py) < 0.6);
    // With no street in reach (off in the middle of nowhere), where they stand.
    if (spot) this.settleAtPose(spot.x, spot.z, spot.headingRad, spot.y + 0.5, true);
    else {
      const facing = quat.getForward(vec3.create(), this.vehicle.rotation);
      this.settleAtPose(x, z, Math.atan2(-facing.x, -facing.z), y, true);
    }
    // No rewinding out of it.
    this.rewind.clear();
    this.rewind.recordIfDue(this, true);
  }

  public beginRewind(): boolean {
    return this.rewind.beginRewind(this);
  }

  public stepRewind(dt: number, speedMultiplier = 2.5): boolean {
    this.slipstream.rest(this.ecs);
    return this.rewind.stepRewind(this, dt, speedMultiplier);
  }

  public resumeRewind(): void {
    this.rewind.resumeFromRewind(this);
    this.police.afterRewind(this.ecs);
  }

  /**
   * Drops and settles the player vehicle onto drivable ground at `(x, z)` in a
   * single step (for Fast Travel and staged live swaps).
   */
  public settleAtPose(x: number, z: number, yawRad: number, hintY?: number, repair = false): void {
    this.car.loadState({ sinkTimer: 0, sinkAt: { x: 0, y: 0, z: 0 } });
    if (repair) this.vehicle.repairAll();
    this.vehicle.settleToGroundHeight(x, z, yawRad, this.city.groundHeightAt, hintY);
    this.parked.startAfresh(this.ecs);
    this.showPlayerWhereItIs();
    this.prevReplayGear = null;
  }

  /** Draws the player's car at its vehicle's pose from now on, for a car put somewhere: a frame may come before the next step. */
  public showPlayerWhereItIs(): void {
    const tf = this.ecs.requireComponent(this.playerEntity, TransformComponent);
    vec3.copy(tf.position, this.vehicle.position);
    vec3.copy(tf.prevPosition, this.vehicle.position);
    quat.copy(tf.rotation, this.vehicle.rotation);
    quat.copy(tf.prevRotation, this.vehicle.rotation);
  }

  public resetVehicle(): void {
    this.car.teleport(this.missions.getCurrentMission().spawn);
    this.parked.startAfresh(this.ecs);
    this.showPlayerWhereItIs();
    this.prevReplayGear = null;
  }

  /** `setup`: a race as the player wants it; left out, the standard one. */
  public startMission(id: string, setup?: RaceSetup): MissionDefinition {
    return this.applyMissionStart(this.missions.startMissionById(id, this.vehicle.propsSmashed, setup));
  }

  /** Gives up the event being driven, or puts its result away: free roam from where the car is. */
  public leaveEvent(): void {
    this.missions.enterFreeRoam();
  }

  public restartMission(): MissionDefinition {
    return this.applyMissionStart(this.missions.retry(this.vehicle.propsSmashed));
  }

  public cycleMission(): MissionDefinition {
    return this.applyMissionStart(this.missions.cycleMission(this.vehicle.propsSmashed));
  }

  public setStickShiftMode(on: boolean): void {
    this.stickShiftMode = on;
    if (on) {
      this.vehicle.transmissionMode = 'manual';
      if (this.vehicle.manualGear === 0) this.vehicle.manualGear = 1;
    } else {
      this.vehicle.transmissionMode = 'auto';
    }
  }

  private applyMissionStart(m: MissionDefinition): MissionDefinition {
    this.bust.clear();
    this.recovery.comeFromAround(0);
    this.police.standDown(0);
    // Things already smashed never count twice: whoever has to smash some finds them whole.
    if (stepOf(m)?.scene.freshProps || m.smallGoals?.some((g) => g.type === 'smash')) this.resetArenaProps();
    this.city.setCircuitMode(closesStreets(m));
    layCones(this.city, m, this.missions.laterSteps);
    if (noTraffic(m)) for (const id of this.ecs.query(TrafficBrainComponent, ActiveComponent)) this.ecs.requireComponent(id, ActiveComponent).active = false;
    this.car.teleport(m.spawn);
    this.parked.startAfresh(this.ecs);
    this.showPlayerWhereItIs();
    this.vehicle.cleanShifts = 0;
    this.vehicle.overRevEvents = 0;
    if (this.stickShiftMode) {
      this.vehicle.transmissionMode = 'manual';
      this.vehicle.manualGear = 1;
    }
    this.resetRivalsForMission();
    this.resetTailTargets(m);
    this.setUpEscape(m);
    this.rewind.clear();
    this.rewind.recordIfDue(this, true);
    this.restartReplaySession();
    this.rivals.prepare(this.city, this.missions);
    return m;
  }

  /**
   * The scene of a step the player drove straight on into: the car goes on as it
   * is, a chase too, and nothing breakable is put back before their eyes.
   */
  private setNextStep(m: MissionDefinition): void {
    this.bust.clear();
    if (m.hasRivals) this.resetRivalsForMission();
    this.resetTailTargets(m);
    const escape = goalOf(m, 'lose-police');
    this.police.escape = escape ? { copCount: this.escapeCops(escape.cops), started: false, toldSec: this.police.tuning.escape.onRoad.toldSec } : null;
    this.recovery.comeFromAround(escape ? this.police.escape!.copCount : 0);
    // A finished step is behind them: no rewinding into it.
    this.rewind.clear();
    this.rewind.recordIfDue(this, true);
    this.restartReplaySession();
    this.rivals.prepare(this.city, this.missions);
  }

  private escapeCops(wanted = DEFAULT_ESCAPE_COPS): number {
    return Math.min(this.ecs.query(PoliceBrainComponent, RouteFollowerComponent, KinematicBodyComponent, SteeringComponent).length, wanted);
  }

  /** Starts a fresh bit-packed race replay session anchored to the active player + nearby AI cars. */
  public restartReplaySession(): void {
    const m = this.missions.getCurrentMission();
    const roster: ReplayCarRosterEntry[] = [];
    this.replaySlotEntities.length = 0;
    this.replayEntityToSlot.clear();

    const playerSpec = getVehicleArchetype(this.vehicle.config.archetypeId);
    roster.push({
      slot: 0,
      vehicleId: playerSpec.id,
      name: playerSpec.name,
      color: [...playerSpec.primaryColor],
      role: 'player',
    });
    this.replaySlotEntities.push(this.playerEntity);
    this.replayEntityToSlot.set(this.playerEntity, 0);

    const addEntitySlot = (
      eid: EntityId,
      vehicleId: string,
      name: string,
      color: [number, number, number],
      role: ReplayCarRosterEntry['role'],
    ): void => {
      if (roster.length >= MAX_REPLAY_CARS || this.replayEntityToSlot.has(eid)) return;
      const slot = roster.length;
      roster.push({ slot, vehicleId, name, color, role });
      this.replaySlotEntities.push(eid);
      this.replayEntityToSlot.set(eid, slot);
    };

    const rivals = this.ecs.query(RivalBrainComponent, KinematicBodyComponent);
    for (let i = 0; i < rivals.length && roster.length < MAX_REPLAY_CARS; i++) {
      const id = rivals[i];
      const r = this.ecs.requireComponent(id, RivalBrainComponent);
      if (!r.racesIn(m.carClass, m.setup?.opponents)) continue;
      const kin = this.ecs.requireComponent(id, KinematicBodyComponent);
      const vId = kin.vehicle?.config.archetypeId ?? 'kestrel_gt';
      const spec = findVehicleSpec(vId) ?? playerSpec;
      addEntitySlot(id, vId, r.name, [...spec.primaryColor], 'rival');
    }

    const tails = this.ecs.query(TailTargetComponent, KinematicBodyComponent);
    for (let i = 0; i < tails.length && roster.length < MAX_REPLAY_CARS; i++) {
      const id = tails[i];
      if (this.ecs.getComponent(id, ActiveComponent)?.active === false) continue;
      const kin = this.ecs.requireComponent(id, KinematicBodyComponent);
      const vId = kin.vehicle?.config.archetypeId ?? 'kestrel_gt';
      const spec = findVehicleSpec(vId) ?? playerSpec;
      addEntitySlot(id, vId, 'Target', [...spec.primaryColor], 'rival');
    }

    const roamers = this.ecs.query(RoamerBrainComponent, KinematicBodyComponent);
    for (let i = 0; i < roamers.length && roster.length < MAX_REPLAY_CARS; i++) {
      const id = roamers[i];
      const rb = this.ecs.requireComponent(id, RoamerBrainComponent);
      const spec = findVehicleSpec(rb.specId) ?? playerSpec;
      addEntitySlot(id, rb.specId, rb.name, [...spec.primaryColor], 'roamer');
    }

    const police = this.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
    for (let i = 0; i < police.length && roster.length < MAX_REPLAY_CARS; i++) {
      const id = police[i];
      const kin = this.ecs.requireComponent(id, KinematicBodyComponent);
      const vId = kin.vehicle?.config.archetypeId ?? 'police_cruiser';
      addEntitySlot(id, vId, `Unit ${i + 1}`, [0.16, 0.24, 0.44], 'police');
    }

    const traffic = this.ecs.query(TrafficBrainComponent, KinematicBodyComponent);
    for (let i = 0; i < traffic.length && roster.length < MAX_REPLAY_CARS; i++) {
      const id = traffic[i];
      // Those have a list of their own.
      if (this.ecs.hasComponent(id, ParkedCarComponent)) continue;
      const tb = this.ecs.requireComponent(id, TrafficBrainComponent);
      const spec = findVehicleSpec(tb.archetypeId);
      addEntitySlot(
        id,
        tb.archetypeId,
        spec?.name ?? 'Traffic',
        [tb.paintTint[0], tb.paintTint[1], tb.paintTint[2]],
        'traffic',
      );
    }

    this.replayWrecks.clear();
    this.prevReplayGear = null;
    this.prevReplayThrottle = 0;
    this.prevReplayDrifting = false;
    this.replayCollisionCooldown = 0;
    this.replaySparkCooldown = 0;
    this.replaySmokeCooldown = 0;
    this.replayBackfireCooldown = 0;

    this.raceReplay.startSession(this.levelId, m.id, this.elapsedTime, roster);
    if (this.raceReplay.shouldCapture(this.elapsedTime, true)) {
      this.captureReplayFrame();
    }
  }

  private recordReplayStep(dt: number): void {
    this.replayCollisionCooldown = Math.max(0, this.replayCollisionCooldown - dt);
    this.replaySparkCooldown = Math.max(0, this.replaySparkCooldown - dt);
    this.replaySmokeCooldown = Math.max(0, this.replaySmokeCooldown - dt);
    this.replayBackfireCooldown = Math.max(0, this.replayBackfireCooldown - dt);

    // Attach newly spawned roamers dynamically while open replay slots remain.
    if (this.replaySlotEntities.length < MAX_REPLAY_CARS) {
      const roamers = this.ecs.query(RoamerBrainComponent, KinematicBodyComponent);
      for (let i = 0; i < roamers.length && this.replaySlotEntities.length < MAX_REPLAY_CARS; i++) {
        const id = roamers[i];
        if (this.replayEntityToSlot.has(id)) continue;
        if (this.ecs.getComponent(id, ActiveComponent)?.active === false) continue;
        const rb = this.ecs.requireComponent(id, RoamerBrainComponent);
        const spec = findVehicleSpec(rb.specId);
        const slot = this.raceReplay.addRosterCar({
          vehicleId: rb.specId,
          name: rb.name,
          color: spec ? [...spec.primaryColor] : [0.75, 0.78, 0.85],
          role: 'roamer',
        });
        if (slot >= 0) {
          this.replaySlotEntities.push(id);
          this.replayEntityToSlot.set(id, slot);
        }
      }
    }

    const v = this.vehicle;
    const inp = this.input.inputs;
    this.raceReplay.recordInputStep(inp, v.transmissionMode === 'manual', v.manualGear);

    const speedMs = Math.abs(v.forwardSpeedMs);
    const speedKmh = Math.round(speedMs * 3.6);
    const maxKmh = Math.max(10, Math.round(v.config.topSpeedMs * 3.6));

    // Gear shift + exhaust backfire detection.
    let curGear = 0;
    if (v.transmissionMode === 'manual') {
      curGear = v.manualGear;
    } else if (v.forwardSpeedMs < -0.6) {
      curGear = -1;
    } else if (speedKmh <= 1) {
      curGear = 0;
    } else {
      const thresholds = [0, maxKmh * 0.2, maxKmh * 0.4, maxKmh * 0.62, maxKmh * 0.84, maxKmh];
      curGear = 1;
      for (let i = 1; i < thresholds.length; i++) {
        if (speedKmh >= thresholds[i]) curGear = Math.min(5, i + 1);
      }
    }
    if (this.prevReplayGear !== null && curGear !== this.prevReplayGear) {
      const upshift = curGear > this.prevReplayGear;
      this.raceReplay.recordEvent(
        this.elapsedTime,
        'gearShift',
        0,
        v.position.x,
        v.position.y,
        v.position.z,
        upshift ? 1.0 : 0.65,
        curGear,
      );
      if (upshift && curGear >= 2 && speedMs > v.config.topSpeedMs * 0.35 && this.replayBackfireCooldown <= 0) {
        this.raceReplay.recordEvent(
          this.elapsedTime,
          'exhaustBackfire',
          0,
          v.position.x,
          v.position.y,
          v.position.z,
          1.0,
          curGear,
        );
        this.replayBackfireCooldown = 0.28;
      }
    }
    if (
      this.prevReplayThrottle > 0.65 &&
      inp.throttle < 0.18 &&
      speedMs > v.config.topSpeedMs * 0.42 &&
      this.replayBackfireCooldown <= 0
    ) {
      this.raceReplay.recordEvent(
        this.elapsedTime,
        'exhaustBackfire',
        0,
        v.position.x,
        v.position.y,
        v.position.z,
        0.9,
        curGear,
      );
      this.replayBackfireCooldown = 0.35;
    }
    this.prevReplayGear = curGear;
    this.prevReplayThrottle = inp.throttle;

    // Collisions & guardrail sparks.
    const impX = v.lastImpactPoint.x || v.position.x;
    const impY = v.lastImpactPoint.y || v.position.y;
    const impZ = v.lastImpactPoint.z || v.position.z;
    if (v.lastImpactDeltaV > 3.5 && this.replayCollisionCooldown <= 0) {
      this.raceReplay.recordEvent(
        this.elapsedTime,
        'collision',
        0,
        impX,
        impY,
        impZ,
        clamp(v.lastImpactDeltaV / 18, 0.25, 1.8),
        0,
      );
      this.replayCollisionCooldown = 0.16;
    }
    if (
      ((v.lastWallMaterial !== null && v.lastScrapeIntensity > 0.12) || v.lastImpactDeltaV > 6.5) &&
      this.replaySparkCooldown <= 0
    ) {
      this.raceReplay.recordEvent(
        this.elapsedTime,
        'sparks',
        0,
        impX,
        impY,
        impZ,
        clamp(Math.max(v.lastScrapeIntensity, v.lastImpactDeltaV / 16), 0.3, 1.5),
        0,
      );
      this.replaySparkCooldown = 0.14;
    }

    // Tire smoke bursts on drift entry / heavy wheel slip.
    let heavySlip = v.isDrifting;
    for (let w = 0; w < 4 && !heavySlip; w++) {
      const wh = v.wheels[w];
      if (wh.grounded && (Math.abs(wh.slipRatio) > 0.34 || Math.abs(wh.slipAngleRad) > 0.3)) {
        heavySlip = true;
      }
    }
    if (heavySlip && speedMs > 5.5 && (!this.prevReplayDrifting || this.replaySmokeCooldown <= 0)) {
      this.raceReplay.recordEvent(
        this.elapsedTime,
        'tireSmokeBurst',
        0,
        v.position.x,
        v.position.y,
        v.position.z,
        clamp(speedMs / 35, 0.5, 1.4),
        0,
      );
      this.replaySmokeCooldown = 0.42;
    }
    this.prevReplayDrifting = heavySlip;

    // Detachable kit part pop-offs.
    if (v.lastPartDetachments.length > 0) {
      for (let i = 0; i < v.lastPartDetachments.length; i++) {
        const part = v.lastPartDetachments[i];
        const variant = part === 'frontBumper' ? 0 : part === 'rearBumper' ? 1 : part === 'spoiler' ? 2 : 3;
        this.raceReplay.recordEvent(
          this.elapsedTime,
          'partDetach',
          0,
          v.position.x,
          v.position.y,
          v.position.z,
          1.2,
          variant,
        );
      }
    }

    this.recordReplayWrecks();

    // AI car collisions within tracked replay slots.
    const agentCrashes = this.ecs.events.read(AgentCrashEvent);
    for (let i = 0; i < agentCrashes.length; i++) {
      const c = agentCrashes[i];
      if (c.impactSpeed < 4.5) continue;
      let bestSlot = -1;
      let bestDistSq = 64; // within 8m of collision midpoint
      for (let s = 1; s < this.replaySlotEntities.length; s++) {
        const eid = this.replaySlotEntities[s];
        if (eid === null || !this.ecs.hasEntity(eid)) continue;
        const kin = this.ecs.getComponent(eid, KinematicBodyComponent);
        if (!kin) continue;
        const dx = kin.body.position.x - c.x;
        const dz = kin.body.position.z - c.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestSlot = s;
        }
      }
      if (bestSlot >= 0) {
        this.raceReplay.recordEvent(
          this.elapsedTime,
          'collision',
          bestSlot,
          c.x,
          c.y,
          c.z,
          clamp(c.impactSpeed / 22, 0.25, 1.4),
          0,
        );
      }
    }

    if (this.raceReplay.shouldCapture(this.elapsedTime)) {
      this.captureReplayFrame();
    }
  }

  /** Notes when a police car becomes a wreck, and when it is whole again. */
  private recordReplayWrecks(): void {
    this.replaySlotEntities.forEach((eid, slot) => {
      if (eid === null || !this.ecs.hasEntity(eid)) return;
      const wrecked = slot === 0 ? this.vehicle.disabledTimer > 0 : (this.ecs.getComponent(eid, PoliceBrainComponent)?.wrecked ?? false);
      if (wrecked === this.replayWrecks.has(slot)) return;
      if (wrecked) this.replayWrecks.add(slot);
      else this.replayWrecks.delete(slot);
      const { x, y, z } = slot === 0 ? this.vehicle.position : this.ecs.requireComponent(eid, KinematicBodyComponent).body.position;
      this.raceReplay.recordEvent(this.elapsedTime, wrecked ? 'wrecked' : 'repaired', slot, x, y, z);
    });
  }

  private captureReplayFrame(): void {
    this.raceReplay.recordSignals(this.elapsedTime, this.crossingPlans);
    for (const id of this.ecs.query(HelicopterComponent)) this.raceReplay.recordHelicopter(this.elapsedTime, this.ecs.requireComponent(id, HelicopterComponent));
    let parked = 0;
    for (const id of this.ecs.query(ParkedCarComponent, KinematicBodyComponent)) {
      this.raceReplay.recordParkedCar(this.elapsedTime, parked++, this.ecs.requireComponent(id, KinematicBodyComponent).body, this.ecs.getComponent(id, ActiveComponent)?.active !== false, !this.ecs.requireComponent(id, ParkedCarComponent).empty);
    }
    this.replaySamplesActive.length = 0;
    const inp = this.input.inputs;
    const v = this.vehicle;
    const playerBraking =
      (inp.brake > 0.05 && v.forwardSpeedMs >= -0.4) || inp.handbrake || v.forwardSpeedMs < -0.5;

    for (let i = 0; i < this.replaySlotEntities.length; i++) {
      const eid = this.replaySlotEntities[i];
      if (eid === null) continue;
      const sample = this.replaySamplesScratch[i];
      sample.slot = i;

      if (i === 0) {
        sample.x = v.position.x;
        sample.y = v.position.y;
        sample.z = v.position.z;
        sample.qx = v.rotation.x;
        sample.qy = v.rotation.y;
        sample.qz = v.rotation.z;
        sample.qw = v.rotation.w;
        sample.vx = v.velocity.x;
        sample.vy = v.velocity.y;
        sample.vz = v.velocity.z;
        sample.avx = v.angularVelocity.x;
        sample.avy = v.angularVelocity.y;
        sample.avz = v.angularVelocity.z;
        sample.steerRad = (v.wheels[0].steerAngle + v.wheels[1].steerAngle) * 0.5;
        sample.wheelSpinRad = v.wheels[2].spinAngle;
        sample.suspension[0] = v.wheels[0].suspensionCompression;
        sample.suspension[1] = v.wheels[1].suspensionCompression;
        sample.suspension[2] = v.wheels[2].suspensionCompression;
        sample.suspension[3] = v.wheels[3].suspensionCompression;
        sample.deformLevels[0] = v.deformLevels[0];
        sample.deformLevels[1] = v.deformLevels[1];
        sample.deformLevels[2] = v.deformLevels[2];
        sample.deformLevels[3] = v.deformLevels[3];
        sample.braking = playerBraking;
        sample.drifting = v.isDrifting;
        sample.airborne = v.groundedCount === 0;
        sample.detachedFrontBumper = v.detachedParts.frontBumper;
        sample.detachedRearBumper = v.detachedParts.rearBumper;
        sample.detachedSpoiler = v.detachedParts.spoiler;
        sample.detachedHood = v.detachedParts.hood;
        sample.headlightsOn = this.replayHeadlightsOn;
        this.replaySamplesActive.push(sample);
        continue;
      }

      if (this.ecs.getComponent(eid, ActiveComponent)?.active === false) continue;
      const kin = this.ecs.getComponent(eid, KinematicBodyComponent);
      if (!kin) continue;
      const cop = this.ecs.getComponent(eid, PoliceBrainComponent);
      sample.beaconOn = cop !== undefined && beaconFlashes(cop);

      if (kin.vehicle) {
        const kv = kin.vehicle;
        sample.x = kv.position.x;
        sample.y = kv.position.y;
        sample.z = kv.position.z;
        sample.qx = kv.rotation.x;
        sample.qy = kv.rotation.y;
        sample.qz = kv.rotation.z;
        sample.qw = kv.rotation.w;
        sample.vx = kv.velocity.x;
        sample.vy = kv.velocity.y;
        sample.vz = kv.velocity.z;
        sample.avx = kv.angularVelocity.x;
        sample.avy = kv.angularVelocity.y;
        sample.avz = kv.angularVelocity.z;
        sample.steerRad = (kv.wheels[0].steerAngle + kv.wheels[1].steerAngle) * 0.5;
        sample.wheelSpinRad = kv.wheels[2].spinAngle;
        sample.suspension[0] = kv.wheels[0].suspensionCompression;
        sample.suspension[1] = kv.wheels[1].suspensionCompression;
        sample.suspension[2] = kv.wheels[2].suspensionCompression;
        sample.suspension[3] = kv.wheels[3].suspensionCompression;
        sample.deformLevels[0] = kv.deformLevels[0];
        sample.deformLevels[1] = kv.deformLevels[1];
        sample.deformLevels[2] = kv.deformLevels[2];
        sample.deformLevels[3] = kv.deformLevels[3];
        sample.braking = kv.forwardSpeedMs < -0.4;
        sample.drifting = kv.isDrifting;
        sample.airborne = kv.groundedCount === 0;
        sample.detachedFrontBumper = kv.detachedParts.frontBumper;
        sample.detachedRearBumper = kv.detachedParts.rearBumper;
        sample.detachedSpoiler = kv.detachedParts.spoiler;
        sample.detachedHood = kv.detachedParts.hood;
        sample.headlightsOn = this.replayHeadlightsOn;
      } else {
        const b = kin.body;
        quat.fromAxisAngle(this.replayQuatScratch, this.replayUpAxis, b.headingRad);
        sample.x = b.position.x;
        sample.y = b.position.y;
        sample.z = b.position.z;
        sample.qx = this.replayQuatScratch.x;
        sample.qy = this.replayQuatScratch.y;
        sample.qz = this.replayQuatScratch.z;
        sample.qw = this.replayQuatScratch.w;
        sample.vx = b.velocity.x;
        sample.vy = b.velocity.y;
        sample.vz = b.velocity.z;
        sample.avx = 0;
        sample.avy = 0;
        sample.avz = 0;
        const speed = Math.hypot(b.velocity.x, b.velocity.z);
        sample.steerRad = 0;
        sample.wheelSpinRad = (this.elapsedTime * speed) / 0.36;
        sample.suspension[0] = 0.35;
        sample.suspension[1] = 0.35;
        sample.suspension[2] = 0.35;
        sample.suspension[3] = 0.35;
        sample.deformLevels[0] = 0;
        sample.deformLevels[1] = 0;
        sample.deformLevels[2] = 0;
        sample.deformLevels[3] = 0;
        sample.braking = speed < 0.6;
        sample.drifting = false;
        sample.airborne = false;
        sample.detachedFrontBumper = false;
        sample.detachedRearBumper = false;
        sample.detachedSpoiler = false;
        sample.detachedHood = false;
        sample.headlightsOn = this.replayHeadlightsOn;
      }
      this.replaySamplesActive.push(sample);
    }

    if (this.replaySamplesActive.length > 0) {
      this.raceReplay.captureKeyFrame(this.elapsedTime, this.replaySamplesActive);
    }
  }

  /** Puts the tail mission's car on its start, ready to drive its stops. */
  private resetTailTargets(m: MissionDefinition): void {
    const targets = this.ecs.query(TailTargetComponent, KinematicBodyComponent);
    for (let i = 0; i < targets.length; i++) {
      const t = this.ecs.requireComponent(targets[i], TailTargetComponent);
      t.reset();
      const mine = t.runKey === runKey(m) && m.tail !== undefined;
      this.ecs.requireComponent(targets[i], ActiveComponent).active = mine;
      if (!mine || !m.tail) continue;
      const body = this.ecs.requireComponent(targets[i], KinematicBodyComponent).body;
      body.stunTimer = 0;
      vec3.set(body.velocity, 0, 0, 0);
      vec3.set(body.position, m.tail.start.x, body.rideHeight ?? 0.65, m.tail.start.z);
      body.headingRad = m.tail.start.yawRad;
    }
  }

  /**
   * An escape mission parks its cops behind the start line, lights on, and
   * sends them after the player the moment the mission runs. Any other
   * mission calls off every chase.
   */
  private setUpEscape(m: MissionDefinition): void {
    const cops = this.ecs.query(PoliceBrainComponent, RouteFollowerComponent, KinematicBodyComponent, SteeringComponent);
    for (let i = 0; i < cops.length; i++) {
      const p = this.ecs.requireComponent(cops[i], PoliceBrainComponent);
      this.police.control.release(this.ecs, cops[i], 'event');
      p.heatTimer = 0;
      p.searchTimer = 0;
      p.offRoute = true;
      p.route.length = 0;
      if (p.wrecked) {
        p.wrecked = false;
        this.ecs.requireComponent(cops[i], KinematicBodyComponent).vehicle?.repairAll();
      }
    }
    this.police.roadblock = null;
    this.city.roadBarriers.clear();
    const escape = goalOf(m, 'lose-police');
    if (!escape) {
      this.police.escape = null;
      return;
    }
    const copCount = this.escapeCops(escape.cops);
    this.police.escape = { copCount, started: false, toldSec: 0 };
    const fwdX = -Math.sin(m.spawn.yawRad);
    const fwdZ = -Math.cos(m.spawn.yawRad);
    const rightX = Math.cos(m.spawn.yawRad);
    const rightZ = -Math.sin(m.spawn.yawRad);
    for (let i = 0; i < copCount; i++) {
      const body = this.ecs.requireComponent(cops[i], KinematicBodyComponent).body;
      const side = (i % 2 === 0 ? -1 : 1) * 3.6;
      const back = 16 + Math.floor(i / 2) * 8;
      body.stunTimer = 0;
      vec3.set(body.velocity, 0, 0, 0);
      vec3.set(body.position, m.spawn.x + rightX * side - fwdX * back, body.rideHeight ?? 0.65, m.spawn.z + rightZ * side - fwdZ * back);
      body.headingRad = m.spawn.yawRad;
      // Patrol picks up from the nearest junction once the chase is over.
      const route = this.ecs.requireComponent(cops[i], RouteFollowerComponent);
      const node = nearestRoadNode(this.city.roadGraph, body.position.x, body.position.z);
      if (node >= 0) {
        route.currentNodeId = node;
        route.targetNodeId = node;
        route.nextNodeId = -1;
      }
    }
  }

  public resetArenaProps(): void {
    this.city.resetProps();
    this.vehicle.propsSmashed = 0;
    this.missions.rebaseSmashCount(0);
  }

  public setDifficulty(diff: DifficultyTier): void {
    this.missions.difficulty = diff;
    this.police.difficulty = diff;
    this.rivals.difficulty = diff;
    this.roamers.difficulty = diff;
    this.traffic.difficulty = diff;
    this.slipstream.difficulty = diff;
    this.vehicle.difficultyDamageScale = difficultyLevel(diff).damageFactor;
  }

  /** Lines the rivals up on the grid behind the current mission's start. */
  public resetRivalsForMission(): void {
    const m = this.missions.getCurrentMission();
    const rivals = this.ecs.query(RivalBrainComponent, KinematicBodyComponent);
    const fwdX = -Math.sin(m.spawn.yawRad);
    const fwdZ = -Math.cos(m.spawn.yawRad);
    const rightX = Math.cos(m.spawn.yawRad);
    const rightZ = -Math.sin(m.spawn.yawRad);

    const packLanes = [-0.36, 0.36, -0.65, 0.65, 0] as const;
    let slot = 0;
    for (let i = 0; i < rivals.length; i++) {
      const r = this.ecs.requireComponent(rivals[i], RivalBrainComponent);
      // In free roam nobody waits on the grid.
      if (m === this.missions.freeRoam) this.ecs.requireComponent(rivals[i], ActiveComponent).active = false;
      if (!r.racesIn(m.carClass, m.setup?.opponents)) continue;
      const kin = this.ecs.requireComponent(rivals[i], KinematicBodyComponent);
      const { body } = kin;
      resetGateProgress(r);
      r.laneSlotFraction = packLanes[slot % packLanes.length];
      r.clearRoute();
      kin.reverseSec = kin.wedgedSec = 0;
      body.stunTimer = 0;
      vec3.set(body.velocity, 0, 0, 0);
      const side = (slot % 2 === 0 ? -1 : 1) * 3.8;
      const back = (Math.floor(slot / 2) + 1) * 6.5;
      r.currentLateralOffsetM = side;
      slot++;
      vec3.set(body.position, m.spawn.x + rightX * side - fwdX * back, 0.65, m.spawn.z + rightZ * side - fwdZ * back);
      body.headingRad = m.spawn.yawRad;
    }
  }
}

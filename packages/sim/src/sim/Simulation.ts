import type { ContentCatalog, Level, Theme } from '@metro/content';
import { ECSWorld, EntityId } from '@metro/shared';
import { PedestrianAISystem, PolicePursuitSystem, RivalRaceSystem, TailTargetSystem, TrafficAISystem } from '../ecs/aiSystems';
import {
  AgentLocomotionSystem,
  AgentPlayerCollisionSystem,
  AgentStaticCollisionSystem,
  AgentTrafficCollisionSystem,
} from '../ecs/agentSystems';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
  TailTargetComponent,
  TransformComponent,
  VehicleInputComponent,
} from '../ecs/components';
import { CityResource, MissionResource } from '../ecs/resources';
import { MissionSystem, PropSimulationSystem, VehiclePhysicsSystem } from '../ecs/simSystems';
import type { DriveInputs } from '../engine/input/types';
import { quat, Quat, vec3, Vec3 } from '../engine/math';
import { RaycastVehicle } from '../engine/physics';
import { bakeLevel } from '../game/cityBake';
import { CitySim, createCitySim } from '../game/citySim';
import { resolvePopulation, ResolvedPopulation } from '../game/content/population';
import { DEFAULT_ESCAPE_COPS, DifficultyTier, MissionDefinition, MissionManager, missionsFromLevel } from '../game/missions';
import { nearestRoadNode } from '../game/roadRoute';
import { AgentDresser, EntityFactory } from '../game/prefabs';
import { getVehicleArchetype, VehicleArchetypeId } from '../game/vehicles';
import { CarPose, PlayerCar } from './playerCar';

/** A correction moving the car further than this is shown as the jump it is. */
const MAX_SMOOTHED_CORRECTION_M = 6;

export interface SimulationOptions {
  level: Level;
  catalog: ContentCatalog;
  /** Picks the pedestrians' shirt colours; the level's own theme by default. Nothing else in the sim depends on it. */
  theme?: Theme;
  vehicleId: VehicleArchetypeId;
  /**
   * Gives the AI entities their looks, made for the resolved population. The
   * client passes it so its entities can be drawn; a headless sim leaves it out.
   */
  dresser?: (population: ResolvedPopulation) => AgentDresser;
}

/** What happened in a step that presentation (sound, particles, camera) may want to show. */
export interface SimulationStepEvents {
  /** The player's car went into the river this step. */
  splashed: boolean;
  /** The player's car was put back on the bank this step. */
  backOnBank: boolean;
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
  public readonly police: PolicePursuitSystem;
  public readonly rivals: RivalRaceSystem;
  public readonly pedestrians: PedestrianAISystem;

  /** Seconds simulated so far. */
  public elapsedTime = 0;
  public topSpeedKmh = 0;

  /** The player's car with its grid hold and river rules (shared with the server's sim). */
  public readonly car: PlayerCar;
  private readonly input: VehicleInputComponent;
  private readonly agentPlayerCollisions = new AgentPlayerCollisionSystem();
  private readonly vehiclePhysics = new VehiclePhysicsSystem();

  constructor(options: SimulationOptions) {
    const { level, catalog } = options;
    this.city = createCitySim(bakeLevel(level, catalog));
    this.missions = new MissionManager(missionsFromLevel(level));
    const first = this.missions.getCurrentMission();
    this.city.setCircuitMode(first.kind === 'circuit');

    this.vehicle = new RaycastVehicle(first.spawn.x, first.spawn.y, first.spawn.z, first.spawn.yawRad);
    this.vehicle.applyArchetype(getVehicleArchetype(options.vehicleId));
    this.car = new PlayerCar(this.vehicle, this.city);

    this.ecs
      .setResource(CityResource, new CityResource(this.city))
      .setResource(MissionResource, new MissionResource(this.missions));

    // The player's car.
    this.playerEntity = this.ecs.createEntity();
    const tf = new TransformComponent();
    vec3.copy(tf.position, this.vehicle.position);
    vec3.copy(tf.prevPosition, this.vehicle.position);
    this.input = new VehicleInputComponent();
    this.ecs
      .addComponent(this.playerEntity, TransformComponent, tf)
      .addComponent(this.playerEntity, VehicleInputComponent, this.input)
      .addComponent(this.playerEntity, PlayerVehicleComponent, new PlayerVehicleComponent(this.vehicle));

    // AI traffic, police, rivals and pedestrians.
    this.population = resolvePopulation(level, catalog, options.theme);
    new EntityFactory(this.ecs, options.dresser?.(this.population) ?? null, this.population).spawnAll(this.city.roadGraph);

    this.traffic = new TrafficAISystem();
    this.police = new PolicePursuitSystem();
    this.rivals = new RivalRaceSystem();
    this.pedestrians = new PedestrianAISystem();
    this.ecs
      .addFixedSystem(this.vehiclePhysics)
      .addFixedSystem(new PropSimulationSystem())
      .addFixedSystem(this.traffic)
      .addFixedSystem(this.police)
      .addFixedSystem(this.rivals)
      .addFixedSystem(new TailTargetSystem())
      .addFixedSystem(this.pedestrians)
      .addFixedSystem(new AgentLocomotionSystem())
      .addFixedSystem(new AgentTrafficCollisionSystem())
      .addFixedSystem(new AgentStaticCollisionSystem())
      .addFixedSystem(this.agentPlayerCollisions)
      .addFixedSystem(new MissionSystem());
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
   * here would only be undone by its next correction.
   */
  public get agentCollisions(): boolean {
    return this.agentPlayerCollisions.enabled;
  }

  public set agentCollisions(on: boolean) {
    this.agentPlayerCollisions.enabled = on;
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

  public get anyPoliceChasing(): boolean {
    return this.police.anyChasing;
  }

  /** Advances the world by one fixed step of `dt` seconds. */
  public step(dt: number): SimulationStepEvents {
    this.elapsedTime += dt;
    this.ecs.stepFixed(dt, this.elapsedTime);
    const events: SimulationStepEvents = this.car.afterPhysics(dt);
    if (this.car.held) return events;

    const speedKmh = Math.round(Math.abs(this.vehicle.forwardSpeedMs) * 3.6);
    if (speedKmh > this.topSpeedKmh) this.topSpeedKmh = speedKmh;
    return events;
  }

  public resetVehicle(): void {
    this.car.teleport(this.missions.getCurrentMission().spawn);
  }

  public startMission(id: string): MissionDefinition {
    return this.applyMissionStart(this.missions.startMissionById(id, this.vehicle.propsSmashed));
  }

  public restartMission(): MissionDefinition {
    return this.applyMissionStart(this.missions.restartCurrentMission(this.vehicle.propsSmashed));
  }

  public cycleMission(): MissionDefinition {
    return this.applyMissionStart(this.missions.cycleMission(this.vehicle.propsSmashed));
  }

  private applyMissionStart(m: MissionDefinition): MissionDefinition {
    // Rampage needs a fresh set of props: already-smashed props never count twice.
    if (m.kind === 'rampage') this.resetArenaProps();
    this.city.setCircuitMode(m.kind === 'circuit');
    this.car.teleport(m.spawn);
    this.resetRivalsForMission();
    this.resetTailTargets(m);
    this.setUpEscape(m);
    return m;
  }

  /** Puts the tail mission's car on its start, ready to drive its stops. */
  private resetTailTargets(m: MissionDefinition): void {
    const targets = this.ecs.query(TailTargetComponent, KinematicBodyComponent);
    for (let i = 0; i < targets.length; i++) {
      const t = this.ecs.requireComponent(targets[i], TailTargetComponent);
      t.reset();
      const mine = t.missionId === m.id && m.tail !== undefined;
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
      p.chasing = false;
      p.heatTimer = 0;
      p.roadblock = false;
      p.route.length = 0;
    }
    this.police.roadblock = null;
    if (m.kind !== 'escape') {
      this.police.escape = null;
      return;
    }
    const copCount = Math.min(cops.length, m.copCount ?? DEFAULT_ESCAPE_COPS);
    this.police.escape = { copCount, started: false };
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
    this.vehicle.difficultyDamageScale = diff === 'amateur' ? 0.65 : 1.35;
  }

  /** Lines the rivals up on the grid behind the current mission's start. */
  public resetRivalsForMission(): void {
    const m = this.missions.getCurrentMission();
    const rivals = this.ecs.query(RivalBrainComponent, KinematicBodyComponent);
    const fwdX = -Math.sin(m.spawn.yawRad);
    const fwdZ = -Math.cos(m.spawn.yawRad);
    const rightX = Math.cos(m.spawn.yawRad);
    const rightZ = -Math.sin(m.spawn.yawRad);

    let slot = 0;
    for (let i = 0; i < rivals.length; i++) {
      const r = this.ecs.requireComponent(rivals[i], RivalBrainComponent);
      if (!r.racesIn(m.carClass)) continue;
      const body = this.ecs.requireComponent(rivals[i], KinematicBodyComponent).body;
      r.checkpointIndex = 0;
      r.lap = 1;
      r.finished = false;
      r.clearRoute();
      body.stunTimer = 0;
      vec3.set(body.velocity, 0, 0, 0);
      const side = (slot % 2 === 0 ? -1 : 1) * 3.8;
      const back = (Math.floor(slot / 2) + 1) * 6.5;
      slot++;
      vec3.set(body.position, m.spawn.x + rightX * side - fwdX * back, 0.65, m.spawn.z + rightZ * side - fwdZ * back);
      body.headingRad = m.spawn.yawRad;
    }
  }
}

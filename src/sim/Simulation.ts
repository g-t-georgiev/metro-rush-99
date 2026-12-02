import type { ContentCatalog, Level, Theme } from '@metro/content';
import { ECSWorld, EntityId } from '@metro/shared';
import { PedestrianAISystem, PolicePursuitSystem, RivalRaceSystem, TrafficAISystem } from '../ecs/aiSystems';
import {
  AgentLocomotionSystem,
  AgentPlayerCollisionSystem,
  AgentStaticCollisionSystem,
  AgentTrafficCollisionSystem,
} from '../ecs/agentSystems';
import {
  KinematicBodyComponent,
  PlayerVehicleComponent,
  RivalBrainComponent,
  TransformComponent,
  VehicleInputComponent,
} from '../ecs/components';
import { CityResource, MissionResource } from '../ecs/resources';
import { MissionSystem, PropSimulationSystem, VehiclePhysicsSystem } from '../ecs/simSystems';
import type { DriveInputs } from '../engine/input/types';
import { vec3 } from '../engine/math';
import { RaycastVehicle } from '../engine/physics';
import { bakeLevel } from '../game/cityBake';
import { CitySim, createCitySim } from '../game/citySim';
import { resolvePopulation, ResolvedPopulation } from '../game/content/population';
import { DifficultyTier, MissionDefinition, MissionManager, missionsFromLevel } from '../game/missions';
import { EntityFactory, EntityFactoryAssets } from '../game/prefabs';
import { riverRespawn, SINK_DEPTH_M, SINK_SECONDS } from '../game/river';
import { getVehicleArchetype, VehicleArchetypeId } from '../game/vehicles';

export interface SimulationOptions {
  level: Level;
  catalog: ContentCatalog;
  /** Picks the pedestrians' shirt colours; the level's own theme by default. Nothing else in the sim depends on it. */
  theme?: Theme;
  vehicleId: VehicleArchetypeId;
  /**
   * Meshes for the AI entities, made from the resolved population. The client
   * passes it so its entities can be drawn; a headless sim leaves it out.
   */
  assets?: (population: ResolvedPopulation) => EntityFactoryAssets;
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

  /** Seconds left of sinking after going into the river; 0 when on land. */
  private sinkTimer = 0;
  /** Where the car is held still (on a race grid before GO); null when it drives. */
  private heldAt: { x: number; y: number; z: number; yawRad: number } | null = null;
  private readonly sinkAt = vec3.create();
  private readonly input: VehicleInputComponent;

  constructor(options: SimulationOptions) {
    const { level, catalog } = options;
    this.city = createCitySim(bakeLevel(level, catalog));
    this.missions = new MissionManager(missionsFromLevel(level));
    const first = this.missions.getCurrentMission();
    this.city.setCircuitMode(first.kind === 'circuit');

    this.vehicle = new RaycastVehicle(first.spawn.x, first.spawn.y, first.spawn.z, first.spawn.yawRad);
    this.vehicle.applyArchetype(getVehicleArchetype(options.vehicleId));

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
    new EntityFactory(this.ecs, options.assets?.(this.population) ?? null, this.population).spawnAll(this.city.roadGraph);

    this.traffic = new TrafficAISystem();
    this.police = new PolicePursuitSystem();
    this.rivals = new RivalRaceSystem();
    this.pedestrians = new PedestrianAISystem();
    this.ecs
      .addFixedSystem(new VehiclePhysicsSystem())
      .addFixedSystem(new PropSimulationSystem())
      .addFixedSystem(this.traffic)
      .addFixedSystem(this.police)
      .addFixedSystem(this.rivals)
      .addFixedSystem(this.pedestrians)
      .addFixedSystem(new AgentLocomotionSystem())
      .addFixedSystem(new AgentTrafficCollisionSystem())
      .addFixedSystem(new AgentStaticCollisionSystem())
      .addFixedSystem(new AgentPlayerCollisionSystem())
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
    return this.sinkTimer > 0;
  }

  /** True while the car is held on a start grid. */
  public get held(): boolean {
    return this.heldAt !== null;
  }

  /**
   * Puts the car on `pose` and keeps it there, whatever the inputs, until
   * called with null: a race grid before GO.
   */
  public holdAt(pose: { x: number; y: number; z: number; yawRad: number } | null): void {
    this.heldAt = pose ? { ...pose } : null;
    if (pose) {
      this.sinkTimer = 0;
      this.vehicle.reset(pose.x, pose.y, pose.z, pose.yawRad);
    }
  }

  public get anyPoliceChasing(): boolean {
    return this.police.anyChasing;
  }

  /** Advances the world by one fixed step of `dt` seconds. */
  public step(dt: number): SimulationStepEvents {
    this.elapsedTime += dt;
    this.ecs.stepFixed(dt, this.elapsedTime);
    const events: SimulationStepEvents = { splashed: false, backOnBank: false };
    if (this.heldAt) {
      const p = this.heldAt;
      this.vehicle.reset(p.x, p.y, p.z, p.yawRad);
      return events;
    }

    // In the river (fell short of a drawbridge jump): sink dead in the water, then back to the bank road.
    if (this.sinkTimer > 0) {
      events.backOnBank = this.holdSinking(dt);
    } else if (this.vehicle.currentSurface === 'water' && this.vehicle.groundedCount > 0) {
      vec3.copy(this.sinkAt, this.vehicle.position);
      this.sinkTimer = SINK_SECONDS;
      this.holdSinking(0);
      events.splashed = true;
    }

    const speedKmh = Math.round(Math.abs(this.vehicle.forwardSpeedMs) * 3.6);
    if (speedKmh > this.topSpeedKmh) this.topSpeedKmh = speedKmh;
    return events;
  }

  /** Dead in the water: no speed, slowly going under. True once the car is back on the bank. */
  private holdSinking(dt: number): boolean {
    const v = this.vehicle;
    this.sinkTimer = Math.max(0, this.sinkTimer - dt);
    const progress = 1 - this.sinkTimer / SINK_SECONDS;
    vec3.set(v.position, this.sinkAt.x, this.sinkAt.y - progress * SINK_DEPTH_M, this.sinkAt.z);
    vec3.set(v.velocity, 0, 0, 0);
    vec3.set(v.angularVelocity, 0, 0, 0);
    v.forwardSpeedMs = 0;
    if (this.sinkTimer > 0) return false;
    this.backToBank();
    return true;
  }

  /** Put the car back on the nearest bank road. Damage stays: the river is no repair shop. */
  private backToBank(): void {
    const v = this.vehicle;
    const river = this.city.river;
    if (!river) return; // only a level with a river has water to sink in
    const pose = riverRespawn(river, this.sinkAt.x, this.sinkAt.z);
    const health = v.health;
    const deform: typeof v.deformLevels = [...v.deformLevels];
    v.reset(pose.x, 0.85, pose.z, pose.yawRad);
    v.health = health;
    v.deformLevels = deform;
  }

  public resetVehicle(): void {
    const m = this.missions.getCurrentMission();
    this.sinkTimer = 0;
    this.vehicle.reset(m.spawn.x, m.spawn.y, m.spawn.z, m.spawn.yawRad);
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
    this.sinkTimer = 0;
    this.vehicle.reset(m.spawn.x, m.spawn.y, m.spawn.z, m.spawn.yawRad);
    this.resetRivalsForMission();
    return m;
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

    for (let i = 0; i < rivals.length; i++) {
      const r = this.ecs.requireComponent(rivals[i], RivalBrainComponent);
      const body = this.ecs.requireComponent(rivals[i], KinematicBodyComponent).body;
      r.checkpointIndex = 0;
      r.lap = 1;
      r.finished = false;
      r.clearRoute();
      body.stunTimer = 0;
      vec3.set(body.velocity, 0, 0, 0);
      const side = (i % 2 === 0 ? -1 : 1) * 3.8;
      const back = (Math.floor(i / 2) + 1) * 6.5;
      vec3.set(body.position, m.spawn.x + rightX * side - fwdX * back, 0.65, m.spawn.z + rightZ * side - fwdZ * back);
      body.headingRad = m.spawn.yawRad;
    }
  }
}

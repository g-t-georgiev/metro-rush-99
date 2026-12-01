import { ECSWorld, RunRecordDTO } from '@metro/shared';
import {
  HttpRemoteStorageAdapter,
  IndexedDBAdapter,
  MemoryAdapter,
  StorageController,
  StorageDriverType,
} from '@metro/storage';
import {
  PedestrianAISystem,
  PolicePursuitSystem,
  RivalRaceSystem,
  TrafficAISystem,
} from '../ecs/aiSystems';
import {
  CameraRigComponent,
  MissionBeaconComponent,
  PedestrianAgentComponent,
  PlayerVehicleComponent,
  PoliceAgentComponent,
  RemoteVehicleComponent,
  RivalAgentComponent,
  TrafficAgentComponent,
  TransformComponent,
  VehicleInputComponent,
} from '../ecs/components';
import {
  InputSystem,
  MissionSystem,
  NetworkSyncSystem,
  PropSimulationSystem,
  VehiclePhysicsSystem,
  WebGLRenderSystem,
} from '../ecs/systems';
import { CityResource, MissionResource } from '../ecs/resources';
import { AudioEngine } from '../engine/audio';
import { GameInputController } from '../engine/input';
import { clamp, mat4, quat, vec3 } from '../engine/math';
import {
  createArrowMesh,
  createCockpitDashMesh,
  createCylinderMesh,
  createPedestrianMesh,
  createShadowBlobMesh,
  createVehicleMeshByArchetype,
  createWheelMesh,
  RGB,
} from '../engine/mesh';
import { ParticleSystem, WeatherMode } from '../engine/particles';
import { RaycastVehicle, SurfaceType, TransmissionMode, VehicleStateSnapshot } from '../engine/physics';
import { GPUMesh, RenderItem, TimeOfDay, WebGL2Renderer } from '../engine/renderer';
import { Camera, TransformNode } from '../engine/scene';
import { createProceduralTextures, ProceduralTextureSet } from '../engine/textures';
import { FixedTimestepLoop } from '../engine/time';
import type { GameEvents } from './events/gameEvents';
import { RealtimeClient } from '../network/RealtimeClient';
import { CameraMode, ChaseCameraController } from './chaseCamera';
import { BACKEND_ENABLED } from '../config/runtime';
import { CityMapLayout, CityWorld, createMidtownCity } from './cityBuilder';
import {
  DifficultyTier,
  MissionDefinition,
  MissionHudState,
  MissionManager,
  MissionProgressSnapshot,
} from './missions';
import {
  DrivetrainType,
  getVehicleArchetype,
  isKnownVehicleId,
  VEHICLE_ROSTER,
  VehicleArchetypeId,
} from './vehicles';

export interface MinimapPeerPose {
  peerId: string;
  name: string;
  x: number;
  z: number;
}

export interface MinimapAgentMarker {
  x: number;
  z: number;
  kind: 'traffic' | 'police' | 'rival' | 'train';
  chasing?: boolean;
}

export interface TelemetrySnapshot {
  speedKmh: number;
  speedMph: number;
  rpmNorm: number;
  gear: string;
  transmissionMode: TransmissionMode;
  health: number;
  disabledTimer: number;
  surface: SurfaceType;
  vehicleId: VehicleArchetypeId;
  vehicleName: string;
  drivetrain: DrivetrainType;
  isDrifting: boolean;
  airborne: boolean;
  propsSmashed: number;
  totalProps: number;
  topSpeedKmh: number;
  cameraMode: CameraMode;
  wideFov: boolean;
  retroMode: boolean;
  fogEnabled: boolean;
  headlightsMode: 'auto' | 'on' | 'off';
  timeOfDay: TimeOfDay;
  weather: WeatherMode;
  difficulty: DifficultyTier;
  trafficDensity: number;
  policeDensity: number;
  policeChasing: boolean;
  audioMuted: boolean;
  missionWins: number;
  unlockAll: boolean;
  fps: number;
  drawCalls: number;
  ecsEntityCount: number;
  drawbridgeOpenRatio: number;
  playerX: number;
  playerZ: number;
  playerHeadingRad: number;
  remotePeers: MinimapPeerPose[];
  aiMarkers: MinimapAgentMarker[];
  mission: MissionHudState;
}

/**
 * Everything needed to put a rebuilt world back where the old one was (after a
 * WebGL context loss). Plain data only: no GPU handles.
 */
export interface GameSessionState {
  elapsedTime: number;
  sessionStartMs: number;
  topSpeedKmh: number;
  vehicleId: VehicleArchetypeId;
  vehicle: VehicleStateSnapshot;
  mission: MissionProgressSnapshot;
  rivals: Array<{
    position: { x: number; y: number; z: number };
    headingRad: number;
    checkpointIndex: number;
    lap: number;
    finished: boolean;
  }>;
  settings: {
    timeOfDay: TimeOfDay;
    weather: WeatherMode;
    retroMode: boolean;
    fogEnabled: boolean;
    headlightsMode: 'auto' | 'on' | 'off';
    trafficDensity: number;
    policeDensity: number;
    cameraMode: CameraMode;
    wideFov: boolean;
    audioMuted: boolean;
  };
}

const PROGRESS_STORAGE_KEY = 'metro_rush_99_progression_v1';

export class GameWorld {
  public readonly ecs = new ECSWorld();
  public readonly renderer: WebGL2Renderer;
  public readonly input: GameInputController;
  public readonly camera: Camera;
  public readonly chaseCam: ChaseCameraController;
  public readonly vehicle: RaycastVehicle;
  public readonly city: CityWorld;
  public readonly missions: MissionManager;
  public readonly realtime: RealtimeClient;
  public readonly storage: StorageController;
  public readonly audio: AudioEngine;
  public readonly particles: ParticleSystem;

  private readonly textures: ProceduralTextureSet;
  private readonly loop: FixedTimestepLoop;
  private readonly trafficSystem: TrafficAISystem;
  private readonly policeSystem: PolicePursuitSystem;
  private readonly rivalSystem: RivalRaceSystem;
  private readonly pedestrianSystem: PedestrianAISystem;

  private readonly bodyMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  private readonly wheelMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  private readonly cockpitMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  private readonly shadowMesh: GPUMesh;
  private readonly arrowMesh: GPUMesh;
  private readonly beaconMesh: GPUMesh;
  private readonly playerComp: PlayerVehicleComponent;

  private readonly events: GameEvents;

  /** HUD telemetry is published at this rate, independent of the frame rate. */
  private static readonly TELEMETRY_HZ = 15;
  private hudEmitAccum = 0;
  private elapsedTime = 0;
  private sessionStartMs = Date.now();
  private topSpeedKmh = 0;
  private lastFps = 60;
  private lastRpmNorm = 0.14;
  private impactSoundCooldown = 0;

  public activeVehicleId: VehicleArchetypeId = 'kestrel_gt';
  public retroMode = false;
  public fogEnabled = true;
  public timeOfDay: TimeOfDay = 'noon';
  public weather: WeatherMode = 'clear';
  public headlightsMode: 'auto' | 'on' | 'off' = 'auto';
  public missionWins = 0;
  public unlockAll = false;

  constructor(canvas: HTMLCanvasElement, events: GameEvents) {
    this.events = events;
    this.loadProgression();

    this.renderer = new WebGL2Renderer(canvas);
    this.renderer.applyEnvironment(this.timeOfDay, this.weather);
    this.textures = createProceduralTextures(this.renderer.gl);

    this.audio = new AudioEngine();
    this.particles = new ParticleSystem(this.renderer, this.textures.white, 260);
    this.input = new GameInputController();
    this.camera = new Camera();
    this.camera.far = 420;
    this.chaseCam = new ChaseCameraController();
    this.city = createMidtownCity(this.renderer, this.textures);
    this.missions = new MissionManager();
    const initialMission = this.missions.getCurrentMission();
    this.city.setCircuitMode(initialMission.kind === 'circuit');

    const initialSpec = getVehicleArchetype(this.activeVehicleId);
    this.vehicle = new RaycastVehicle(
      initialMission.spawn.x,
      initialMission.spawn.y,
      initialMission.spawn.z,
      initialMission.spawn.yawRad,
    );
    this.vehicle.applyArchetype(initialSpec);

    this.realtime = new RealtimeClient(BACKEND_ENABLED);
    this.storage = new StorageController().registerAdapter(new IndexedDBAdapter('metro_rush_99_db', 1));
    if (BACKEND_ENABLED) {
      this.storage.registerAdapter(new HttpRemoteStorageAdapter('/api/storage'));
    }
    this.storage.registerAdapter(new MemoryAdapter());

    // Pre-build GPU meshes for all 6 vehicle archetypes
    for (const spec of VEHICLE_ROSTER) {
      this.bodyMeshes.set(
        spec.id,
        this.renderer.uploadMesh(createVehicleMeshByArchetype(spec.id, spec.primaryColor)),
      );
      this.wheelMeshes.set(
        spec.id,
        this.renderer.uploadMesh(createWheelMesh(spec.wheelRadius, spec.wheelWidth)),
      );
      this.cockpitMeshes.set(
        spec.id,
        this.renderer.uploadMesh(createCockpitDashMesh(spec.primaryColor)),
      );
    }

    const remoteBodyMesh = this.renderer.uploadMesh(
      createVehicleMeshByArchetype('kestrel_gt', [1, 1, 1]),
    );
    this.shadowMesh = this.renderer.uploadMesh(createShadowBlobMesh());
    this.arrowMesh = this.renderer.uploadMesh(createArrowMesh([1.0, 0.82, 0.14]));
    this.beaconMesh = this.renderer.uploadMesh(
      createCylinderMesh(2.4, 0.2, 13.0, 6, [1.0, 0.78, 0.12], [1.0, 0.95, 0.45]),
    );

    // World resources (singletons, no placeholder entities)
    this.ecs
      .setResource(CityResource, new CityResource(this.city))
      .setResource(MissionResource, new MissionResource(this.missions));

    // Mission Beacon ECS Entity
    const missionEntity = this.ecs.createEntity();
    const beaconItem: RenderItem = {
      mesh: this.beaconMesh,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [1, 0.85, 0.2, 1],
      boundingCenter: vec3.create(),
      boundingScale: 1.5,
    };
    this.ecs.addComponent(
      missionEntity,
      MissionBeaconComponent,
      new MissionBeaconComponent(this.missions, beaconItem),
    );

    this.missions.onCheckpointCleared = () => {
      this.audio.playCheckpoint(false);
      this.events.emit('CHECKPOINT_CLEARED', { missionId: this.missions.getCurrentMission().id });
    };
    this.missions.onMissionCompleted = (mission, elapsedSec, smashed, wonRace) => {
      this.audio.playCheckpoint(true);
      this.events.emit('MISSION_COMPLETED', { missionId: mission.id, kind: mission.kind, elapsedSec, wonRace });
      if (wonRace) {
        this.missionWins++;
        this.saveProgression();
      }
      void this.storage.saveRunRecord({
        id: `mission_${mission.id}_${Date.now()}`,
        playerName: `${this.realtime.getStatus().callsign} (${mission.title})`,
        roomId: this.realtime.getStatus().roomId,
        topSpeedKmh: this.topSpeedKmh,
        propsSmashed: smashed,
        durationSec: Math.max(1, Math.round(elapsedSec)),
        createdAt: Date.now(),
      });
    };

    // Player Vehicle ECS Entity
    const playerEntity = this.ecs.createEntity();
    const playerTf = new TransformComponent();
    vec3.copy(playerTf.position, this.vehicle.position);
    vec3.copy(playerTf.prevPosition, this.vehicle.position);

    const bodyNode = new TransformNode();
    playerTf.node.addChild(bodyNode);

    const wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode] = [
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
    ];
    for (let i = 0; i < 4; i++) {
      playerTf.node.addChild(wheelNodes[i]);
    }

    const bodyRenderItem: RenderItem = {
      mesh: this.bodyMeshes.get(this.activeVehicleId)!,
      texture: this.textures.white,
      worldMatrix: bodyNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 2.8,
      reflectStrength: 0.42,
    };

    const activeWheelMesh = this.wheelMeshes.get(this.activeVehicleId)!;
    const wheelRenderItems = wheelNodes.map((wNode): RenderItem => ({
      mesh: activeWheelMesh,
      texture: this.textures.white,
      worldMatrix: wNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 1.5,
    })) as [RenderItem, RenderItem, RenderItem, RenderItem];

    const shadowRenderItem: RenderItem = {
      mesh: this.shadowMesh,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [0.25, 0.25, 0.3, 0.55],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 3.0,
    };
    const arrowRenderItem: RenderItem = {
      mesh: this.arrowMesh,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [1, 0.9, 0.2, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 1.8,
    };
    const cockpitRenderItem: RenderItem = {
      mesh: this.cockpitMeshes.get(this.activeVehicleId)!,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 2.2,
      reflectStrength: 0.15,
    };

    this.playerComp = new PlayerVehicleComponent(
      this.vehicle,
      bodyNode,
      wheelNodes,
      bodyRenderItem,
      wheelRenderItems,
      shadowRenderItem,
      arrowRenderItem,
      cockpitRenderItem,
    );

    this.ecs
      .addComponent(playerEntity, TransformComponent, playerTf)
      .addComponent(playerEntity, VehicleInputComponent, new VehicleInputComponent())
      .addComponent(playerEntity, PlayerVehicleComponent, this.playerComp)
      .addComponent(playerEntity, CameraRigComponent, new CameraRigComponent(this.chaseCam));

    // Spawn AI Traffic, Police, Rivals, Pedestrians
    this.spawnTrafficAgents();
    this.spawnPoliceAgents();
    this.spawnRivalRacers();
    this.spawnPedestrians();

    // Register ECS Fixed & Render Systems
    this.trafficSystem = new TrafficAISystem();
    this.policeSystem = new PolicePursuitSystem();
    this.rivalSystem = new RivalRaceSystem();
    this.pedestrianSystem = new PedestrianAISystem();

    this.ecs
      .addFixedSystem(
        new InputSystem(this.input, {
          onResetVehicle: () => this.resetVehicle(),
          onResetProps: () => this.resetArenaProps(),
          onCycleCamera: () => this.cycleCamera(),
          onToggleRetro: () => this.toggleRetroMode(),
          onToggleFog: () => this.toggleFog(),
          onNextMission: () => this.cycleMission(),
          onShiftUp: () => this.shiftUp(),
          onShiftDown: () => this.shiftDown(),
          onToggleTransmission: () => this.toggleTransmission(),
          onToggleWideFov: () => this.toggleWideFov(),
          onToggleMinimap: () => this.events.emit('MINIMAP_TOGGLE_REQUESTED'),
          onToggleHeadlights: () => this.cycleHeadlights(),
        }),
      )
      .addFixedSystem(new VehiclePhysicsSystem())
      .addFixedSystem(new PropSimulationSystem())
      .addFixedSystem(this.trafficSystem)
      .addFixedSystem(this.policeSystem)
      .addFixedSystem(this.rivalSystem)
      .addFixedSystem(this.pedestrianSystem)
      .addFixedSystem(new MissionSystem())
      .addFixedSystem(
        new NetworkSyncSystem(
          this.realtime,
          remoteBodyMesh,
          this.wheelMeshes.get('kestrel_gt')!,
          this.textures.white,
        ),
      )
      .addRenderSystem(new WebGLRenderSystem(this.renderer, this.camera, this.particles));

    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
    this.loop = new FixedTimestepLoop(this.fixedUpdate, this.render);
  }

  private spawnTrafficAgents(): void {
    const nodes = this.city.roadGraph.nodes;
    if (nodes.length === 0) return;

    const trafficPool: Array<{ id: VehicleArchetypeId; tint: RGB; mass: number; speed: number }> = [
      { id: 'buggy98', tint: [0.32, 0.72, 0.92], mass: 1100, speed: 15 },
      { id: 'kestrel_gt', tint: [0.85, 0.86, 0.88], mass: 1450, speed: 17 },
      { id: 'buggy98', tint: [0.92, 0.45, 0.25], mass: 1100, speed: 14 },
      { id: 'metro_bus', tint: [0.22, 0.65, 0.48], mass: 7800, speed: 12 },
      { id: 'hauler_c120', tint: [0.68, 0.25, 0.3], mass: 9200, speed: 13 },
    ];

    for (let i = 0; i < 18; i++) {
      const node = nodes[(i * 2 + 1) % nodes.length];
      const nextId = node.neighbors[0] ?? 0;
      const pick = trafficPool[i % trafficPool.length];
      const mesh = this.bodyMeshes.get(pick.id)!;
      const spec = getVehicleArchetype(pick.id);

      const eid = this.ecs.createEntity();
      const renderItem: RenderItem = {
        mesh,
        texture: this.textures.white,
        worldMatrix: mat4.create(),
        tint: [pick.tint[0], pick.tint[1], pick.tint[2], 1],
        boundingCenter: vec3.create(node.x, spec.halfHeight, node.z),
        boundingScale: 2.8,
        reflectStrength: 0.25,
      };
      const shadowItem: RenderItem = {
        mesh: this.shadowMesh,
        texture: this.textures.white,
        worldMatrix: mat4.create(),
        tint: [0.25, 0.25, 0.3, 0.5],
        boundingCenter: vec3.create(node.x, 0.05, node.z),
        boundingScale: 3.0,
      };

      this.ecs.addComponent(
        eid,
        TrafficAgentComponent,
        new TrafficAgentComponent(
          pick.id,
          {
            position: vec3.create(node.x + 4.2, spec.halfHeight + 0.1, node.z + 4.2),
            velocity: vec3.create(),
            mass: pick.mass,
            radius: Math.max(1.4, (spec.halfLength + spec.halfWidth) * 0.52),
            stunTimer: 0,
            headingRad: 0,
          },
          renderItem,
          shadowItem,
          node.id,
          nextId,
          pick.speed,
        ),
      );
    }
  }

  private spawnPoliceAgents(): void {
    const nodes = this.city.roadGraph.nodes;
    if (nodes.length === 0) return;

    const copMesh = this.bodyMeshes.get('interceptor_gt')!;
    const spec = getVehicleArchetype('interceptor_gt');

    for (let i = 0; i < 4; i++) {
      const node = nodes[(i * 7 + 3) % nodes.length];
      const nextId = node.neighbors[0] ?? 0;
      const eid = this.ecs.createEntity();

      const renderItem: RenderItem = {
        mesh: copMesh,
        texture: this.textures.white,
        worldMatrix: mat4.create(),
        tint: [1, 1, 1, 1],
        boundingCenter: vec3.create(node.x, 0.7, node.z),
        boundingScale: 2.8,
        reflectStrength: 0.35,
      };
      const shadowItem: RenderItem = {
        mesh: this.shadowMesh,
        texture: this.textures.white,
        worldMatrix: mat4.create(),
        tint: [0.25, 0.25, 0.3, 0.55],
        boundingCenter: vec3.create(node.x, 0.05, node.z),
        boundingScale: 3.0,
      };

      this.ecs.addComponent(
        eid,
        PoliceAgentComponent,
        new PoliceAgentComponent(
          {
            position: vec3.create(node.x - 4, 0.72, node.z - 4),
            velocity: vec3.create(),
            mass: spec.mass,
            radius: 1.75,
            stunTimer: 0,
            headingRad: 0,
          },
          renderItem,
          shadowItem,
          node.id,
          nextId,
        ),
      );
    }
  }

  private spawnRivalRacers(): void {
    const rivalDefs: Array<{ name: string; arch: VehicleArchetypeId; tint: [number, number, number, number]; speed: number }> = [
      { name: 'Viper Blue', arch: 'apex_roadster', tint: [0.2, 0.75, 1.0, 1], speed: 41 },
      { name: 'Solaris Gold', arch: 'kestrel_gt', tint: [1.0, 0.78, 0.16, 1], speed: 39 },
      { name: 'Volt Green', arch: 'buggy98', tint: [0.25, 0.92, 0.45, 1], speed: 37 },
    ];

    for (let i = 0; i < rivalDefs.length; i++) {
      const def = rivalDefs[i];
      const spec = getVehicleArchetype(def.arch);
      const eid = this.ecs.createEntity();
      const renderItem: RenderItem = {
        mesh: this.bodyMeshes.get(def.arch)!,
        texture: this.textures.white,
        worldMatrix: mat4.create(),
        tint: def.tint,
        boundingCenter: vec3.create(),
        boundingScale: 2.8,
        reflectStrength: 0.4,
      };
      const shadowItem: RenderItem = {
        mesh: this.shadowMesh,
        texture: this.textures.white,
        worldMatrix: mat4.create(),
        tint: [0.25, 0.25, 0.3, 0.55],
        boundingCenter: vec3.create(),
        boundingScale: 3.0,
      };
      this.ecs.addComponent(
        eid,
        RivalAgentComponent,
        new RivalAgentComponent(
          def.name,
          {
            position: vec3.create(-30, 0.65, 60),
            velocity: vec3.create(),
            mass: spec.mass,
            radius: 1.7,
            stunTimer: 0,
            headingRad: 0,
          },
          renderItem,
          shadowItem,
          def.speed,
        ),
      );
    }
  }

  private spawnPedestrians(): void {
    const shirtColors: RGB[] = [
      [0.24, 0.58, 0.94],
      [0.95, 0.42, 0.22],
      [0.28, 0.78, 0.44],
      [0.94, 0.78, 0.22],
    ];
    const pedMeshes = shirtColors.map((c) => this.renderer.uploadMesh(createPedestrianMesh(c)));

    const routes: Array<[number, number, number, number]> = [
      // Downtown sidewalks
      [-140, -140, -140, -100],
      [-100, -140, -60, -140],
      [-50, -100, -50, -50],
      [-50, 40, -50, 80],
      [-190, -100, -190, -50],
      [-140, 40, -100, 40],
      // Central Park paths
      [12, 20, 102, 20],
      [12, 100, 102, 100],
      [25, 15, 25, 105],
      [92, 15, 92, 105],
      [42, 42, 74, 78],
      // Civic Plaza & Harbor walkways
      [-145, 130, -95, 130],
      [-145, 175, -95, 175],
      [238, 25, 238, 95],
      [238, -100, 238, -50],
    ];

    for (let i = 0; i < 26; i++) {
      const r = routes[i % routes.length];
      const offset = (i >= routes.length ? 3.5 : 0);
      const eid = this.ecs.createEntity();
      const renderItem: RenderItem = {
        mesh: pedMeshes[i % pedMeshes.length],
        texture: this.textures.white,
        worldMatrix: mat4.create(),
        tint: [1, 1, 1, 1],
        boundingCenter: vec3.create(r[0], 0.8, r[1]),
        boundingScale: 1.5,
      };
      this.ecs.addComponent(
        eid,
        PedestrianAgentComponent,
        new PedestrianAgentComponent(
          renderItem,
          { x: r[0] + offset, y: 0, z: r[1] + offset },
          { x: r[2] + offset, y: 0, z: r[3] + offset },
          1.4 + (i % 4) * 0.25,
        ),
      );
    }
  }

  private resetRivalsForMission(): void {
    const m = this.missions.getCurrentMission();
    const rivals = this.ecs.query(RivalAgentComponent);
    const fwdX = -Math.sin(m.spawn.yawRad);
    const fwdZ = -Math.cos(m.spawn.yawRad);
    const rightX = Math.cos(m.spawn.yawRad);
    const rightZ = -Math.sin(m.spawn.yawRad);

    for (let i = 0; i < rivals.length; i++) {
      const r = this.ecs.requireComponent(rivals[i], RivalAgentComponent);
      r.checkpointIndex = 0;
      r.lap = 1;
      r.finished = false;
      r.physics.stunTimer = 0;
      vec3.set(r.physics.velocity, 0, 0, 0);
      const side = (i % 2 === 0 ? -1 : 1) * 3.8;
      const back = (Math.floor(i / 2) + 1) * 6.5;
      vec3.set(
        r.physics.position,
        m.spawn.x + rightX * side - fwdX * back,
        0.65,
        m.spawn.z + rightZ * side - fwdZ * back,
      );
      r.physics.headingRad = m.spawn.yawRad;
    }
  }

  private loadProgression(): void {
    try {
      const raw = window.localStorage.getItem(PROGRESS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { missionWins?: number; unlockAll?: boolean; vehicleId?: VehicleArchetypeId };
        if (typeof parsed.missionWins === 'number') this.missionWins = parsed.missionWins;
        if (typeof parsed.unlockAll === 'boolean') this.unlockAll = parsed.unlockAll;
        if (typeof parsed.vehicleId === 'string' && isKnownVehicleId(parsed.vehicleId)) {
          this.activeVehicleId = parsed.vehicleId;
        }
      }
    } catch {
      // ignore
    }
    // A saved car that is no longer unlocked (e.g. unlock-all switched off) falls back to the default.
    if (!this.isVehicleUnlocked(this.activeVehicleId)) {
      this.activeVehicleId = 'kestrel_gt';
    }
  }

  private saveProgression(): void {
    try {
      window.localStorage.setItem(
        PROGRESS_STORAGE_KEY,
        JSON.stringify({
          missionWins: this.missionWins,
          unlockAll: this.unlockAll,
          vehicleId: this.activeVehicleId,
        }),
      );
    } catch {
      // ignore
    }
  }

  public isVehicleUnlocked(id: VehicleArchetypeId): boolean {
    if (this.unlockAll) return true;
    const spec = getVehicleArchetype(id);
    return this.missionWins >= spec.unlockWinsRequired;
  }

  public selectVehicle(id: VehicleArchetypeId): void {
    if (!this.isVehicleUnlocked(id)) return;
    const spec = getVehicleArchetype(id);
    this.activeVehicleId = spec.id;
    this.vehicle.applyArchetype(spec);
    this.playerComp.bodyRenderItem.mesh = this.bodyMeshes.get(spec.id)!;
    const wheelMesh = this.wheelMeshes.get(spec.id)!;
    for (let i = 0; i < 4; i++) {
      this.playerComp.wheelRenderItems[i].mesh = wheelMesh;
    }
    this.playerComp.cockpitRenderItem.mesh = this.cockpitMeshes.get(spec.id)!;
    this.saveProgression();
  }

  public toggleUnlockAllGarage(): void {
    this.unlockAll = !this.unlockAll;
    this.saveProgression();
  }

  public setTimeOfDay(tod: TimeOfDay): void {
    this.timeOfDay = tod;
    this.renderer.applyEnvironment(this.timeOfDay, this.weather);
    this.applyHeadlightsOverride();
  }

  public setWeather(w: WeatherMode): void {
    this.weather = w;
    this.vehicle.weatherGripMultiplier =
      w === 'clear' ? 1.0 : w === 'cloudy' ? 0.95 : w === 'rain' ? 0.78 : 0.56;
    this.renderer.applyEnvironment(this.timeOfDay, this.weather);
    this.applyHeadlightsOverride();
  }

  private applyHeadlightsOverride(): void {
    if (this.headlightsMode === 'on') {
      this.renderer.headlightPower = 1.55;
    } else if (this.headlightsMode === 'off') {
      this.renderer.headlightPower = 0;
    } else {
      this.renderer.applyEnvironment(this.timeOfDay, this.weather);
    }
  }

  public cycleHeadlights(): void {
    this.headlightsMode =
      this.headlightsMode === 'auto' ? 'on' : this.headlightsMode === 'on' ? 'off' : 'auto';
    this.applyHeadlightsOverride();
  }

  public setDifficulty(diff: DifficultyTier): void {
    this.missions.difficulty = diff;
    this.policeSystem.difficulty = diff;
    this.rivalSystem.difficulty = diff;
    this.vehicle.difficultyDamageScale = diff === 'amateur' ? 0.65 : 1.35;
  }

  public setTrafficDensity(d: number): void {
    this.trafficSystem.density = clamp(d, 0, 1);
  }

  public setPoliceDensity(d: number): void {
    this.policeSystem.density = clamp(d, 0, 1);
  }

  public toggleTransmission(): void {
    this.vehicle.transmissionMode = this.vehicle.transmissionMode === 'auto' ? 'manual' : 'auto';
    this.vehicle.manualGear = 1;
  }

  public shiftUp(): void {
    this.vehicle.shiftUp();
  }

  public shiftDown(): void {
    this.vehicle.shiftDown();
  }

  public toggleWideFov(): void {
    this.chaseCam.wideFov = !this.chaseCam.wideFov;
  }

  public toggleMuteAudio(): void {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.muted);
  }

  public getMapLayout(): CityMapLayout {
    return this.city.mapLayout;
  }

  private readonly unlockAudioHandler = (): void => {
    this.audio.unlock();
  };

  private stopped = false;

  public start(): void {
    this.stopped = false;
    this.input.attach();
    window.addEventListener('pointerdown', this.unlockAudioHandler, { passive: true });
    window.addEventListener('keydown', this.unlockAudioHandler, { passive: true });
    this.handleResize();
    this.loop.start();

    void this.storage.connect('indexeddb', ['memory']).then(async () => {
      const existingProfile = await this.storage.getProfile('local-driver');
      const callsign = existingProfile?.callsign ?? 'Kestrel-01';
      if (!existingProfile) {
        await this.storage.saveProfile({
          id: 'local-driver',
          callsign,
          preferredColor: [0.92, 0.22, 0.14],
          totalPropsSmashed: 0,
          bestSpeedKmh: 0,
          updatedAt: Date.now(),
        });
      }
      // The world may have been torn down while storage was connecting.
      if (this.stopped) return;
      this.realtime.connect('midtown-open', callsign, [0.92, 0.22, 0.14]);
    });
  }

  public captureSessionState(): GameSessionState {
    const rivals = this.ecs.query(RivalAgentComponent).map((id) => {
      const r = this.ecs.requireComponent(id, RivalAgentComponent);
      return {
        position: vec3.clone(r.physics.position),
        headingRad: r.physics.headingRad,
        checkpointIndex: r.checkpointIndex,
        lap: r.lap,
        finished: r.finished,
      };
    });
    return {
      elapsedTime: this.elapsedTime,
      sessionStartMs: this.sessionStartMs,
      topSpeedKmh: this.topSpeedKmh,
      vehicleId: this.activeVehicleId,
      vehicle: this.vehicle.snapshot(),
      mission: this.missions.snapshot(),
      rivals,
      settings: {
        timeOfDay: this.timeOfDay,
        weather: this.weather,
        retroMode: this.retroMode,
        fogEnabled: this.fogEnabled,
        headlightsMode: this.headlightsMode,
        trafficDensity: this.trafficSystem.density,
        policeDensity: this.policeSystem.density,
        cameraMode: this.chaseCam.mode,
        wideFov: this.chaseCam.wideFov,
        audioMuted: this.audio.muted,
      },
    };
  }

  /** Put a freshly built world back into a captured state. Call before start(). */
  public restoreSessionState(state: GameSessionState): void {
    const st = state.settings;
    this.elapsedTime = state.elapsedTime;
    this.sessionStartMs = state.sessionStartMs;
    this.topSpeedKmh = state.topSpeedKmh;

    if (isKnownVehicleId(state.vehicleId) && this.isVehicleUnlocked(state.vehicleId)) {
      this.selectVehicle(state.vehicleId);
    }

    this.missions.restore(state.mission);
    this.setDifficulty(state.mission.difficulty);
    this.city.setCircuitMode(this.missions.getCurrentMission().kind === 'circuit');
    this.vehicle.restore(state.vehicle);

    const rivals = this.ecs.query(RivalAgentComponent);
    for (let i = 0; i < rivals.length && i < state.rivals.length; i++) {
      const r = this.ecs.requireComponent(rivals[i], RivalAgentComponent);
      const saved = state.rivals[i];
      vec3.copy(r.physics.position, saved.position);
      r.physics.headingRad = saved.headingRad;
      r.checkpointIndex = saved.checkpointIndex;
      r.lap = saved.lap;
      r.finished = saved.finished;
    }

    this.timeOfDay = st.timeOfDay;
    this.weather = st.weather;
    this.setWeather(st.weather); // also re-applies grip, environment and headlights
    this.headlightsMode = st.headlightsMode;
    this.fogEnabled = st.fogEnabled;
    this.renderer.fogEnabled = st.fogEnabled;
    this.renderer.applyEnvironment(this.timeOfDay, this.weather);
    this.applyHeadlightsOverride();
    if (this.retroMode !== st.retroMode) this.toggleRetroMode();
    this.setTrafficDensity(st.trafficDensity);
    this.setPoliceDensity(st.policeDensity);
    this.chaseCam.mode = st.cameraMode;
    this.chaseCam.wideFov = st.wideFov;
    this.audio.setMuted(st.audioMuted);
    // The restored vehicle state wins over whatever the setters above touched.
    this.vehicle.restore(state.vehicle);
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public setPaused(paused: boolean): void {
    this.loop.setPaused(paused);
    if (paused) this.audio.update(0.14, 0, false, false, false, this.elapsedTime);
  }

  public isPaused(): boolean {
    return this.loop.isPaused();
  }

  public stop(): void {
    this.stopped = true;
    this.loop.stop();
    window.removeEventListener('pointerdown', this.unlockAudioHandler);
    window.removeEventListener('keydown', this.unlockAudioHandler);
    this.input.detach();
    this.audio.dispose();
    this.realtime.dispose();
    void this.storage.disconnect();
    this.ecs.dispose();
    this.renderer.dispose();
  }

  public handleResize(): void {
    const canvas = this.renderer.gl.canvas as HTMLCanvasElement;
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    this.renderer.resize(width, height);
    this.camera.aspect = width / Math.max(height, 1);
  }

  public resetVehicle(): void {
    const m = this.missions.getCurrentMission();
    this.vehicle.reset(m.spawn.x, m.spawn.y, m.spawn.z, m.spawn.yawRad);
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public startMission(id: string): void {
    this.applyMissionStart(this.missions.startMissionById(id, this.vehicle.propsSmashed));
  }

  public restartMission(): void {
    this.applyMissionStart(this.missions.restartCurrentMission(this.vehicle.propsSmashed));
  }

  public cycleMission(): void {
    this.applyMissionStart(this.missions.cycleMission(this.vehicle.propsSmashed));
  }

  private applyMissionStart(m: MissionDefinition): void {
    // Rampage needs a fresh set of props: already-smashed props never count twice.
    if (m.kind === 'rampage') {
      this.resetArenaProps();
    }
    this.city.setCircuitMode(m.kind === 'circuit');
    this.vehicle.reset(m.spawn.x, m.spawn.y, m.spawn.z, m.spawn.yawRad);
    this.resetRivalsForMission();
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public resetArenaProps(): void {
    this.city.resetProps();
    this.vehicle.propsSmashed = 0;
    this.missions.rebaseSmashCount(0);
  }

  public cycleCamera(): void {
    this.chaseCam.cycleMode();
  }

  public toggleRetroMode(): void {
    this.retroMode = !this.retroMode;
    this.renderer.retroResolutionScale = this.retroMode ? 0.45 : 1.0;
    this.handleResize();
  }

  public toggleFog(): void {
    this.fogEnabled = !this.fogEnabled;
    this.renderer.fogEnabled = this.fogEnabled;
    this.renderer.applyEnvironment(this.timeOfDay, this.weather);
    this.applyHeadlightsOverride();
  }

  public async switchStorageDriver(driver: StorageDriverType): Promise<void> {
    await this.storage.switchAdapter(driver);
  }

  public async saveCurrentRun(callsign: string): Promise<RunRecordDTO> {
    const record: RunRecordDTO = {
      id: `run_${Date.now()}`,
      playerName: callsign,
      roomId: this.realtime.getStatus().roomId,
      topSpeedKmh: this.topSpeedKmh,
      propsSmashed: this.vehicle.propsSmashed,
      durationSec: Math.max(1, Math.round((Date.now() - this.sessionStartMs) / 1000)),
      createdAt: Date.now(),
    };
    await this.storage.saveRunRecord(record);
    await this.storage.saveProfile({
      id: 'local-driver',
      callsign,
      preferredColor: [0.92, 0.22, 0.14],
      totalPropsSmashed: this.vehicle.propsSmashed,
      bestSpeedKmh: this.topSpeedKmh,
      updatedAt: Date.now(),
    });
    return record;
  }

  private computeGearAndRpm(): { gear: string; rpmNorm: number } {
    const speedMs = Math.abs(this.vehicle.forwardSpeedMs);
    const speedKmh = Math.round(speedMs * 3.6);
    const maxKmh = Math.round(this.vehicle.config.topSpeedMs * 3.6);

    if (this.vehicle.transmissionMode === 'manual') {
      const g = this.vehicle.manualGear;
      if (g === -1) {
        return { gear: 'R', rpmNorm: clamp(0.18 + speedMs / 22, 0.18, 0.96) };
      }
      if (g === 0) {
        const rev = this.input.getDriveInputs().throttle * 0.72;
        return { gear: 'N', rpmNorm: clamp(0.16 + rev, 0.16, 0.9) };
      }
      const gearTopFractions = [0, 0.25, 0.45, 0.66, 0.85, 1.0];
      const high = maxKmh * gearTopFractions[g];
      const low = g === 1 ? 0 : maxKmh * gearTopFractions[g - 1] * 0.65;
      const rpm = clamp(0.22 + ((speedKmh - low) / Math.max(high - low, 10)) * 0.75, 0.2, 0.99);
      return { gear: `M${g}`, rpmNorm: rpm };
    }

    if (this.vehicle.forwardSpeedMs < -0.6) {
      return { gear: 'R', rpmNorm: clamp(speedMs / 20, 0.2, 0.95) };
    }
    if (speedKmh <= 1) {
      return { gear: 'N', rpmNorm: 0.14 };
    }

    const gearThresholds = [0, maxKmh * 0.2, maxKmh * 0.4, maxKmh * 0.62, maxKmh * 0.84, maxKmh];
    let g = 1;
    for (let i = 1; i < gearThresholds.length; i++) {
      if (speedKmh >= gearThresholds[i]) {
        g = Math.min(5, i + 1);
      }
    }
    const low = gearThresholds[g - 1];
    const high = gearThresholds[g];
    const rpmNorm = clamp(0.25 + ((speedKmh - low) / Math.max(high - low, 1)) * 0.72, 0.2, 0.98);
    return { gear: String(g), rpmNorm };
  }

  private readonly fixedUpdate = (dt: number): void => {
    this.elapsedTime += dt;
    this.impactSoundCooldown = Math.max(0, this.impactSoundCooldown - dt);

    this.ecs.stepFixed(dt, this.elapsedTime);

    const speedMs = Math.abs(this.vehicle.forwardSpeedMs);
    const speedKmh = Math.round(speedMs * 3.6);
    if (speedKmh > this.topSpeedKmh) {
      this.topSpeedKmh = speedKmh;
    }

    const { rpmNorm } = this.computeGearAndRpm();
    this.lastRpmNorm = rpmNorm;

    // 1. Spawn Surface / Drift / Damage / Impact / Weather Particles
    if (this.vehicle.groundedCount > 0 && speedMs > 5) {
      const rw2 = this.vehicle.wheels[2].worldHitPoint;
      const rw3 = this.vehicle.wheels[3].worldHitPoint;
      if (this.vehicle.currentSurface === 'water') {
        this.particles.spawnDriftSmoke(rw2.x, rw2.y, rw2.z, [0.74, 0.88, 1.0]);
        this.particles.spawnDriftSmoke(rw3.x, rw3.y, rw3.z, [0.74, 0.88, 1.0]);
      } else if (this.vehicle.currentSurface === 'grass' && speedMs > 9) {
        this.particles.spawnDriftSmoke(rw2.x, rw2.y, rw2.z, [0.56, 0.49, 0.34]);
        this.particles.spawnDriftSmoke(rw3.x, rw3.y, rw3.z, [0.56, 0.49, 0.34]);
      } else if (this.vehicle.isDrifting) {
        this.particles.spawnDriftSmoke(rw2.x, rw2.y, rw2.z);
        this.particles.spawnDriftSmoke(rw3.x, rw3.y, rw3.z);
      }
    }

    if (this.vehicle.health < 72 && Math.random() < 0.42) {
      const fwd = vec3.create();
      quat.getForward(fwd, this.vehicle.rotation);
      this.particles.spawnDamageSmoke(
        this.vehicle.position.x + fwd.x * (this.vehicle.config.halfLength * 0.6),
        this.vehicle.position.y + 0.3,
        this.vehicle.position.z + fwd.z * (this.vehicle.config.halfLength * 0.6),
        this.vehicle.health / this.vehicle.maxHealth,
      );
    }

    if (this.vehicle.lastImpactDeltaV > 4.2) {
      this.particles.spawnSparks(
        this.vehicle.lastImpactPoint.x || this.vehicle.position.x,
        this.vehicle.lastImpactPoint.y || this.vehicle.position.y,
        this.vehicle.lastImpactPoint.z || this.vehicle.position.z,
        Math.min(12, Math.round(this.vehicle.lastImpactDeltaV * 0.8)),
      );
      if (this.impactSoundCooldown <= 0) {
        this.audio.playImpact(this.vehicle.lastImpactDeltaV / 22);
        this.impactSoundCooldown = 0.14;
      }
    }

    this.particles.spawnWeatherAround(
      this.camera.position.x,
      this.camera.position.y,
      this.camera.position.z,
      this.weather,
    );
    this.particles.update(dt);
    this.particles.upload(this.renderer);

    // 2. Update Web Audio Engine, Screech & Police Siren
    const drive = this.input.getDriveInputs();
    const isHeavy =
      this.activeVehicleId === 'metro_bus' || this.activeVehicleId === 'hauler_c120';
    this.audio.update(
      rpmNorm,
      drive.throttle,
      this.vehicle.isDrifting,
      isHeavy,
      this.policeSystem.anyChasing,
      this.elapsedTime,
    );
  };

  private readonly render = (alpha: number, fps: number, frameDt: number): void => {
    this.lastFps = fps;
    this.ecs.stepRender(alpha, frameDt, this.elapsedTime);

    this.hudEmitAccum += frameDt;
    if (this.hudEmitAccum >= 1 / GameWorld.TELEMETRY_HZ) {
      this.hudEmitAccum = 0;
      this.emitTelemetry();
    }
  };

  private emitTelemetry(): void {
    const speedMs = Math.abs(this.vehicle.forwardSpeedMs);
    const speedKmh = Math.round(speedMs * 3.6);
    const speedMph = Math.round(speedMs * 2.23694);
    const { gear } = this.computeGearAndRpm();

    const fwd = vec3.create();
    quat.getForward(fwd, this.vehicle.rotation);
    const playerHeadingRad = Math.atan2(fwd.x, -fwd.z);

    const remotePeers: MinimapPeerPose[] = [];
    const remoteEntities = this.ecs.query(RemoteVehicleComponent, TransformComponent);
    for (let i = 0; i < remoteEntities.length; i++) {
      const remote = this.ecs.requireComponent(remoteEntities[i], RemoteVehicleComponent);
      const tf = this.ecs.requireComponent(remoteEntities[i], TransformComponent);
      remotePeers.push({
        peerId: remote.peerId,
        name: remote.name,
        x: tf.position.x,
        z: tf.position.z,
      });
    }

    const aiMarkers: MinimapAgentMarker[] = [
      { x: this.city.trainPose.x, z: this.city.trainPose.z, kind: 'train' },
    ];
    const traffic = this.ecs.query(TrafficAgentComponent);
    for (let i = 0; i < traffic.length; i++) {
      const t = this.ecs.requireComponent(traffic[i], TrafficAgentComponent);
      if (t.active) {
        aiMarkers.push({ x: t.physics.position.x, z: t.physics.position.z, kind: 'traffic' });
      }
    }
    const cops = this.ecs.query(PoliceAgentComponent);
    for (let i = 0; i < cops.length; i++) {
      const p = this.ecs.requireComponent(cops[i], PoliceAgentComponent);
      if (p.active) {
        aiMarkers.push({
          x: p.physics.position.x,
          z: p.physics.position.z,
          kind: 'police',
          chasing: p.chasing,
        });
      }
    }
    const rivals = this.ecs.query(RivalAgentComponent);
    for (let i = 0; i < rivals.length; i++) {
      const r = this.ecs.requireComponent(rivals[i], RivalAgentComponent);
      if (r.active) {
        aiMarkers.push({ x: r.physics.position.x, z: r.physics.position.z, kind: 'rival' });
      }
    }

    const spec = getVehicleArchetype(this.activeVehicleId);

    this.events.emit('TELEMETRY', {
      speedKmh,
      speedMph,
      rpmNorm: this.lastRpmNorm,
      gear,
      transmissionMode: this.vehicle.transmissionMode,
      health: Math.round(this.vehicle.health),
      disabledTimer: this.vehicle.disabledTimer,
      surface: this.vehicle.currentSurface,
      vehicleId: spec.id,
      vehicleName: spec.name,
      drivetrain: spec.drivetrain,
      isDrifting: this.vehicle.isDrifting,
      airborne: this.vehicle.groundedCount === 0,
      propsSmashed: this.vehicle.propsSmashed,
      totalProps: this.city.props.length,
      topSpeedKmh: this.topSpeedKmh,
      cameraMode: this.chaseCam.mode,
      wideFov: this.chaseCam.wideFov,
      retroMode: this.retroMode,
      fogEnabled: this.fogEnabled,
      headlightsMode: this.headlightsMode,
      timeOfDay: this.timeOfDay,
      weather: this.weather,
      difficulty: this.missions.difficulty,
      trafficDensity: this.trafficSystem.density,
      policeDensity: this.policeSystem.density,
      policeChasing: this.policeSystem.anyChasing,
      audioMuted: this.audio.muted,
      missionWins: this.missionWins,
      unlockAll: this.unlockAll,
      fps: this.lastFps,
      drawCalls: this.renderer.lastDrawCalls,
      ecsEntityCount: this.ecs.getEntityCount(),
      drawbridgeOpenRatio: this.city.drawbridgeOpenRatio,
      playerX: this.vehicle.position.x,
      playerZ: this.vehicle.position.z,
      playerHeadingRad,
      remotePeers,
      aiMarkers,
      mission: this.missions.getHudState(this.vehicle.position, fwd),
    });
  }
}

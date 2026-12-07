import { ghostSamples, RunRecordDTO } from '@metro/shared';
import {
  HttpRemoteStorageAdapter,
  IndexedDBAdapter,
  MemoryAdapter,
  StorageController,
  StorageDriverType,
} from '@metro/storage';
import { AgentVisualSyncSystem, PoliceLightsSystem } from '../ecs/agentVisualSystems';
import { KinematicBodyComponent, RivalBrainComponent, TransformComponent } from '@metro/sim/ecs/components';
import { CameraRigComponent, MissionBeaconComponent, PlayerVisualComponent } from '../ecs/presentationComponents';
import { GhostPlaybackSystem, InputSystem, NetworkSyncSystem, RemoteCarLookup, WebGLRenderSystem } from '../ecs/systems';
import { AudioEngine, idleDrive, MixerChannel } from '../engine/audio';
import { GameInputController } from '../engine/input';
import { mat4, quat, vec3 } from '@metro/sim/engine/math';
import {
  createArrowMesh,
  createCockpitDashMesh,
  createCylinderMesh,
  createPedestrianMesh,
  createShadowBlobMesh,
  createVehicleBodyMesh,
  createWheelMesh,
} from '../engine/mesh';
import { ParticleSystem, WeatherMode } from '../engine/particles';
import { RaycastVehicle, VehicleStateSnapshot } from '@metro/sim/engine/physics';
import { GPUMesh, GraphicsQuality, RenderItem, TimeOfDay, WebGL2Renderer } from '../engine/renderer';
import { Camera, TransformNode } from '@metro/sim/engine/scene';
import { createProceduralTextures, ProceduralTextureSet } from '../engine/textures';
import { FixedTimestepLoop } from '../engine/time';
import type { GameEvents } from './events/gameEvents';
import { RealtimeClient } from '../network/RealtimeClient';
import { NetSessionParams, openRoomId, readNetSessionParams } from '../network/sessionParams';
import { OnlineRaceSync } from './onlineRace';
import { GhostChoice, TimeTrialSession } from './timeTrial';
import { PredictedCar } from '@metro/sim/sim/predictedCar';
import { Simulation } from '@metro/sim/sim/Simulation';
import { ProgressionService } from './services/ProgressionService';
import { DEFAULT_SETTINGS, SettingsService, WorldSettings } from './services/SettingsService';
import { buildTelemetry, computeGearAndRpm, GearReadout } from './telemetry';
import { createAgentDresser, createAgentVehicleMesh, wheelLayoutOf } from './agentVisuals';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { pedestrianMeshKey, populationPedestrianLooks, populationVehicles } from '@metro/sim/game/content/population';
import { ChaseCameraController } from './chaseCamera';
import { BACKEND_ENABLED } from '../config/runtime';
import { CityMapLayout, CityWorld, createCityWorld } from './cityBuilder';
import { getLevel, timeTrialTrack } from '@metro/sim/game/content/levels';
import { themeAtmosphere, themeGrade, themeTextureLooks } from './content/themeLooks';
import { getTheme, themeMapColors } from '@metro/sim/game/content/themes';
import { themeSoundResolver } from './content/sounds';
import { CitySelection, defaultCity } from './services/CityPreference';
import { AgentCrashEvent, AgentPropSmashEvent, HonkEvent } from '@metro/sim/ecs/events';
import { honkVolume } from '@metro/sim/game/honkRules';
import { collectWorldSounds, musicIntensity } from './worldSounds';
import { findStation } from './content/stations';
import { AudioPreference } from './services/AudioPreference';
import { NetPreference } from './services/NetPreference';
import { DifficultyTier, MissionManager, MissionProgressSnapshot } from '@metro/sim/game/missions';
import {
  CAR_CLASS_LABELS,
  findVehicleSpec,
  getVehicleArchetype,
  rosterOfClass,
  vehicleFitsClass,
  isKnownVehicleId,
  hexToRgb,
  VEHICLE_ROSTER,
  VehicleArchetypeId,
} from '@metro/sim/game/vehicles';

const SPLASH_TINT: [number, number, number, number] = [0.78, 0.9, 1.0, 0.85];
export type { MinimapAgentMarker, MinimapPeerPose, TelemetrySnapshot } from './telemetry';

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
  settings: WorldSettings;
}

/** Crashes between AI cars are heard within this many metres of the camera. */
const AGENT_CRASH_HEARING_M = 90;

/**
 * The browser client: the headless `Simulation` plus everything a player sees,
 * hears and touches (renderer, camera, particles, audio, input devices) and the
 * network and storage around it.
 */
export class GameWorld {
  /** The game itself; everything below only shows it or feeds it inputs. */
  public readonly sim: Simulation;
  public readonly renderer: WebGL2Renderer;
  public readonly input: GameInputController;
  public readonly camera: Camera;
  public readonly chaseCam: ChaseCameraController;
  /** The sim's city with its meshes: the same object as `sim.city`. */
  public readonly city: CityWorld;
  public readonly realtime: RealtimeClient;
  public readonly storage: StorageController;
  public readonly audio: AudioEngine;
  public readonly particles: ParticleSystem;

  private readonly textures: ProceduralTextureSet;
  private readonly loop: FixedTimestepLoop;
  private readonly renderSystem: WebGLRenderSystem;

  private readonly bodyMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  private readonly wheelMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  private readonly cockpitMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  private readonly shadowMesh: GPUMesh;
  private readonly arrowMesh: GPUMesh;
  private readonly beaconMesh: GPUMesh;
  private readonly playerVisual: PlayerVisualComponent;

  private readonly events: GameEvents;
  /** Room, callsign and colour from the URL (`bun run dev:mp` clients). */
  private readonly netParams: NetSessionParams;
  /** Follows the room's server-run race (grid, GO, back to the lobby). */
  public readonly onlineRace: OnlineRaceSync;
  private unsubscribeRace: (() => void) | null = null;
  /** The player's car predicted from its inputs, when the room's server runs the cars. */
  private prediction: PredictedCar | null = null;
  private readonly ghostPlayback: GhostPlaybackSystem;
  /** Time trials against ghosts, for the leaderboards (roadmap 3.7). */
  public readonly timeTrial: TimeTrialSession;
  private lastGhostChoice: GhostChoice | null = null;
  private stepsSinceInputSend = 0;

  /** HUD telemetry is published at this rate, independent of the frame rate. */
  private static readonly TELEMETRY_HZ = 15;
  private hudEmitAccum = 0;
  private sessionStartMs = Date.now();
  private lastFps = 60;
  private lastRpmNorm = 0.14;
  private impactSoundCooldown = 0;

  public readonly progression: ProgressionService;
  /** The level and theme this world was built from. */
  public readonly citySelection: CitySelection;
  public readonly settings: SettingsService;

  public get ecs() {
    return this.sim.ecs;
  }

  public get vehicle(): RaycastVehicle {
    return this.sim.vehicle;
  }

  public get missions(): MissionManager {
    return this.sim.missions;
  }

  private get elapsedTime(): number {
    return this.sim.elapsedTime;
  }

  private get topSpeedKmh(): number {
    return this.sim.topSpeedKmh;
  }

  constructor(canvas: HTMLCanvasElement, events: GameEvents, city: CitySelection = defaultCity()) {
    this.events = events;
    this.progression = new ProgressionService();
    this.citySelection = city;
    const level = getLevel(city.levelId);
    const theme = getTheme(city.themeId);

    this.renderer = new WebGL2Renderer(canvas);
    // The theme's sky, fog and colour grade (applied with the time of day by the settings).
    this.renderer.atmosphere = themeAtmosphere(theme);
    this.renderer.grade = themeGrade(theme);
    this.textures = createProceduralTextures(this.renderer.gl, themeTextureLooks(theme));
    this.renderer.adoptTextures(Object.values(this.textures));
    this.shadowMesh = this.renderer.uploadMesh(createShadowBlobMesh());

    this.sim = new Simulation({
      level,
      catalog: GAME_CONTENT,
      theme,
      vehicleId: this.activeVehicleId,
      dresser: (population) => {
        const vehicleMeshes = new Map<VehicleArchetypeId, GPUMesh>();
        for (const spec of populationVehicles(population)) {
          vehicleMeshes.set(spec.id, this.renderer.uploadMesh(createAgentVehicleMesh(spec)));
        }
        const pedestrianMeshes = new Map<string, GPUMesh>();
        for (const look of populationPedestrianLooks(population)) {
          const mesh = createPedestrianMesh(hexToRgb(look.shirt), { pants: hexToRgb(look.pants), skin: hexToRgb(look.skin), build: look.build });
          pedestrianMeshes.set(pedestrianMeshKey(look), this.renderer.uploadMesh(mesh));
        }
        return createAgentDresser({ vehicleMeshes, shadowMesh: this.shadowMesh, pedestrianMeshes, whiteTexture: this.textures.white });
      },
    });

    this.audio = new AudioEngine(themeSoundResolver(theme));
    this.particles = new ParticleSystem(this.renderer, this.textures.white, 260);
    this.input = new GameInputController();
    this.camera = new Camera();
    this.camera.far = 420;
    this.chaseCam = new ChaseCameraController();
    this.city = createCityWorld(this.renderer, this.textures, this.sim.city, themeMapColors(theme));

    this.netParams = readNetSessionParams(window.location.search);
    this.realtime = new RealtimeClient({
      enabled: BACKEND_ENABLED,
      // A URL's rtc=0/1 (dev:mp) wins for that tab; otherwise the player's setting, off by default.
      directLinks: this.netParams.rtc ?? this.netPreference.load().directLinks,
      levelId: city.levelId,
    });
    this.realtime.onAuthorityChanged = (authority) => this.setServerAuthority(authority === 'server');
    this.realtime.onOwnCarState = (car) => this.prediction?.onServerState(car);
    this.storage = new StorageController().registerAdapter(new IndexedDBAdapter('metro_rush_99_db', 3));
    if (BACKEND_ENABLED) {
      this.storage.registerAdapter(new HttpRemoteStorageAdapter('/api/storage'));
    }
    this.storage.registerAdapter(new MemoryAdapter());

    // Pre-build GPU meshes for every vehicle in the catalog
    for (const spec of VEHICLE_ROSTER) {
      this.bodyMeshes.set(spec.id, this.renderer.uploadMesh(createVehicleBodyMesh(spec.bodyStyle, spec.primaryColor, wheelLayoutOf(spec))));
      this.wheelMeshes.set(spec.id, this.renderer.uploadMesh(createWheelMesh(spec.wheelRadius, spec.wheelWidth)));
      this.cockpitMeshes.set(spec.id, this.renderer.uploadMesh(createCockpitDashMesh(spec.primaryColor)));
    }

    const remoteBodyMesh = this.renderer.uploadMesh(createVehicleBodyMesh('coupe', [1, 1, 1]));
    this.arrowMesh = this.renderer.uploadMesh(createArrowMesh([1.0, 0.82, 0.14]));
    this.beaconMesh = this.renderer.uploadMesh(
      createCylinderMesh(2.4, 0.2, 13.0, 6, [1.0, 0.78, 0.12], [1.0, 0.95, 0.45]),
    );

    // Mission beacon
    const beaconItem: RenderItem = {
      mesh: this.beaconMesh,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [1, 0.85, 0.2, 1],
      boundingCenter: vec3.create(),
      boundingScale: 1.5,
      castShadow: false,
    };
    this.ecs.addComponent(this.ecs.createEntity(), MissionBeaconComponent, new MissionBeaconComponent(beaconItem));

    this.missions.onCheckpointCleared = () => {
      this.audio.playCheckpoint(false);
      this.events.emit('CHECKPOINT_CLEARED', { missionId: this.missions.getCurrentMission().id });
    };
    this.missions.onMissionCompleted = (mission, elapsedSec, smashed, wonRace) => {
      this.audio.playCheckpoint(true);
      this.events.emit('MISSION_COMPLETED', { missionId: mission.id, kind: mission.kind, elapsedSec, wonRace });
      if (wonRace) this.progression.recordWin(mission.id, mission.kind);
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

    // The player's car as drawn: nodes and render items on the sim's player entity.
    const playerEntity = this.sim.playerEntity;
    const playerNode = this.ecs.requireComponent(playerEntity, TransformComponent).node;
    const bodyNode = new TransformNode();
    playerNode.addChild(bodyNode);
    const wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode] = [
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
    ];
    for (let i = 0; i < 4; i++) playerNode.addChild(wheelNodes[i]);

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
      castShadow: false,
    };
    const arrowRenderItem: RenderItem = {
      mesh: this.arrowMesh,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [1, 0.9, 0.2, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 1.8,
      castShadow: false,
    };
    const cockpitRenderItem: RenderItem = {
      mesh: this.cockpitMeshes.get(this.activeVehicleId)!,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 2.2,
      reflectStrength: 0.15,
      castShadow: false,
    };

    this.playerVisual = new PlayerVisualComponent(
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
      .addComponent(playerEntity, PlayerVisualComponent, this.playerVisual)
      .addComponent(playerEntity, CameraRigComponent, new CameraRigComponent(this.chaseCam));

    // Client systems around the sim's: input first, networking after the mission, then drawing.
    this.renderSystem = new WebGLRenderSystem(this.renderer, this.camera, this.particles, this.city);
    this.ghostPlayback = new GhostPlaybackSystem(
      {
        body: remoteBodyMesh,
        wheel: this.wheelMeshes.get('kestrel_gt')!,
        texture: this.textures.white,
      },
      this.remoteCarLook,
    );
    this.timeTrial = new TimeTrialSession({
      sim: this.sim,
      storage: this.storage,
      levelId: () => this.citySelection.levelId,
      track: (levelId) => timeTrialTrack(getLevel(levelId)),
      callsign: () => this.realtime.getStatus().callsign,
      backend: BACKEND_ENABLED,
      showGhost: (ghost) =>
        this.ghostPlayback.show(
          this.ecs,
          ghost ? { name: ghost.name, vehicleId: ghost.vehicleId, samples: ghostSamples(ghost.track) } : null,
        ),
      snapCamera: () => this.snapCamera(),
      online: () => navigator.onLine,
    });
    this.unsubscribeOutbox = this.timeTrial.outbox?.onReports((reports) => this.events.emit('RUNS_SYNCED', { reports })) ?? null;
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
          onHorn: () => this.audio.playHorn(0.9, 1.12),
          onShiftDown: () => this.shiftDown(),
          onToggleTransmission: () => this.toggleTransmission(),
          onToggleWideFov: () => this.toggleWideFov(),
          onToggleMinimap: () => this.events.emit('MINIMAP_TOGGLE_REQUESTED'),
          onToggleHeadlights: () => this.cycleHeadlights(),
          onCycleRadio: () => this.cycleRadio(),
        }),
      )
      .addFixedSystem(
        new NetworkSyncSystem(this.realtime, remoteBodyMesh, this.wheelMeshes.get('kestrel_gt')!, this.textures.white, () => this.activeVehicleId, this.remoteCarLook),
      )
      .addFixedSystem(this.ghostPlayback)
      .addRenderSystem(new AgentVisualSyncSystem())
      .addRenderSystem(new PoliceLightsSystem())
      .addRenderSystem(this.renderSystem);

    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
    this.settings = new SettingsService({
      renderer: this.renderer,
      vehicle: this.vehicle,
      traffic: this.sim.traffic,
      police: this.sim.police,
      camera: this.chaseCam,
      mirror: this.renderSystem,
      audio: {
        setMuted: (muted) => this.audio.setMuted(muted),
        unlock: () => this.audio.unlock(),
        setVolume: (channel, volume) => this.audio.setVolume(channel, volume),
        tuneRadio: (id) => this.audio.setStation(findStation(id)),
      },
      onAudioChanged: (s) => this.audioPreference.save(s),
      onResolutionChanged: () => this.handleResize(),
    }, { ...DEFAULT_SETTINGS, ...this.audioPreference.load() });

    this.onlineRace = new OnlineRaceSync({
      levelId: city.levelId,
      startMission: (id) => {
        this.timeTrial.stop();
        this.fitCarToMission(id);
        return this.sim.startMission(id);
      },
      holdAt: (pose) => this.sim.holdAt(pose),
      setAiRivals: (enabled) => {
        this.sim.rivals.enabled = enabled;
      },
      snapCamera: () => this.snapCamera(),
    });
    this.unsubscribeRace = this.realtime.subscribe((status) =>
      this.onlineRace.update(status.race, status.localPeerId),
    );

    this.loop = new FixedTimestepLoop(this.fixedUpdate, this.render);
  }

  /** Ready (or not) for the room's online race; picks the current mission first if no race is chosen yet. */
  public setRaceReady(ready: boolean): void {
    const race = this.realtime.getStatus().race;
    if (ready && !race?.missionId) this.selectRace(this.missions.getCurrentMission().id);
    // A class race: take a car of the class to the grid (the server checks it).
    const missionId = race?.missionId ?? this.missions.getCurrentMission().id;
    if (ready && race?.mode !== 'pursuit') this.fitCarToMission(missionId);
    this.realtime.setRaceReady(ready, this.citySelection.levelId, this.activeVehicleId);
  }

  /** Proposes a mission of this level as the room's next online race. */
  public selectRace(missionId: string): void {
    this.realtime.selectRace(this.citySelection.levelId, missionId);
  }

  /**
   * Proposes cops and robbers as the room's next game, starting from the
   * level's free-roam mission (nothing on the HUD but the chase), or the
   * current mission when the level has none.
   */
  public selectPursuit(): void {
    const venue = this.missions.list().find((m) => m.kind === 'cruise') ?? this.missions.getCurrentMission();
    this.realtime.selectRace(this.citySelection.levelId, venue.id, 'pursuit');
  }

  /** Hands the car's physics to the server (predicting it here meanwhile), or takes them back. */
  private setServerAuthority(on: boolean): void {
    if (on && !this.prediction) {
      // The server's car and a time trial's recording both want each step's inputs.
      this.timeTrial.stop();
      this.prediction = new PredictedCar(this.sim, () => ({
        levelId: this.citySelection.levelId,
        vehicleId: this.vehicle.config.archetypeId,
        grip: this.vehicle.weatherGripMultiplier,
        damageScale: this.vehicle.difficultyDamageScale,
        circuit: this.sim.city.circuitActive,
      }));
      this.realtime.predictionStats = this.prediction.stats;
      this.snapCamera();
    } else if (!on && this.prediction) {
      this.prediction.dispose();
      this.prediction = null;
      this.realtime.predictionStats = null;
    }
  }

  public get activeVehicleId(): VehicleArchetypeId {
    return this.progression.vehicleId;
  }

  public isVehicleUnlocked(id: VehicleArchetypeId): boolean {
    return this.progression.isVehicleUnlocked(id);
  }

  public selectVehicle(id: VehicleArchetypeId): void {
    if (!this.progression.selectVehicle(id)) return;
    const spec = getVehicleArchetype(id);
    this.vehicle.applyArchetype(spec);
    this.playerVisual.bodyRenderItem.mesh = this.bodyMeshes.get(spec.id)!;
    const wheelMesh = this.wheelMeshes.get(spec.id)!;
    for (let i = 0; i < 4; i++) {
      this.playerVisual.wheelRenderItems[i].mesh = wheelMesh;
    }
    this.playerVisual.cockpitRenderItem.mesh = this.cockpitMeshes.get(spec.id)!;
  }

  public toggleUnlockAllGarage(): void {
    this.progression.toggleUnlockAll();
  }

  public setTimeOfDay(tod: TimeOfDay): void {
    this.settings.setTimeOfDay(tod);
  }

  public setWeather(w: WeatherMode): void {
    this.settings.setWeather(w);
  }

  public cycleHeadlights(): void {
    this.settings.cycleHeadlights();
  }

  public setDifficulty(diff: DifficultyTier): void {
    this.sim.setDifficulty(diff);
  }

  public setTrafficDensity(d: number): void {
    this.settings.setTrafficDensity(d);
  }

  public setPoliceDensity(d: number): void {
    this.settings.setPoliceDensity(d);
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
    this.settings.toggleWideFov();
  }

  public toggleRearViewMirror(): void {
    this.settings.toggleRearViewMirror();
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.settings.setGraphicsQuality(quality);
  }

  public toggleMuteAudio(): void {
    this.settings.toggleMute();
  }

  public setVolume(channel: MixerChannel, volume: number): void {
    this.settings.setVolume(channel, volume);
  }

  public setRadioStation(stationId: string): void {
    this.settings.setRadioStation(stationId);
  }

  public cycleRadio(): void {
    this.settings.cycleRadio();
  }

  /**
   * The player's choice of direct WebRTC links to other players (Network tab),
   * remembered between sessions and applied at once.
   */
  public setDirectLinks(on: boolean): void {
    this.netPreference.save({ directLinks: on });
    this.realtime.setDirectLinks(on);
  }

  private readonly audioPreference = new AudioPreference();
  private readonly netPreference = new NetPreference();

  /** White bodies per car for other players and ghosts (tinted by their colour), made on first use. */
  private readonly remoteBodyMeshes = new Map<string, GPUMesh>();
  private readonly remoteCarLook: RemoteCarLookup = (vehicleId) => {
    const spec = findVehicleSpec(vehicleId);
    const wheel = spec && this.wheelMeshes.get(spec.id);
    if (!spec || !wheel) return null;
    const wheels = wheelLayoutOf(spec);
    let body = this.remoteBodyMeshes.get(spec.id);
    if (!body) {
      body = this.renderer.uploadMesh(createVehicleBodyMesh(spec.bodyStyle, [1, 1, 1], wheels));
      this.remoteBodyMeshes.set(spec.id, body);
    }
    return { body, wheel, wheels };
  };
  private lastPropsSmashed = 0;

  public getMapLayout(): CityMapLayout {
    return this.city.mapLayout;
  }

  private readonly unlockAudioHandler = (): void => {
    this.audio.unlock();
  };

  private stopped = false;
  /**
   * The room to join once started, set by `GameHost` before `start()`: the
   * room a rebuilt world was in, or the one a city change leads to. Null uses
   * the URL's `room`, else this city's open room.
   */
  public roomOnStart: string | null = null;
  private unsubscribeOutbox: (() => void) | null = null;
  private readonly flushOutbox = (): void => {
    const outbox = this.timeTrial.outbox;
    if (outbox && outbox.pending > 0 && navigator.onLine) void outbox.flush();
  };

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
      // Time trials won offline: send them now, and again whenever the network comes back.
      window.addEventListener('online', this.flushOutbox);
      this.flushOutbox();
      const { roomId, callsign: urlCallsign, color } = this.netParams;
      const room = this.roomOnStart ?? roomId ?? openRoomId(this.citySelection.levelId);
      this.realtime.connect(room, urlCallsign ?? callsign, color ?? [0.92, 0.22, 0.14]);
    });
  }

  public captureSessionState(): GameSessionState {
    const rivals = this.ecs.query(RivalBrainComponent, KinematicBodyComponent).map((id) => {
      const r = this.ecs.requireComponent(id, RivalBrainComponent);
      const body = this.ecs.requireComponent(id, KinematicBodyComponent).body;
      return {
        position: vec3.clone(body.position),
        headingRad: body.headingRad,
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
      settings: this.settings.snapshot(),
    };
  }

  /** Put a freshly built world back into a captured state. Call before start(). */
  public restoreSessionState(state: GameSessionState): void {
    this.sim.elapsedTime = state.elapsedTime;
    this.sessionStartMs = state.sessionStartMs;
    this.sim.topSpeedKmh = state.topSpeedKmh;

    if (isKnownVehicleId(state.vehicleId) && this.isVehicleUnlocked(state.vehicleId)) {
      this.selectVehicle(state.vehicleId);
    }

    this.missions.restore(state.mission);
    this.setDifficulty(state.mission.difficulty);
    this.city.setCircuitMode(this.missions.getCurrentMission().kind === 'circuit');
    this.vehicle.restore(state.vehicle);

    const rivals = this.ecs.query(RivalBrainComponent, KinematicBodyComponent);
    for (let i = 0; i < rivals.length && i < state.rivals.length; i++) {
      const r = this.ecs.requireComponent(rivals[i], RivalBrainComponent);
      const body = this.ecs.requireComponent(rivals[i], KinematicBodyComponent).body;
      const saved = state.rivals[i];
      vec3.copy(body.position, saved.position);
      body.headingRad = saved.headingRad;
      r.checkpointIndex = saved.checkpointIndex;
      r.lap = saved.lap;
      r.finished = saved.finished;
      r.clearRoute();
    }

    this.settings.restore(state.settings);
    // The restored vehicle state wins over whatever the setters above touched.
    this.vehicle.restore(state.vehicle);
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  /**
   * After a switch to another level: keep the player's car, difficulty and
   * world settings, but start the new level's first mission fresh.
   */
  public restorePreferences(state: GameSessionState): void {
    if (isKnownVehicleId(state.vehicleId) && this.isVehicleUnlocked(state.vehicleId)) {
      this.selectVehicle(state.vehicleId);
    }
    this.setDifficulty(state.mission.difficulty);
    this.settings.restore(state.settings);
  }

  public setPaused(paused: boolean): void {
    this.loop.setPaused(paused);
    if (paused) {
      this.audio.update(idleDrive(getVehicleArchetype(this.activeVehicleId).engineSound));
      this.audio.updateEmitters([]);
    }
  }

  public isPaused(): boolean {
    return this.loop.isPaused();
  }

  public stop(): void {
    this.stopped = true;
    window.removeEventListener('online', this.flushOutbox);
    this.unsubscribeOutbox?.();
    this.unsubscribeOutbox = null;
    this.unsubscribeRace?.();
    this.unsubscribeRace = null;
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

  /** Horns honked this step, nearest two only, panned and faded by where they are. */
  private playHorns(): void {
    const honks = this.ecs.events.read(HonkEvent);
    if (honks.length === 0) return;
    let played = 0;
    for (const h of [...honks].sort((a, b) => this.distanceTo(a) - this.distanceTo(b))) {
      const volume = honkVolume(this.distanceTo(h));
      if (volume <= 0 || played === 2) break;
      this.audio.playHorn(volume, h.pitch, { x: h.x, y: 1.2, z: h.z });
      played++;
    }
  }

  /** AI cars crashing into each other or knocking props over, nearest few to the camera, where they happen. */
  private playAgentCrashes(): void {
    const cam = this.camera.position;
    const near = <T extends { x: number; z: number }>(events: readonly T[], rangeM: number, max: number): T[] =>
      events
        .map((e) => ({ e, d: Math.hypot(e.x - cam.x, e.z - cam.z) }))
        .filter((c) => c.d <= rangeM)
        .sort((a, b) => a.d - b.d)
        .slice(0, max)
        .map((c) => c.e);
    for (const c of near(this.ecs.events.read(AgentCrashEvent), AGENT_CRASH_HEARING_M, 2)) {
      this.audio.playImpact(c.impactSpeed / 22, { x: c.x, y: c.y, z: c.z });
    }
    for (const p of near(this.ecs.events.read(AgentPropSmashEvent), AGENT_CRASH_HEARING_M * 0.7, 2)) {
      this.audio.playSmash({ x: p.x, y: p.y, z: p.z });
    }
  }

  private distanceTo(h: HonkEvent): number {
    return Math.hypot(h.x - this.vehicle.position.x, h.z - this.vehicle.position.z);
  }


  private splash(): void {
    const { x, z } = this.vehicle.position;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      this.particles.spawn(x, 0.3, z, Math.cos(a) * 4, 6 + (i % 4), Math.sin(a) * 4, 0.5, 0.5, 0.5, SPLASH_TINT, 0.9, -14);
    }
    this.audio.playSplash({ x, y: 0.3, z });
  }

  private snapCamera(): void {
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public resetVehicle(): void {
    if (this.onlineRace.blocksReset) return;
    this.sim.resetVehicle();
    this.snapCamera();
  }

  public startMission(id: string): void {
    this.timeTrial.stop();
    this.fitCarToMission(id);
    this.sim.startMission(id);
    this.snapCamera();
  }

  /**
   * A class race only takes cars of its class: if the current car isn't one,
   * switch to the first unlocked car of the class (every class has a starter)
   * and say so. Returns false when no car of the class is unlocked.
   */
  private fitCarToMission(missionId: string): boolean {
    const mission = this.missions.list().find((m) => m.id === missionId);
    const carClass = mission?.carClass;
    if (!carClass || vehicleFitsClass(this.activeVehicleId, carClass)) return true;
    const car = rosterOfClass(carClass).find((v) => this.isVehicleUnlocked(v.id));
    if (!car) return false;
    this.selectVehicle(car.id);
    this.events.emit('CAR_SWAPPED', { vehicleId: car.id, carName: car.name, classLabel: CAR_CLASS_LABELS[carClass], missionTitle: mission.title });
    return true;
  }

  public restartMission(): void {
    // Retry in a time trial is another time trial, against the same ghost.
    const trial = this.timeTrial.state;
    if (trial && this.lastGhostChoice) {
      this.startTimeTrial(trial.missionId, this.lastGhostChoice);
      return;
    }
    this.sim.restartMission();
    this.snapCamera();
  }

  public cycleMission(): void {
    this.timeTrial.stop();
    const m = this.sim.cycleMission();
    // Swapping cars keeps the car where it is: start again on the grid in the new one.
    if (m.carClass && !vehicleFitsClass(this.activeVehicleId, m.carClass) && this.fitCarToMission(m.id)) this.sim.restartMission();
    this.snapCamera();
  }

  /**
   * Races a mission alone against a ghost, for the leaderboard. Not while
   * the server runs the car (an online room with server authority) or an
   * online race is on.
   */
  public startTimeTrial(missionId: string, ghost: GhostChoice = { kind: 'personal' }): boolean {
    if (this.prediction || this.onlineRace.racing) return false;
    this.fitCarToMission(missionId);
    this.lastGhostChoice = ghost;
    return this.timeTrial.start(missionId, ghost);
  }

  public stopTimeTrial(): void {
    this.timeTrial.stop();
  }

  public resetArenaProps(): void {
    this.sim.resetArenaProps();
  }

  public cycleCamera(): void {
    this.settings.cycleCamera();
  }

  public toggleRetroMode(): void {
    this.settings.toggleRetroMode();
  }

  public toggleFog(): void {
    this.settings.toggleFog();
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

  private computeGearAndRpm(): GearReadout {
    return computeGearAndRpm(this.vehicle, this.input.getDriveInputs().throttle);
  }

  private readonly fixedUpdate = (dt: number): void => {
    this.impactSoundCooldown = Math.max(0, this.impactSoundCooldown - dt);

    const stepEvents = this.prediction ? this.prediction.step(dt) : this.sim.step(dt);
    this.timeTrial.afterStep();
    // Inputs go to the server 30 times a second, each batch repeating the last few.
    if (this.prediction && ++this.stepsSinceInputSend >= 2) {
      this.stepsSinceInputSend = 0;
      const batch = this.prediction.takeBatch();
      if (batch) this.realtime.sendInputs(batch);
    }
    this.playHorns();
    this.playAgentCrashes();
    if (stepEvents.splashed) this.splash();
    if (stepEvents.backOnBank) this.snapCamera();

    const speedMs = Math.abs(this.vehicle.forwardSpeedMs);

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
        const at = this.vehicle.lastImpactPoint;
        this.audio.playImpact(this.vehicle.lastImpactDeltaV / 22, at.x || at.y || at.z ? { x: at.x, y: at.y, z: at.z } : undefined);
        this.impactSoundCooldown = 0.14;
      }
    }

    this.particles.spawnWeatherAround(
      this.camera.position.x,
      this.camera.position.y,
      this.camera.position.z,
      this.settings.get().weather,
    );
    this.particles.update(dt);
    this.particles.upload(this.renderer);

    // 2. Audio: the player's car, props knocked over, the world around the camera, the radio.
    const drive = this.input.getDriveInputs();
    const v = this.vehicle;
    if (v.propsSmashed > this.lastPropsSmashed) this.audio.playSmash({ x: v.position.x, y: v.position.y, z: v.position.z });
    this.lastPropsSmashed = v.propsSmashed;
    this.audio.update({
      engine: getVehicleArchetype(this.activeVehicleId).engineSound,
      rpm: rpmNorm,
      throttle: drive.throttle,
      speedMs,
      skidding: v.isDrifting,
      surface: v.currentSurface,
      grounded: v.groundedCount > 0,
    });
    const cam = this.camera;
    this.audio.setListener(
      cam.position.x, cam.position.y, cam.position.z,
      cam.target.x - cam.position.x, cam.target.y - cam.position.y, cam.target.z - cam.position.z,
    );
    this.audio.updateEmitters(collectWorldSounds(this.ecs, cam.position.x, cam.position.y, cam.position.z, this.elapsedTime));
    this.audio.setMusicIntensity(musicIntensity(this.sim.anyPoliceChasing, speedMs));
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
    this.events.emit(
      'TELEMETRY',
      buildTelemetry({
        ecs: this.ecs,
        vehicle: this.vehicle,
        spec: getVehicleArchetype(this.activeVehicleId),
        gear: { gear: this.computeGearAndRpm().gear, rpmNorm: this.lastRpmNorm },
        settings: this.settings.get(),
        missions: this.missions,
        city: this.city,
        progression: this.progression,
        policeChasing: this.sim.anyPoliceChasing,
        sinking: this.sim.sinking,
        topSpeedKmh: this.topSpeedKmh,
        fps: this.lastFps,
        drawCalls: this.renderer.lastDrawCalls,
        timeTrial: this.timeTrial.state,
      }),
    );
  }
}

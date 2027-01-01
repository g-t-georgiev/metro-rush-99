import { type CarClass, levelVersion, ModularKitVariant, SURFACE_MATERIAL_SPECS, SurfaceMaterialID } from '@metro/content';
import { ghostSamples, racesOnline, RunRecordDTO } from '@metro/shared';
import {
  HttpRemoteStorageAdapter,
  IndexedDBAdapter,
  MemoryAdapter,
  StorageController,
  StorageDriverType,
} from '@metro/storage';
import { AgentVisualSyncSystem, PoliceLightsSystem } from '../ecs/agentVisualSystems';
import { createGateBarMesh, createGatePostMesh } from '../engine/gateMesh';
import { ExitGateSystem } from '../ecs/exitGateSystem';
import { GateMarkerSystem } from '../ecs/gateMarkerSystem';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { GATE_LOOK } from './content/gateLook';
import { ReplayParkedCars } from './replayParkedCars';
import { ReplayPeople } from './replayPeople';
import { ReplaySignalShow } from '@metro/sim/sim/replaySignals';
import { mostMarks, RaceGateMarks, walledAt } from './raceGateMarks';
import { HelicopterLookSystem } from '../ecs/helicopterLookSystem';
import { ActiveComponent, HelicopterComponent, KinematicBodyComponent, RivalBrainComponent, TransformComponent } from '@metro/sim/ecs/components';
import { CameraRigComponent, GateMarkerComponent, PlayerVisualComponent, RemoteVehicleComponent } from '../ecs/presentationComponents';
import { dressRemoteCar, GhostPlaybackSystem, InputSystem, NetworkSyncSystem, RemoteCarLookup, spawnRemoteCar, WebGLRenderSystem } from '../ecs/systems';
import { Haptics } from '../engine/haptics';
import { AudioEngine, idleDrive, MixerChannel } from '../engine/audio';
import type { WheelAudioSample } from '../engine/dynamicAudioDsp';
import { queryAcousticSpace } from '@metro/sim/game/acousticQuery';
import { GameInputController } from '../engine/input';
import { clamp, mat4, quat, vec3 } from '@metro/sim/engine/math';
import {
  createArrowMesh,
  createVehicleBodyMesh,
  createWheelMesh,
} from '../engine/mesh';
import { buildModularVehicleRig } from '../engine/modularVehicleRig';
import { FastTravelController } from './fastTravel';
import { ModularGpuRig, releaseModularGpuRig, VehicleRigPool } from './vehicleRigPool';
import { wheelLayoutOf, type RimFinish, type RimSpokeCount } from '../engine/vehicleMesh';
import { ParticleSystem, WeatherMode } from '../engine/particles';
import { SmokePuffs, type SmokeWake } from '../engine/smoke';
import { DecalRingBuffer } from '../engine/decalRingBuffer';
import type { TextureMipStreamer } from '../engine/mipStreamer';
import { DetachablePartKey, RaycastVehicle, type TransmissionMode, VehicleStateSnapshot, VehicleTuning } from '@metro/sim/engine/physics';
import { GPUMesh, GraphicsQuality, RenderItem, TimeOfDay, WebGL2Renderer } from '../engine/renderer';
import type { Steps } from '@metro/sim/engine/steps';
import { Camera, TransformNode } from '@metro/sim/engine/scene';
import type { ProceduralTextureSet } from '../engine/textures';
import { GpuTimer } from '../engine/gpuTimer';
import { FIXED_DT, FixedTimestepLoop } from '../engine/time';
import { VIBRATION } from './content/vibration';
import { SHARPNESS } from './content/sharpness';
import { isPhone } from '../config/device';
import { soundCosts } from './content/mixer';
import { CATCH_UP } from './content/catchUp';
import type { GameEvents } from './events/gameEvents';
import { RealtimeClient } from '../network/RealtimeClient';
import { NetSessionParams, openRoomId, readNetSessionParams } from '../network/sessionParams';
import { OnlineDuelSync, type PlayerNearby, playerNearby } from './onlineDuel';
import { OnlineRaceSync } from './onlineRace';
import { RACER_TUNING } from '@metro/sim/game/content/racerTuning';
import { onlineRacers, type Racer, RaceStandings, type StandingRow } from './raceStandings';
import { type MenuLock, menuLock } from './menuLock';
import { firstGates } from '@metro/sim/game/openOrder';
import { courseDistance } from '@metro/sim/game/raceGates';
import { GhostChoice, TimeTrialSession } from './timeTrial';
import { PredictedCar } from '@metro/sim/sim/predictedCar';
import { RaceReplayPlayer, ReplayCarPose, ReplayEventRecord } from '@metro/sim/sim/raceReplay';
import { showDamage } from '../ecs/wreckLook';
import { ReplayCameraDirector, ReplayCameraMode, ReplayShotKind } from '@metro/sim/sim/replayDirector';
import { Simulation } from '@metro/sim/sim/Simulation';
import { GarageSettingsService } from './services/GarageSettings';
import { BestRunStore } from './services/BestRunStore';
import { OwnRaces } from './services/OwnRaces';
import { isPlaytestUrl } from './content/playtest';
import { ProgressionService } from './services/ProgressionService';
import { DEFAULT_SETTINGS, SettingsService, WorldSettings } from './services/SettingsService';
import { buildTelemetry, computeGearAndRpm, GearReadout, type RaceInProgress, ReplayCarSummary } from './telemetry';
import type { AgentMeshes } from './agentMeshes';
import type { WorldParts } from './loading/worldParts';
import { ChaseCameraController } from './chaseCamera';
import { BOOST_LOOK } from './content/boostLook';
import { ANNOUNCER } from './content/announcer';
import { Announcer } from './announcer/Announcer';
import { AutoSharpness } from '../engine/autoSharpness';
import { DeviceSpeaker } from '../engine/speech';
import { ROAD_SPRAY } from './content/roadSpray';
import { SMOKE_LOOK } from './content/smokeLook';
import { RoadSpray } from './roadSpray';
import { LostWheelSystem } from '../ecs/lostWheelSystem';
import { DAMAGE_HANDLING } from '@metro/sim/game/content/damageHandling';
import { remoteLeads } from './remoteLeads';
import { SlipstreamWind } from './slipstreamWind';
import { clearShare } from './replayView';
import type { CarLook, Replay } from './replays/replayFile';
import { BoostLookSystem, wantsLessMotion } from '../ecs/boostLookSystem';
import { BACKEND_ENABLED } from '../config/runtime';
import { CityMapLayout, CityWorld } from './cityBuilder';
import { getLevel, timeTrialTrack } from '@metro/sim/game/content/levels';
import { getTheme } from '@metro/sim/game/content/themes';
import { themeSoundResolver } from './content/sounds';
import type { CitySelection } from './services/CityPreference';
import { AgentCrashEvent, AgentPropSmashEvent, HonkEvent, PoliceRadioEvent, PoliceSpottedEvent, ShoutEvent } from '@metro/sim/ecs/events';
import { PEOPLE_TUNING } from '@metro/sim/game/content/peopleTuning';
import { honkVolume } from '@metro/sim/game/honkRules';
import { placeNamed, PoliceRadioTalk } from './policeRadio';
import { POLICE_RADIO } from '@metro/sim/game/content/policeRadio';
import { StreetNames } from '@metro/sim/game/streetNames';
import { playerSmoke, policeSmoke, replayWreckSmoke, REWIND_PACE, rewindSmoke } from './damageSmoke';
import { collectWorldSounds, musicIntensity } from './worldSounds';
import { findStation } from './content/stations';
import { AudioPreference } from './services/AudioPreference';
import { GasPreference } from './services/GasPreference';
import { SignalPreference } from './services/SignalPreference';
import { FrameMeter } from './frameMeter';
import { FrameReadoutPreference } from './services/FrameReadoutPreference';
import { DrawnSizePreference } from './services/DrawnSizePreference';
import { PlaySettingsPreference } from './services/PlaySettingsPreference';
import { SpottedPreference } from './services/SpottedPreference';
import { PlayerSignalSystem } from '../ecs/playerSignalSystem';
import { DifficultyPreference } from './services/DifficultyPreference';
import { NetPreference } from './services/NetPreference';
import { closesStreets } from '@metro/sim/game/mission/blocks';
import { DifficultyTier, type MissionDefinition, MissionManager, MissionProgressSnapshot } from '@metro/sim/game/missions';
import { raceAfter, raceOptions, type RaceOptions, type RaceSetup } from '@metro/sim/game/raceSetup';
import {
  CAR_CLASS_LABELS,
  DEFAULT_VEHICLE_ID,
  findVehicleSpec,
  getVehicleArchetype,
  rosterOfClass,
  vehicleFitsClass,
  isKnownVehicleId,
  hexToRgb,
  VEHICLE_ROSTER,
  VehicleArchetypeId,
  VehicleArchetypeSpec,
} from '@metro/sim/game/vehicles';

const SPLASH_TINT: [number, number, number, number] = [0.78, 0.9, 1.0, 0.85];
const KIT_KEYS: readonly DetachablePartKey[] = ['frontBumper', 'rearBumper', 'spoiler', 'hood'];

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
/** The HUD's state comes many times a second; a longer gap was a pause, s. */
const ANNOUNCER_LOOK_SEC = 0.25;
/** One that took longer was a pause (a page out of sight), and no slow picture. */
const LONGEST_PICTURE_MS = 400;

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
  private readonly smoke = new SmokePuffs(SMOKE_LOOK);
  public readonly decals: DecalRingBuffer;

  private readonly mipStreamer: TextureMipStreamer;
  private readonly textures: ProceduralTextureSet;
  private readonly loop: FixedTimestepLoop;
  private readonly boostLook: BoostLookSystem;
  private readonly lostWheels: LostWheelSystem;
  private readonly roadSpray = new RoadSpray(ROAD_SPRAY);
  private readonly wind = new SlipstreamWind(BOOST_LOOK.slipstream.streaks);
  private readonly renderSystem: WebGLRenderSystem;

  private readonly wheelMeshes = new Map<VehicleArchetypeId, GPUMesh>();
  private readonly agentMeshes: AgentMeshes;
  public readonly rigPool: VehicleRigPool<ModularGpuRig>;
  private activeRigKey = '';
  public readonly fastTravel = new FastTravelController();
  private rewinding = false;
  private hudRewindHeld = false;
  private swapBannerTimer = 0;
  private pausedGhostTimer: number | null = null;
  private lastRoamerChallengeStatus: string | null = null;
  private readonly shadowMesh: GPUMesh;
  private readonly arrowMesh: GPUMesh;
  private readonly gateMeshes: Readonly<Record<'post' | 'bar' | 'finish', GPUMesh>>;
  private readonly playerVisual: PlayerVisualComponent;

  private readonly events: GameEvents;
  /** Room, callsign and colour from the URL (`bun run dev:mp` clients). */
  private readonly netParams: NetSessionParams;
  /** Follows the room's server-run race (grid, GO, back to the lobby). */
  public readonly onlineRace: OnlineRaceSync;
  /** The race with another player met on the road. */
  private readonly onlineDuel = new OnlineDuelSync(
    {
      ask: (peerId) => this.realtime.askDuel(peerId),
      answer: (yes, busy) => this.realtime.answerDuel(yes, busy),
      leave: () => this.realtime.leaveDuel(),
      onAsked: () => this.audio.playRaceOn(),
      onStart: ({ opponentName }) => {
        this.audio.playRaceOn();
        this.events.emit('STREET_RACE_STARTED', { name: opponentName });
        this.announcer.say('street-race');
      },
      onEnd: ({ outcome }) => {
        this.audio.playCheckpoint(outcome === 'won');
        // Nobody got there: no news.
        if (outcome === 'won' || outcome === 'lost') this.announcer.say(`street-${outcome}`);
      },
    },
    RACER_TUNING.duel.online.againSec,
  );
  private unsubscribeRace: (() => void) | null = null;
  /** The player's car predicted from its inputs, when the room's server runs the cars. */
  private prediction: PredictedCar | null = null;
  private readonly ghostPlayback: GhostPlaybackSystem;
  /** Time trials against ghosts, for the leaderboards (roadmap 3.7). */
  public readonly timeTrial: TimeTrialSession;
  /** The races the player drew in this city. */
  public readonly ownRaces: OwnRaces;
  /** Words what the police say. */
  private readonly policeTalk: PoliceRadioTalk;
  private readonly standings = new RaceStandings();
  private lastGhostChoice: GhostChoice | null = null;
  private stepsSinceInputSend = 0;

  /** HUD telemetry is published at this rate, independent of the frame rate. */
  private static readonly TELEMETRY_HZ = 15;
  private hudEmitAccum = 0;
  private sessionStartMs = Date.now();
  private lastFps = 60;
  private lastRpmNorm = 0.14;
  private impactSoundCooldown = 0;
  private mudGrime = 0;
  private readonly acousticFwdScratch = vec3.create();
  private readonly wheelAudioScratch: WheelAudioSample[] = [
    { grounded: false, isFront: true, isLeft: true, slipRatio: 0, slipAngleRad: 0, normalLoadN: 0, surfaceId: 'dry_asphalt' },
    { grounded: false, isFront: true, isLeft: false, slipRatio: 0, slipAngleRad: 0, normalLoadN: 0, surfaceId: 'dry_asphalt' },
    { grounded: false, isFront: false, isLeft: true, slipRatio: 0, slipAngleRad: 0, normalLoadN: 0, surfaceId: 'dry_asphalt' },
    { grounded: false, isFront: false, isLeft: false, slipRatio: 0, slipAngleRad: 0, normalLoadN: 0, surfaceId: 'dry_asphalt' },
  ];

  private replayPlayer: RaceReplayPlayer | null = null;
  /** The one being shown, with all it takes to keep or share it. */
  private shownReplay: Replay | null = null;
  /** The player's car is dressed up as the one in a kept replay. */
  private playerInCostume = false;
  private readonly replayDirector = new ReplayCameraDirector();
  private replayShotKind: ReplayShotKind = 'trackside';
  private replayFocusSlot = 0;
  private readonly replayEntities = new Map<number, number>();
  /** The police helicopter of the recording, if it has one. */
  private replayHelicopter: number | null = null;
  private readonly replayParked = new ReplayParkedCars();
  private readonly replayPeople = new ReplayPeople();
  private readonly replaySignals = new ReplaySignalShow();
  private readonly hiddenAiForReplay: Array<{ id: number; wasActive: boolean }> = [];
  private readonly replayOtherCarsScratch: ReplayCarPose[] = [];
  private replayLastDramaAt = -999;
  private preReplaySnapshot: VehicleStateSnapshot | null = null;
  private preReplayDetached: Record<DetachablePartKey, boolean> | null = null;
  private preReplayPos: { x: number; y: number; z: number } | null = null;
  private preReplayRot: { x: number; y: number; z: number; w: number } | null = null;
  private preReplayHeadlightPower = 0;
  private preReplayBrakingIntensity = 0;
  private replayCarsSummary: ReplayCarSummary[] = [];

  public readonly progression: ProgressionService;
  public readonly garage: GarageSettingsService;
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

  /** What the game's clock says in the picture: in a replay what it said on the drive, if that was recorded. */
  private get shownClock(): number {
    const { replayPlayer: replay } = this;
    return replay ? (replay.data.signals?.startSec ?? this.elapsedTime) + replay.currentTimeSec : this.elapsedTime;
  }

  private get topSpeedKmh(): number {
    return this.sim.topSpeedKmh;
  }

  /** `parts` come from `gameWorldSteps`; the world owns them from here on. */
  constructor(events: GameEvents, city: CitySelection, parts: WorldParts) {
    this.events = events;
    this.garage = new GarageSettingsService();
    this.citySelection = city;
    const theme = getTheme(city.themeId);
    ({
      progression: this.progression,
      renderer: this.renderer,
      mipStreamer: this.mipStreamer,
      textures: this.textures,
      shadowMesh: this.shadowMesh,
      agentMeshes: this.agentMeshes,
      sim: this.sim,
      city: this.city,
    } = parts);

    this.audio = new AudioEngine(themeSoundResolver(theme), soundCosts(isPhone()));
    this.particles = new ParticleSystem(this.renderer, this.textures.white, 260);
    this.decals = new DecalRingBuffer(this.renderer, this.textures.white, 240);
    this.input = new GameInputController();
    this.camera = new Camera();
    this.camera.far = 1800;
    this.chaseCam = new ChaseCameraController();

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

    this.rigPool = new VehicleRigPool<ModularGpuRig>(4, (rig) => releaseModularGpuRig(this.renderer, rig));

    // Pre-build wheel GPU meshes for remote cars & ghosts
    for (const spec of VEHICLE_ROSTER) {
      this.wheelMeshes.set(spec.id, this.renderer.uploadMesh(createWheelMesh(spec.wheelRadius, spec.wheelWidth)));
    }
    const activeSpec = getVehicleArchetype(this.activeVehicleId);
    const initialRig = this.getOrBuildPlayerRig(activeSpec, this.garage.getFor(activeSpec.id));

    const remoteBodyMesh = this.renderer.uploadMesh(createVehicleBodyMesh('coupe', [1, 1, 1]));
    this.arrowMesh = this.renderer.uploadMesh(createArrowMesh([1.0, 0.82, 0.14]));
    this.gateMeshes = { post: this.renderer.uploadMesh(createGatePostMesh()), bar: this.renderer.uploadMesh(createGateBarMesh(false)), finish: this.renderer.uploadMesh(createGateBarMesh(true)) };
    const gatesShown = Math.max(...this.missions.list().flatMap((m) => m.stages ?? [m]).map(mostMarks), 2);
    for (let i = 0; i < gatesShown; i++) {
      const { post, bar, finish } = this.gateMeshes;
      const part = (mesh: GPUMesh): RenderItem => ({
        mesh,
        texture: this.textures.white,
        worldMatrix: mat4.create(),
        tint: [1, 1, 1, 1],
        boundingCenter: vec3.create(),
        boundingScale: 1,
        castShadow: false,
      });
      this.ecs.addComponent(this.ecs.createEntity(), GateMarkerComponent, new GateMarkerComponent([part(post), part(post), part(bar)], bar, finish));
    }

    this.missions.onCheckpointCleared = () => {
      this.audio.playCheckpoint(false);
      this.events.emit('CHECKPOINT_CLEARED', { missionId: this.missions.getCurrentMission().id });
    };
    this.missions.onCourseNews = (news) => {
      if (news.what === 'slalom' || news.what === 'missed') this.audio.playSlalomGate(news.what === 'missed');
      else if (news.what === 'pit') this.audio.playCheckpoint(false);
      if (news.what !== 'slalom') this.events.emit('COURSE_NEWS', news);
    };
    this.missions.onSmallGoal = (news) => {
      if (news.state === 'done') this.audio.playCheckpoint(false);
      this.events.emit('SMALL_GOAL', news);
    };
    // A play-test drives a level that is still being drawn: nothing of it is kept.
    const track = timeTrialTrack(getLevel(this.citySelection.levelId));
    const playtest = typeof window !== 'undefined' && isPlaytestUrl(window.location.search);
    if (!playtest) this.missions.saveBestRuns(new BestRunStore(() => track));
    const { levelId } = this.citySelection;
    this.ownRaces = playtest ? new OwnRaces(levelId, this.city.roadGraph, null) : new OwnRaces(levelId, this.city.roadGraph);
    this.missions.ownRace = (id) => this.ownRaces.mission(id);
    this.policeTalk = new PoliceRadioTalk(new StreetNames(this.city.roadGraph), POLICE_RADIO, (id) => findVehicleSpec(id)?.name ?? POLICE_RADIO.names.car);
    this.missions.onChosen = (mission) => this.settings.setRaceWeather(mission.setup?.weather ?? null);
    this.missions.resumeAt = (mission) => this.progression.nextStep(mission);
    this.missions.onStepCompleted = (done, next) => {
      this.audio.playCheckpoint(true);
      this.progression.recordStep(done.id, done.stage!.id);
      this.events.emit('STEP_COMPLETED', { missionId: done.id, done: done.stage!.title, next: next.stage!.title });
      this.announcer.say('step-done');
    };
    this.missions.onMissionCompleted = (mission, elapsedSec, smashed, wonRace) => {
      this.audio.playCheckpoint(true);
      this.events.emit('MISSION_COMPLETED', { missionId: mission.id, kind: mission.kind, elapsedSec, wonRace });
      this.announcer.finished(wonRace, elapsedSec, mission.setup?.practice);
      if (mission.setup?.practice) return;
      // A race as the player wants it, or one they drew, could be made easier: only the city's standard ones count.
      if (wonRace && !mission.setup && !mission.own) {
        this.progression.recordWin(mission.id, mission.kind);
        this.progression.forgetSteps(mission.id);
        const reached = this.missions.smallGoals().filter(({ state }) => state === 'done');
        this.progression.recordSmallGoals(mission.id, reached.map(({ goal }) => goal.type));
      }
      void this.storage.saveRunRecord({
        id: `mission_${mission.id}_${Date.now()}`,
        playerName: `${this.realtime.getStatus().callsign} (${mission.title}${mission.setup ? ', own setup' : ''})`,
        roomId: this.realtime.getStatus().roomId,
        topSpeedKmh: this.topSpeedKmh,
        propsSmashed: smashed,
        durationSec: Math.max(1, Math.round(elapsedSec)),
        createdAt: Date.now(),
      });
    };

    // The player's car as drawn: articulated nodes (knuckles, wheels+rotors, calipers, suspension arms, kits, glass).
    const playerEntity = this.sim.playerEntity;
    const playerNode = this.ecs.requireComponent(playerEntity, TransformComponent).node;
    const bodyNode = new TransformNode();
    playerNode.addChild(bodyNode);
    const knuckleNodes: [TransformNode, TransformNode, TransformNode, TransformNode] = [
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
    ];
    const wheelNodes: [TransformNode, TransformNode, TransformNode, TransformNode] = [
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
    ];
    const suspensionArmNodes: [TransformNode, TransformNode, TransformNode, TransformNode] = [
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
      new TransformNode(),
    ];
    for (let i = 0; i < 4; i++) {
      playerNode.addChild(knuckleNodes[i]);
      knuckleNodes[i].addChild(wheelNodes[i]);
      playerNode.addChild(suspensionArmNodes[i]);
    }

    const bodyRenderItem: RenderItem = {
      mesh: initialRig.body,
      texture: this.textures.white,
      worldMatrix: bodyNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 2.8,
      reflectStrength: 0.42,
      materialKind: 'car_paint',
    };

    const glassRenderItem: RenderItem | null = initialRig.glass
      ? {
          mesh: initialRig.glass,
          texture: this.textures.white,
          worldMatrix: bodyNode.worldMatrix,
          tint: [1, 1, 1, 1],
          boundingCenter: vec3.clone(this.vehicle.position),
          boundingScale: 2.8,
          materialKind: 'glass',
          glassTint: initialRig.windowTint,
          castShadow: false,
        }
      : null;

    const wheelRenderItems = wheelNodes.map((wNode): RenderItem => ({
      mesh: initialRig.wheel,
      texture: this.textures.white,
      worldMatrix: wNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 1.5,
      materialKind: 'car_paint',
    })) as [RenderItem, RenderItem, RenderItem, RenderItem];

    const rotorRenderItems = wheelNodes.map((wNode): RenderItem => ({
      mesh: initialRig.rotor,
      texture: this.textures.white,
      worldMatrix: wNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 1.2,
      materialKind: 'brake_rotor',
      castShadow: false,
    })) as [RenderItem, RenderItem, RenderItem, RenderItem];

    const caliperRenderItems = knuckleNodes.map((kNode): RenderItem => ({
      mesh: initialRig.caliper,
      texture: this.textures.white,
      worldMatrix: kNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 1.0,
      materialKind: 'car_paint',
      castShadow: false,
    })) as [RenderItem, RenderItem, RenderItem, RenderItem];

    const suspensionArmRenderItems = suspensionArmNodes.map((aNode): RenderItem => ({
      mesh: initialRig.suspensionArm,
      texture: this.textures.white,
      worldMatrix: aNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 1.2,
      materialKind: 'standard',
      castShadow: false,
    })) as [RenderItem, RenderItem, RenderItem, RenderItem];

    const makeKitItem = (key: DetachablePartKey): RenderItem => ({
      mesh: initialRig.kits[key],
      texture: this.textures.white,
      worldMatrix: bodyNode.worldMatrix,
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 2.8,
      reflectStrength: 0.42,
      materialKind: 'car_paint',
    });
    const kitRenderItems: Record<DetachablePartKey, RenderItem> = {
      frontBumper: makeKitItem('frontBumper'),
      rearBumper: makeKitItem('rearBumper'),
      spoiler: makeKitItem('spoiler'),
      hood: makeKitItem('hood'),
    };

    const shadowRenderItem: RenderItem = {
      mesh: this.shadowMesh,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [0.25, 0.25, 0.3, 0.55],
      instanced: true,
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
      mesh: initialRig.cockpit,
      texture: this.textures.white,
      worldMatrix: mat4.create(),
      tint: [1, 1, 1, 1],
      boundingCenter: vec3.clone(this.vehicle.position),
      boundingScale: 2.2,
      reflectStrength: 0.15,
      materialKind: 'cockpit',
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
      {
        glassRenderItem,
        knuckleNodes,
        rotorRenderItems,
        caliperRenderItems,
        suspensionArmNodes,
        suspensionArmRenderItems,
        kitRenderItems,
      },
    );
    this.ecs
      .addComponent(playerEntity, PlayerVisualComponent, this.playerVisual)
      .addComponent(playerEntity, CameraRigComponent, new CameraRigComponent(this.chaseCam));

    // Client systems around the sim's: input first, networking after the mission, then drawing.
    this.lostWheels = new LostWheelSystem(
      () => this.sim.city,
      { mesh: this.wheelMeshes.get('kestrel_gt')!, radiusM: getVehicleArchetype('kestrel_gt').wheelRadius, texture: this.textures.white },
      DAMAGE_HANDLING.lostWheel,
      {
        broke: ({ x, y, z }) => {
          this.particles.spawnSparks(x, y, z, 10);
          this.audio.playSmash({ x, y, z });
        },
        scrapes: ({ x, y, z }) => this.particles.spawnSparks(x, y, z, 1),
      },
    );
    this.boostLook = new BoostLookSystem(this.renderer.speedBlur, BOOST_LOOK);
    const streetFinish = () => {
      const race = this.sim.getRoamerChallenge();
      return this.onlineDuel.finish ?? (race?.status === 'active' ? { x: race.finishX, z: race.finishZ } : null);
    };
    this.renderSystem = new WebGLRenderSystem(
      this.renderer,
      this.camera,
      this.particles,
      this.city,
      this.decals,
      streetFinish,
    );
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
    this.unsubscribeAnnouncer = this.events.on('TELEMETRY', (t) => {
      const now = performance.now();
      this.announcer.update(t, Math.min(ANNOUNCER_LOOK_SEC, (now - this.announcedAt) / 1000));
      this.announcedAt = now;
    });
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
          onHorn: () => {
            this.audio.playHorn(0.9, 1.12);
            const { position, rotation } = this.vehicle;
            const facing = quat.getForward(vec3.create(), rotation);
            this.ecs.events.send(HonkEvent, new HonkEvent(-1, position.x, position.z, 1.12, position.y, Math.atan2(-facing.x, -facing.z)));
            if (this.onlineDuel.asked) this.answerDuel(true);
            else if (!this.askPlayerNearby()) this.beginStreetRace();
          },
          onShiftDown: () => this.shiftDown(),
          onToggleTransmission: () => this.toggleTransmission(),
          onToggleWideFov: () => this.toggleWideFov(),
          onToggleMinimap: () => this.events.emit('MINIMAP_TOGGLE_REQUESTED'),
          onToggleHeadlights: () => this.cycleHeadlights(),
          onCycleRadio: () => this.cycleRadio(),
          onToggleRearViewMirror: () => this.toggleRearViewMirror(),
          onOpenWorldMap: () => this.events.emit('WORLD_MAP_REQUESTED'),
          onSignal: (dir) => this.playerSignals.press(dir),
        }, () => this.vehicle.forwardSpeedMs),
      )
      .addFixedSystem(
        new NetworkSyncSystem(
          this.realtime,
          remoteBodyMesh,
          this.wheelMeshes.get('kestrel_gt')!,
          this.textures.white,
          () => this.activeVehicleId,
          this.remoteCarLook,
          () => this.localGhostReason(),
          () => this.renderer.headlightPower > 0.05,
        ),
      )
      .addFixedSystem(this.ghostPlayback)
      .addRenderSystem(new AgentVisualSyncSystem())
      .addRenderSystem(new PoliceLightsSystem())
      .addRenderSystem(new HelicopterLookSystem())
      .addRenderSystem(new ExitGateSystem(this.city.exitGates, this.city.halfExtent - STREET_RULES.exits.openM - 10, () => this.replayPlayer !== null))
      .addRenderSystem(new GateMarkerSystem(new RaceGateMarks(this.city.roadGraph, GATE_LOOK.widestCorner, (x, z) => walledAt(this.city.spatialGrid, x, z)), GATE_LOOK, (x, z) => this.city.groundHeightAt(x, z), streetFinish))
      .addRenderSystem(this.lostWheels)
      .addRenderSystem(this.playerSignals)
      .addRenderSystem(this.boostLook)
      .addRenderSystem(this.renderSystem);

    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
    const { gearbox, ...playSettings } = this.playSettingsPreference.load();
    this.gearbox = gearbox;
    this.vehicle.transmissionMode = gearbox;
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
    }, { ...DEFAULT_SETTINGS, ...playSettings, ...this.audioPreference.load(), rearViewMirror: this.loadMirrorPreference(), signalMode: this.signalPreference.load(), touchGas: this.gasPreference.load(), spottedSiren: this.spottedPreference.load(), frameReadout: this.frameReadoutPreference.load(window.location.search) });
    this.meterFrames(this.settings.get().frameReadout);

    this.sim.setDifficulty(this.difficultyPreference.load());
    this.applyGarageCustomization(this.activeVehicleId);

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

    this.loop = new FixedTimestepLoop(this.step, this.draw, CATCH_UP, () => this.canPause);
  }

  /** Ready (or not) for the room's online race; picks the current race, or the city's first, if no race is chosen yet. */
  public setRaceReady(ready: boolean): void {
    const race = this.realtime.getStatus().race;
    const current = this.missions.getCurrentMission();
    const missionId = race?.missionId ?? (racesOnline(current) ? current : this.missions.list().find(racesOnline))?.id;
    if (ready && !race?.missionId && missionId) this.realtime.selectRace(this.citySelection.levelId, missionId, 'race', true);
    // A class race: take a car of the class to the grid (the server checks it).
    if (ready && missionId && race?.mode !== 'pursuit') this.fitCarToMission(missionId);
    this.realtime.setRaceReady(ready, this.citySelection.levelId, this.activeVehicleId);
  }

  /** Proposes a mission of this level as the room's next online race. */
  public selectRace(missionId: string): void {
    this.realtime.selectRace(this.citySelection.levelId, missionId);
  }

  /**
   * Proposes cops and robbers as the room's next game, from where free roam
   * starts (nothing on the HUD but the chase).
   */
  public selectPursuit(): void {
    this.realtime.selectRace(this.citySelection.levelId, this.missions.freeRoam.id, 'pursuit');
  }

  /** Hands the car's physics to the server (predicting it here meanwhile), or takes them back. */
  private setServerAuthority(on: boolean): void {
    if (on && !this.prediction) {
      // The server's car and a time trial's recording both want each step's inputs.
      this.timeTrial.stop();
      this.prediction = new PredictedCar(
        this.sim,
        () => ({
          levelId: this.citySelection.levelId,
          vehicleId: this.vehicle.config.archetypeId,
          grip: this.vehicle.weatherGripMultiplier,
          damageScale: this.vehicle.difficultyDamageScale,
          circuit: this.sim.city.circuitActive,
        }),
        () => ({
          ghost: this.localGhostCode(),
          hl: this.renderer.headlightPower > 0.05 ? 1 : 0,
        }),
      );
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

  /** The garage's choice; refused while `menuLock` holds. */
  public selectVehicle(id: VehicleArchetypeId): void {
    if (!this.menuLock) this.changeVehicle(id);
  }

  private changeVehicle(id: VehicleArchetypeId, options: { skipCut?: boolean } = {}): void {
    if (this.replayPlayer) this.exitReplayTheatre();
    if (!this.progression.selectVehicle(id)) return;
    const spec = getVehicleArchetype(id);
    this.vehicle.applyArchetype(spec);
    this.mudGrime = 0;
    this.playerVisual.bodyRenderItem.mudGrime = 0;
    this.applyGarageCustomization(spec.id);

    if (!options.skipCut) {
      const fwd = vec3.create();
      quat.getForward(fwd, this.vehicle.rotation);
      const yawRad = Math.atan2(-fwd.x, -fwd.z);
      this.vehicle.settleToGroundHeight(
        this.vehicle.position.x,
        this.vehicle.position.z,
        yawRad,
        (gx, gz, hy) => this.sim.city.groundHeightAt(gx, gz, hy),
        this.vehicle.position.y,
      );
      this.chaseCam.triggerSwapCut(0.68);
      this.particles.spawnSwapBurst(
        this.vehicle.position.x,
        this.vehicle.position.y,
        this.vehicle.position.z,
        spec.halfWidth,
        spec.halfLength,
      );
      this.audio.playSwapEffect();
      this.swapBannerTimer = 0.72;
    }

    this.emitTelemetry();
  }

  /**
   * Pre-warms a candidate vehicle's modular GPU rig in the bounded LRU pool and
   * preloads its engine sound bank while the player browses the Garage.
   */
  public prewarmVehicle(id: VehicleArchetypeId): void {
    if (!isKnownVehicleId(id)) return;
    const spec = getVehicleArchetype(id);
    const custom = this.garage.getFor(spec.id);
    const key = this.rigKeyFor(spec, custom);
    this.rigPool.prewarm(key, () => this.buildGpuRig(spec, custom), this.activeRigKey);
    this.audio.preloadSound(spec.engineSound);
  }

  private rigKeyFor(spec: VehicleArchetypeSpec, custom: CarLook): string {
    return `${spec.id}|${custom.paintHex ?? 'stock'}|${custom.hasStripes ? 1 : 0}|${custom.rimFinish}|${custom.rimSpokes}|${custom.kits.frontBumper}:${custom.kits.rearBumper}:${custom.kits.spoiler}:${custom.kits.hood}`;
  }

  private buildGpuRig(spec: VehicleArchetypeSpec, custom: CarLook): ModularGpuRig {
    const rgb = custom.paintHex ? hexToRgb(custom.paintHex) : spec.primaryColor;
    const rig = buildModularVehicleRig(spec, {
      primaryColor: rgb,
      hasStripes: custom.hasStripes,
      rimFinish: custom.rimFinish,
      rimSpokes: custom.rimSpokes,
      kitOverrides: custom.kits,
      separateGlass: true,
    });
    return {
      body: this.renderer.uploadMesh(rig.chassisBody),
      glass: rig.windowGlass ? this.renderer.uploadMesh(rig.windowGlass) : null,
      cockpit: this.renderer.uploadMesh(rig.interiorCockpit),
      wheel: this.renderer.uploadMesh(rig.wheels[0].tireAndRim),
      rotor: this.renderer.uploadMesh(rig.wheels[0].brakeRotor),
      caliper: this.renderer.uploadMesh(rig.wheels[0].brakeCaliper),
      suspensionArm: this.renderer.uploadMesh(rig.wheels[0].suspensionArm),
      kits: {
        frontBumper: this.renderer.uploadMesh(rig.swappableParts.frontBumper.mesh),
        rearBumper: this.renderer.uploadMesh(rig.swappableParts.rearBumper.mesh),
        spoiler: this.renderer.uploadMesh(rig.swappableParts.spoiler.mesh),
        hood: this.renderer.uploadMesh(rig.swappableParts.hood.mesh),
      },
      windowTint: rig.windowTint,
    };
  }

  private getOrBuildPlayerRig(spec: VehicleArchetypeSpec, custom: CarLook): ModularGpuRig {
    const key = this.rigKeyFor(spec, custom);
    const gpuRig = this.rigPool.acquire(key, () => this.buildGpuRig(spec, custom), this.activeRigKey);
    this.activeRigKey = key;
    return gpuRig;
  }

  private applyGarageCustomization(id: VehicleArchetypeId): void {
    const spec = getVehicleArchetype(id);
    const custom = this.garage.getFor(spec.id);
    this.vehicle.applyTuning(spec, custom.tuning);
    this.showPlayerCar(spec, custom);
  }

  private showPlayerCar(spec: VehicleArchetypeSpec, look: CarLook): void {
    const gpuRig = this.getOrBuildPlayerRig(spec, look);
    this.playerVisual.wheelLayout = wheelLayoutOf(spec);
    this.playerVisual.bodyRenderItem.mesh = gpuRig.body;
    this.playerVisual.cockpitRenderItem.mesh = gpuRig.cockpit;
    if (this.playerVisual.glassRenderItem && gpuRig.glass) {
      this.playerVisual.glassRenderItem.mesh = gpuRig.glass;
      this.playerVisual.glassRenderItem.glassTint = gpuRig.windowTint;
    }
    for (let i = 0; i < 4; i++) {
      this.playerVisual.wheelRenderItems[i].mesh = gpuRig.wheel;
      if (this.playerVisual.rotorRenderItems) this.playerVisual.rotorRenderItems[i].mesh = gpuRig.rotor;
      if (this.playerVisual.caliperRenderItems) this.playerVisual.caliperRenderItems[i].mesh = gpuRig.caliper;
      if (this.playerVisual.suspensionArmRenderItems) {
        this.playerVisual.suspensionArmRenderItems[i].mesh = gpuRig.suspensionArm;
      }
    }
    if (this.playerVisual.kitRenderItems) {
      for (const k of KIT_KEYS) {
        this.playerVisual.kitRenderItems[k].mesh = gpuRig.kits[k];
      }
    }
  }

  public setVehiclePaint(paintHex: string | null, vehicleId = this.activeVehicleId): void {
    this.garage.setPaint(vehicleId, paintHex);
    if (vehicleId === this.activeVehicleId) {
      this.applyGarageCustomization(vehicleId);
      this.emitTelemetry();
    }
  }

  public setVehicleRimFinish(rimFinish: RimFinish, vehicleId = this.activeVehicleId): void {
    this.garage.setRimFinish(vehicleId, rimFinish);
    if (vehicleId === this.activeVehicleId) {
      this.applyGarageCustomization(vehicleId);
      this.emitTelemetry();
    }
  }

  public setVehicleRimSpokes(rimSpokes: RimSpokeCount, vehicleId = this.activeVehicleId): void {
    this.garage.setRimSpokes(vehicleId, rimSpokes);
    if (vehicleId === this.activeVehicleId) {
      this.applyGarageCustomization(vehicleId);
      this.emitTelemetry();
    }
  }

  public setVehicleHasStripes(hasStripes: boolean, vehicleId = this.activeVehicleId): void {
    this.garage.setHasStripes(vehicleId, hasStripes);
    if (vehicleId === this.activeVehicleId) {
      this.applyGarageCustomization(vehicleId);
      this.emitTelemetry();
    }
  }

  public setVehicleKit(slot: DetachablePartKey, variant: ModularKitVariant, vehicleId = this.activeVehicleId): void {
    this.garage.setKitPart(vehicleId, slot, variant);
    if (vehicleId === this.activeVehicleId) {
      this.applyGarageCustomization(vehicleId);
      this.emitTelemetry();
    }
  }

  public setVehicleTuning(patch: Partial<VehicleTuning>, vehicleId = this.activeVehicleId): void {
    this.garage.setTuning(vehicleId, patch);
    if (vehicleId === this.activeVehicleId) {
      const spec = getVehicleArchetype(vehicleId);
      this.vehicle.applyTuning(spec, this.garage.getFor(vehicleId).tuning);
      this.emitTelemetry();
    }
  }

  public resetVehicleTuning(vehicleId = this.activeVehicleId): void {
    this.garage.resetTuning(vehicleId);
    if (vehicleId === this.activeVehicleId) {
      const spec = getVehicleArchetype(vehicleId);
      this.vehicle.applyTuning(spec, this.garage.getFor(vehicleId).tuning);
      this.emitTelemetry();
    }
  }

  /** Why there is no car change, repair or fast travel just now, or null. */
  public get menuLock(): MenuLock | null {
    return menuLock({
      missionKind: this.missions.getCurrentMission().kind,
      missionStatus: this.missions.state,
      onlineRacing: this.onlineRace.racing,
      streetRacing: this.onlineDuel.racing || this.sim.getRoamerChallenge()?.status === 'active',
      chased: this.sim.police.anyChasing,
    });
  }

  public repairVehicle(): void {
    if (this.menuLock) return;
    this.vehicle.repairAll();
    this.mudGrime = 0;
    this.playerVisual.bodyRenderItem.mudGrime = 0;
    this.emitTelemetry();
  }

  public toggleUnlockAllGarage(): void {
    this.progression.toggleUnlockAll();
    this.emitTelemetry();
  }

  public setTimeOfDay(tod: TimeOfDay): void {
    this.settings.setTimeOfDay(tod);
  }

  public setWeather(w: WeatherMode): void {
    this.settings.setWeather(w);
  }

  public cycleHeadlights(): void {
    this.settings.cycleHeadlights();
    this.keepPlaySettings();
  }

  public setDifficulty(diff: DifficultyTier): void {
    this.sim.setDifficulty(diff);
    this.difficultyPreference.save(diff);
    this.emitTelemetry();
  }

  public setTrafficDensity(d: number): void {
    this.settings.setTrafficDensity(d);
  }

  public setPoliceDensity(d: number): void {
    this.settings.setPoliceDensity(d);
  }

  public toggleTransmission(): void {
    const next = this.vehicle.transmissionMode === 'auto' ? 'manual' : 'auto';
    if (next === 'auto') this.sim.stickShiftMode = false;
    this.vehicle.transmissionMode = next;
    this.gearbox = next;
    this.vehicle.manualGear = 1;
    this.keepPlaySettings();
    this.emitTelemetry();
  }

  public setStickShiftMode(on: boolean): void {
    this.sim.setStickShiftMode(on);
    this.emitTelemetry();
  }

  public shiftUp(): void {
    this.vehicle.shiftUp();
  }

  public shiftDown(): void {
    this.vehicle.shiftDown();
  }

  public toggleWideFov(): void {
    this.settings.toggleWideFov();
    this.keepPlaySettings();
  }

  public toggleRearViewMirror(): void {
    this.settings.toggleRearViewMirror();
    this.saveMirrorPreference(this.settings.get().rearViewMirror);
  }

  public toggleSignalMode(): void {
    this.settings.toggleSignalMode();
    this.signalPreference.save(this.settings.get().signalMode);
  }

  public toggleTouchGas(): void {
    this.settings.toggleTouchGas();
    this.gasPreference.save(this.settings.get().touchGas);
  }

  public toggleVibration(): void {
    this.settings.toggleVibration();
    this.keepPlaySettings();
  }

  /** Whether this device can shake at all. */
  public get canVibrate(): boolean {
    return this.haptics.available && !this.lessMotion;
  }

  public toggleSpottedSiren(): void {
    this.settings.toggleSpottedSiren();
    this.spottedPreference.save(this.settings.get().spottedSiren);
  }

  public toggleFrameReadout(): void {
    this.settings.toggleFrameReadout();
    const { frameReadout } = this.settings.get();
    this.frameReadoutPreference.save(frameReadout);
    this.meterFrames(frameReadout);
  }

  private meterFrames(on: boolean): void {
    this.meter?.gpu.dispose();
    this.meter = on ? { frames: new FrameMeter(), gpu: new GpuTimer(this.renderer.gl) } : null;
    this.ecs.probe = this.meter?.frames ?? null;
  }

  private loadMirrorPreference(): boolean {
    try {
      const raw = window.localStorage.getItem('metro_rush_99_mirror_v1');
      if (raw === '0' || raw === 'false') return false;
      if (raw === '1' || raw === 'true') return true;
    } catch {
      // Ignore storage errors
    }
    return DEFAULT_SETTINGS.rearViewMirror;
  }

  private saveMirrorPreference(enabled: boolean): void {
    try {
      window.localStorage.setItem('metro_rush_99_mirror_v1', enabled ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.settings.setGraphicsQuality(quality);
    this.keepPlaySettings();
  }

  public toggleSharpness(): void {
    this.settings.toggleSharpness();
    this.keepPlaySettings();
  }

  private readonly autoSharpness = new AutoSharpness(SHARPNESS);
  private readonly drawnSize = new DrawnSizePreference();
  /** The quality that the size drawn at was found for, and that size as it was last kept. */
  private sizedFor: GraphicsQuality | null = null;
  private keptSize = 1;
  private drawnAt = 0;
  private stepMs = 0;

  /** After each picture: tells what it cost, and draws the next ones at the size that suits this device. */
  private keepSharpness(drawMs: number, now: number): void {
    const { renderer, autoSharpness } = this;
    const { sharpness, retroMode, graphicsQuality } = this.settings.get();
    const auto = sharpness === 'auto' && !retroMode;
    if (this.sizedFor !== graphicsQuality) {
      this.sizedFor = graphicsQuality;
      this.keptSize = this.drawnSize.load(graphicsQuality) ?? autoSharpness.share;
      autoSharpness.startAt(this.keptSize);
    }
    const tookMs = now - this.drawnAt;
    this.drawnAt = now;
    const workMs = this.stepMs + drawMs;
    this.stepMs = 0;
    // A menu, or a page that was out of sight, says nothing about driving.
    if (auto && !this.loop.isPaused() && tookMs < LONGEST_PICTURE_MS) autoSharpness.frame(tookMs, workMs);
    else autoSharpness.forget();
    if (auto && autoSharpness.provenShare !== this.keptSize) {
      this.keptSize = autoSharpness.provenShare;
      this.drawnSize.save(graphicsQuality, this.keptSize);
    }
    const share = auto ? autoSharpness.share : 1;
    if (share === renderer.sharpness) return;
    renderer.sharpness = share;
    this.resizeNext = true;
  }

  /** Another size empties the picture, so it is set right before the next one is drawn. */
  private resizeNext = false;

  private keepPlaySettings(): void {
    this.playSettingsPreference.save({ ...this.settings.get(), gearbox: this.gearbox });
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

  public togglePoliceRadio(): void {
    this.settings.togglePoliceRadio();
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
  /** Talks about what happens, with the device's own voice. */
  public readonly announcer = new Announcer(ANNOUNCER, new DeviceSpeaker(), {
    volume: () => {
      const { volumes, audioMuted } = this.settings.get();
      return audioMuted ? 0 : volumes.master * volumes.voice;
    },
    setMusicShare: (share) => this.audio.setMusicShare(share),
  });
  private unsubscribeAnnouncer: (() => void) | null = null;
  private announcedAt = performance.now();
  private readonly haptics = new Haptics(VIBRATION);
  private readonly lessMotion = wantsLessMotion();
  private readonly signalPreference = new SignalPreference();
  private readonly playSettingsPreference = new PlaySettingsPreference();
  /** The player's own choice: a stick shift event has the car in manual without it. */
  private gearbox: TransmissionMode;
  private readonly gasPreference = new GasPreference();
  private readonly spottedPreference = new SpottedPreference();
  private readonly frameReadoutPreference = new FrameReadoutPreference();
  /** Only while the read-out of what a frame costs is on. */
  private meter: { frames: FrameMeter; gpu: GpuTimer } | null = null;
  private readonly playerSignals = new PlayerSignalSystem(() => this.settings.get().signalMode);
  private readonly netPreference = new NetPreference();
  private readonly difficultyPreference = new DifficultyPreference();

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
    this.announcer.unlock();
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

  /** Draws one frame without moving anything: what a first draw costs is paid behind the loading screen. */
  public drawOnce(): void {
    this.handleResize();
    this.ecs.stepRender(1, 0, this.elapsedTime);
  }

  public start(): void {
    this.stopped = false;
    this.input.attach();
    window.addEventListener('pointerdown', this.unlockAudioHandler, { passive: true });
    window.addEventListener('keydown', this.unlockAudioHandler, { passive: true });
    this.handleResize();
    // The first picture comes with its read-outs.
    this.emitTelemetry();
    this.loop.start();

    void this.storage.connect('indexeddb', ['memory']).then(async () => {
      // The world may be torn down during any of this: nothing more to read or save then.
      if (this.stopped) return;
      const existingProfile = await this.storage.getProfile('local-driver');
      const callsign = existingProfile?.callsign ?? 'Kestrel-01';
      if (this.stopped) return;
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
    if (this.replayPlayer) this.exitReplayTheatre();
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
      this.changeVehicle(state.vehicleId, { skipCut: true });
    }

    this.missions.restore(state.mission);
    this.setDifficulty(state.mission.difficulty);
    this.city.setCircuitMode(this.missions.eventRunning && closesStreets(this.missions.getCurrentMission()));
    this.vehicle.restore(state.vehicle);

    const rivals = this.ecs.query(RivalBrainComponent, KinematicBodyComponent);
    for (let i = 0; i < rivals.length && i < state.rivals.length; i++) {
      const r = this.ecs.requireComponent(rivals[i], RivalBrainComponent);
      const body = this.ecs.requireComponent(rivals[i], KinematicBodyComponent).body;
      const saved = state.rivals[i];
      vec3.copy(body.position, saved.position);
      body.headingRad = saved.headingRad;
      r.checkpointIndex = saved.checkpointIndex;
      // Rivals take them as listed.
      r.taken = firstGates(saved.checkpointIndex);
      r.lap = saved.lap;
      r.finished = saved.finished;
      r.clearRoute();
    }

    this.settings.restore(state.settings);
    // The restored vehicle state wins over whatever the setters above touched.
    this.vehicle.restore(state.vehicle);
    this.sim.showPlayerWhereItIs();
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  /**
   * After a switch to another level: keep the player's car, difficulty and
   * world settings, but start the new level's first mission fresh.
   */
  public restorePreferences(state: GameSessionState): void {
    if (isKnownVehicleId(state.vehicleId) && this.isVehicleUnlocked(state.vehicleId)) {
      this.changeVehicle(state.vehicleId, { skipCut: true });
    }
    this.setDifficulty(state.mission.difficulty);
    this.settings.restore(state.settings);
  }

  /** The button to race whoever is near, with a honk: another player is asked, a street racer comes along at once. */
  public raceNearby(): boolean {
    const begun = this.askPlayerNearby() || this.beginStreetRace();
    if (begun) this.audio.playHorn(0.95, 1.12);
    return begun;
  }

  /** The player's answer to another one who asks for a race. */
  public answerDuel(yes: boolean): void {
    this.onlineDuel.answer(yes);
  }

  /** Nothing keeps the player from a race met on the road: no event, no other race, no replay. */
  private get freeToRace(): boolean {
    return (
      !this.missions.eventRunning && !this.onlineRace.racing && !this.replayPlayer && !this.fastTravel.active && this.timeTrial.state === null && this.sim.getRoamerChallenge()?.status !== 'active'
    );
  }

  private get playerNearby(): PlayerNearby | null {
    if (!this.freeToRace || this.realtime.alone) return null;
    const now = performance.now();
    return playerNearby(this.ecs, this.vehicle.position, RACER_TUNING.duel.online.inviteM, (peerId) => this.onlineDuel.canAsk(peerId, now));
  }

  private askPlayerNearby(): boolean {
    const near = this.playerNearby;
    return near !== null && this.onlineDuel.ask(near.peerId, performance.now());
  }

  /** Races the street racer nearby, if there is one: a rising tone and who it is against. */
  private beginStreetRace(): boolean {
    if (this.onlineDuel.racing || !this.sim.triggerNearestRoamerChallenge()) return false;
    const race = this.sim.getRoamerChallenge();
    if (!race) return false;
    this.audio.playRaceOn();
    this.events.emit('STREET_RACE_STARTED', { name: race.roamerName });
    this.announcer.say('street-race');
    this.emitTelemetry();
    return true;
  }

  private localGhostReason(): 'menu' | 'speedzone' | null {
    if (this.isPaused()) return 'menu';
    if (this.fastTravel.active || this.rewinding || this.swapBannerTimer > 0) return 'speedzone';
    return null;
  }

  private localGhostCode(): 0 | 1 | 2 {
    const reason = this.localGhostReason();
    return reason === 'menu' ? 1 : reason === 'speedzone' ? 2 : 0;
  }

  private sendLocalGhostSnapshot(reason: 'menu' | 'speedzone'): void {
    if (this.prediction) {
      const batch = this.prediction.takeBatch(reason === 'menu' ? 1 : 2);
      if (batch) this.realtime.sendInputs(batch);
      return;
    }
    const status = this.realtime.getStatus();
    const v = this.vehicle;
    this.realtime.broadcastTelemetry({
      name: status.callsign,
      color: [0.92, 0.22, 0.14],
      position: { x: v.position.x, y: v.position.y, z: v.position.z },
      rotation: { x: v.rotation.x, y: v.rotation.y, z: v.rotation.z, w: v.rotation.w },
      velocity: { x: v.velocity.x, y: v.velocity.y, z: v.velocity.z },
      angularVelocity: { x: v.angularVelocity.x, y: v.angularVelocity.y, z: v.angularVelocity.z },
      steerRad: (v.wheels[0].steerAngle + v.wheels[1].steerAngle) * 0.5,
      wheelSpinRad: v.wheels[2].spinAngle,
      headlights: this.renderer.headlightPower > 0.05,
      ghosted: true,
      ghostReason: reason,
      speedKmh: Math.round(Math.abs(v.forwardSpeedMs) * 3.6),
      isDrifting: v.isDrifting,
      vehicleId: this.activeVehicleId,
      propsSmashed: v.propsSmashed,
      seq: Math.floor(performance.now()),
      timestamp: Date.now(),
    });
  }

  /** The menu takes the keys and pedals; if the world goes on, the car brakes to a stop by itself. */
  public setMenuOpen(open: boolean): void {
    this.input.setSuspended(open);
    if (open) this.hudRewindHeld = false;
  }

  /** The world only stops for a menu when nobody else is in it. */
  public get canPause(): boolean {
    return this.realtime.alone && !this.onlineRace.racing;
  }

  public setPaused(paused: boolean): void {
    if (paused === this.loop.isPaused()) return;
    this.loop.setPaused(paused);
    if (paused) {
      this.announcer.hush();
      // No more steps to hand on: the car idles and the city goes quiet right now.
      this.audio.update(idleDrive(getVehicleArchetype(this.activeVehicleId).engineSound));
      this.audio.applyMix();
      this.audio.updateEmitters([]);
      this.worldHeard = false;
      this.sendLocalGhostSnapshot('menu');
      if (this.pausedGhostTimer === null) {
        this.pausedGhostTimer = window.setInterval(() => this.sendLocalGhostSnapshot('menu'), 250);
      }
    } else if (this.pausedGhostTimer !== null) {
      window.clearInterval(this.pausedGhostTimer);
      this.pausedGhostTimer = null;
    }
  }

  public isPaused(): boolean {
    return this.loop.isPaused();
  }

  public setHudRewindHeld(held: boolean): void {
    this.hudRewindHeld = held;
  }

  public get canRewind(): boolean {
    return !this.replayPlayer && !this.prediction && !this.onlineRace.racing && !this.onlineDuel.racing && !this.fastTravel.active && !this.sim.busted && this.sim.rewind.availableSeconds > 0.15;
  }

  /** Whether a replay can be shown now: a kept one, or that of the drive so far (`canOpenReplayTheatre`). */
  public get canWatchReplays(): boolean {
    return !this.prediction && !this.onlineRace.racing && !this.onlineDuel.racing && !this.fastTravel.active && !this.rewinding && !this.sim.busted;
  }

  public get canOpenReplayTheatre(): boolean {
    return (
      this.canWatchReplays &&
      this.sim.raceReplay.recordedFrameCount >= 2 &&
      this.sim.raceReplay.currentDurationSec >= 0.25
    );
  }

  /** The replay on the screen, to keep or to share. */
  public get currentReplay(): Replay | null {
    return this.shownReplay;
  }

  /** Shows a kept replay of this city, or without one that of the drive so far. */
  public enterReplayTheatre(kept?: Replay): boolean {
    if (this.replayPlayer || !(kept ? this.canWatchReplays && kept.info.levelId === this.citySelection.levelId : this.canOpenReplayTheatre)) return false;
    const replay = kept ?? this.driveSoFar();
    const { recording } = replay;
    if (recording.frameCount < 2 || recording.durationSec < 0.2) return false;
    this.shownReplay = replay;

    this.sim.replayRecordingSuspended = true;
    this.preReplaySnapshot = this.vehicle.snapshot();
    this.preReplayDetached = { ...this.vehicle.detachedParts };
    const tf = this.ecs.getComponent(this.sim.playerEntity, TransformComponent);
    this.preReplayPos = tf ? { x: tf.position.x, y: tf.position.y, z: tf.position.z } : null;
    this.preReplayRot = tf ? { x: tf.rotation.x, y: tf.rotation.y, z: tf.rotation.z, w: tf.rotation.w } : null;
    this.preReplayHeadlightPower = this.renderer.headlightPower;
    this.preReplayBrakingIntensity = this.renderer.brakingIntensity;

    // Hide live AI vehicles cleanly so only recorded replay participants occupy the streets.
    this.hiddenAiForReplay.length = 0;
    const aiEntities = [...this.ecs.query(KinematicBodyComponent, ActiveComponent), ...this.ecs.query(HelicopterComponent, ActiveComponent)];
    for (let i = 0; i < aiEntities.length; i++) {
      const id = aiEntities[i];
      const act = this.ecs.requireComponent(id, ActiveComponent);
      if (act.active) {
        this.hiddenAiForReplay.push({ id, wasActive: true });
        act.active = false;
      }
    }

    if (kept) {
      this.settings.setScene(kept.info);
      this.dressPlayerFor(kept);
    }
    this.replayParked.begin(this.ecs);
    this.replayPeople.begin(this.ecs);
    // On streets built anew since, the crossings are others.
    const sameStreets = replay.info.levelVersion === levelVersion(getLevel(replay.info.levelId));
    this.replaySignals.begin(this.sim.crossingPlans, sameStreets ? recording.signals?.calls : undefined);
    this.replayPlayer = new RaceReplayPlayer(recording);
    this.renderSystem.inReplay = true;
    this.lostWheels.clear();
    this.replayPlayer.seek(0);
    this.replayPlayer.playing = true;
    this.replayPlayer.playbackSpeed = 1;
    this.replayFocusSlot = 0;
    this.replayLastDramaAt = -999;
    this.replayDirector.setMode('auto');
    this.replayDirector.reset();

    this.replayEntities.clear();
    const defaultWheel = this.wheelMeshes.get('kestrel_gt')!;
    const defaultBody = this.remoteCarLook('kestrel_gt')?.body ?? defaultWheel;
    this.replayCarsSummary = recording.roster.map((r) => ({ slot: r.slot, name: r.name, role: r.role }));

    for (let i = 0; i < recording.roster.length; i++) {
      const entry = recording.roster[i];
      if (entry.slot === 0) continue;
      const eid = spawnRemoteCar(
        this.ecs,
        { body: defaultBody, wheel: defaultWheel, texture: this.textures.white },
        {
          peerId: `replay_${entry.slot}`,
          name: entry.name,
          color: entry.color,
          tint: [entry.color[0], entry.color[1], entry.color[2], 1],
          ghost: false,
        },
      );
      const remote = this.ecs.requireComponent(eid, RemoteVehicleComponent);
      remote.ghostAlpha = 1;
      remote.outOfBubble = false;
      remote.headlightsKnown = true;
      remote.vehicleId = entry.vehicleId;
      const look = this.remoteCarLook(entry.vehicleId);
      if (look) dressRemoteCar(remote, look);
      this.replayEntities.set(entry.slot, eid);
    }

    if (recording.helicopter.length > 0) {
      this.replayHelicopter = this.ecs.createEntity();
      this.ecs.addComponent(this.replayHelicopter, HelicopterComponent, new HelicopterComponent()).addComponent(this.replayHelicopter, ActiveComponent, new ActiveComponent(false));
      this.agentMeshes.dresser(this.shadowMesh, this.textures.white).dressHelicopter(this.ecs, this.replayHelicopter);
    }

    this.applyReplayPoses(0);
    this.updateReplayDirector(0);
    this.emitTelemetry();
    return true;
  }

  /** The recording of the drive so far, with what it was driven in. */
  private driveSoFar(): Replay {
    const recording = this.sim.raceReplay.buildRecording();
    const car = getVehicleArchetype(this.activeVehicleId);
    const { paintHex, hasStripes, rimFinish, rimSpokes, kits } = this.garage.getFor(car.id);
    const { timeOfDay, weather } = this.settings.get();
    const { levelId } = this.citySelection;
    return {
      info: {
        title: this.missions.getCurrentMission().title,
        levelId,
        levelVersion: levelVersion(getLevel(levelId)),
        drivenAt: Date.now(),
        timeOfDay,
        weather,
        look: { paintHex, hasStripes, rimFinish, rimSpokes, kits },
      },
      // The car may have been changed on the way.
      recording: { ...recording, roster: recording.roster.map((r) => (r.slot === 0 ? { ...r, vehicleId: car.id, name: car.name } : r)) },
    };
  }

  /** A kept replay is of the car it was driven in, whatever the player drives now. */
  private dressPlayerFor({ info, recording }: Replay): void {
    const spec = findVehicleSpec(recording.roster[0].vehicleId) ?? getVehicleArchetype(DEFAULT_VEHICLE_ID);
    this.vehicle.applyArchetype(spec);
    this.showPlayerCar(spec, info.look);
    this.playerInCostume = true;
  }

  private undressPlayer(): void {
    const spec = getVehicleArchetype(this.activeVehicleId);
    this.vehicle.applyArchetype(spec);
    // A time trial is driven in the car as it came from the factory.
    if (!this.timeTrial.active) this.vehicle.applyTuning(spec, this.garage.getFor(spec.id).tuning);
    this.showPlayerCar(spec, this.garage.getFor(spec.id));
    this.playerInCostume = false;
  }

  public exitReplayTheatre(): void {
    if (!this.replayPlayer) return;
    for (const eid of this.replayEntities.values()) {
      this.ecs.destroyEntity(eid);
    }
    this.replayEntities.clear();
    if (this.replayHelicopter !== null) this.ecs.destroyEntity(this.replayHelicopter);
    this.replayHelicopter = null;
    for (let i = 0; i < this.hiddenAiForReplay.length; i++) {
      const entry = this.hiddenAiForReplay[i];
      if (this.ecs.hasEntity(entry.id)) {
        const act = this.ecs.getComponent(entry.id, ActiveComponent);
        if (act) act.active = entry.wasActive;
      }
    }
    this.hiddenAiForReplay.length = 0;
    this.replayParked.end(this.ecs);
    this.replayPeople.end(this.ecs);
    this.replaySignals.end();

    this.chaseCam.setReplayOverride(null, null);
    this.settings.setScene(null);
    if (this.playerInCostume) this.undressPlayer();
    this.shownReplay = null;
    if (this.preReplaySnapshot) {
      this.vehicle.restore(this.preReplaySnapshot);
      this.preReplaySnapshot = null;
    }
    this.vehicle.visualPitch = 0;
    this.vehicle.visualRoll = 0;
    if (this.preReplayDetached) {
      this.vehicle.detachedParts = { ...this.preReplayDetached };
      this.preReplayDetached = null;
    }
    const tf = this.ecs.getComponent(this.sim.playerEntity, TransformComponent);
    if (tf && this.preReplayPos && this.preReplayRot) {
      vec3.copy(tf.position, this.preReplayPos);
      vec3.copy(tf.prevPosition, this.preReplayPos);
      quat.copy(tf.rotation, this.preReplayRot);
      quat.copy(tf.prevRotation, this.preReplayRot);
    }
    this.preReplayPos = null;
    this.preReplayRot = null;
    this.renderer.headlightPower = this.preReplayHeadlightPower;
    this.renderer.brakingIntensity = this.preReplayBrakingIntensity;

    this.replayPlayer = null;
    this.renderSystem.inReplay = false;
    this.lostWheels.clear();
    this.lostWheels.playerInReplay = null;
    this.sim.replayRecordingSuspended = false;
    this.snapCamera();
    this.emitTelemetry();
  }

  public toggleReplayPlayPause(): void {
    if (!this.replayPlayer) return;
    if (!this.replayPlayer.playing) {
      if (this.replayPlayer.playbackSpeed >= 0 && this.replayPlayer.currentTimeSec >= this.replayPlayer.durationSec - 0.02) {
        this.replayPlayer.seek(0);
      } else if (this.replayPlayer.playbackSpeed < 0 && this.replayPlayer.currentTimeSec <= 0.02) {
        this.replayPlayer.seek(this.replayPlayer.durationSec);
      }
      this.replayPlayer.playing = true;
    } else {
      this.replayPlayer.playing = false;
    }
    this.emitTelemetry();
  }

  public setReplaySpeed(speed: number): void {
    if (!this.replayPlayer) return;
    this.replayPlayer.playbackSpeed = speed;
    if (speed < 0 && this.replayPlayer.currentTimeSec <= 0.02) {
      this.replayPlayer.seek(this.replayPlayer.durationSec);
    } else if (speed > 0 && this.replayPlayer.currentTimeSec >= this.replayPlayer.durationSec - 0.02) {
      this.replayPlayer.seek(0);
    }
    this.replayPlayer.playing = true;
    this.emitTelemetry();
  }

  public seekReplay(timeSec: number): void {
    if (!this.replayPlayer) return;
    this.replayPlayer.seek(timeSec);
    this.replayDirector.reset();
    this.applyReplayPoses(this.replayPlayer.currentTimeSec);
    this.updateReplayDirector(0);
    this.emitTelemetry();
  }

  public setReplayCameraMode(mode: ReplayCameraMode): void {
    if (!this.replayPlayer) return;
    this.replayDirector.setMode(mode);
    this.updateReplayDirector(0);
    this.emitTelemetry();
  }

  public cycleReplayCameraMode(): void {
    if (!this.replayPlayer) return;
    this.replayDirector.cycleMode();
    this.updateReplayDirector(0);
    this.emitTelemetry();
  }

  public setReplayFocusSlot(slot: number): void {
    if (!this.replayPlayer) return;
    const roster = this.replayPlayer.getRoster();
    if (!roster.some((r) => r.slot === slot)) return;
    this.replayFocusSlot = slot;
    this.replayDirector.reset();
    this.updateReplayDirector(0);
    this.emitTelemetry();
  }

  public cycleReplayFocus(dir: 1 | -1 = 1): void {
    if (!this.replayPlayer) return;
    const roster = this.replayPlayer.getRoster();
    if (roster.length <= 1) return;
    const idx = roster.findIndex((r) => r.slot === this.replayFocusSlot);
    const cur = idx >= 0 ? idx : 0;
    const next = roster[((cur + dir) % roster.length + roster.length) % roster.length];
    this.setReplayFocusSlot(next.slot);
  }

  public prefetchFastTravel(x: number, z: number, persistent = false): void {
    this.city.streamingDirector?.prefetchTarget(x, z, 220, persistent);
  }

  public clearFastTravelPrefetch(): void {
    this.city.streamingDirector?.clearPrefetchPin();
  }

  public getFastTravelReadiness(x: number, z: number): { ready: boolean; progress: number } {
    return this.city.streamingDirector?.isMinimumViableReady(x, z) ?? { ready: true, progress: 1 };
  }

  public fastTravelTo(x: number, z: number, yawRad = 0, label?: string): boolean {
    if (this.replayPlayer || this.prediction || this.onlineRace.racing || this.fastTravel.active || this.rewinding || this.sim.busted || this.menuLock) {
      return false;
    }
    this.prefetchFastTravel(x, z, true);
    this.fastTravel.start({ x, z, yawRad, label }, this.vehicle.position);
    this.audio.playFastTravelWhoosh();
    this.emitTelemetry();
    return true;
  }

  public stop(): void {
    this.exitReplayTheatre();
    this.stopped = true;
    if (this.pausedGhostTimer !== null) {
      window.clearInterval(this.pausedGhostTimer);
      this.pausedGhostTimer = null;
    }
    window.removeEventListener('online', this.flushOutbox);
    this.unsubscribeOutbox?.();
    this.unsubscribeOutbox = null;
    this.unsubscribeRace?.();
    this.unsubscribeRace = null;
    this.unsubscribeAnnouncer?.();
    this.unsubscribeAnnouncer = null;
    this.announcer.hush();
    this.loop.stop();
    window.removeEventListener('pointerdown', this.unlockAudioHandler);
    window.removeEventListener('keydown', this.unlockAudioHandler);
    this.input.detach();
    this.audio.dispose();
    this.realtime.dispose();
    void this.storage.disconnect();
    this.ecs.dispose();
    this.city.disposeVisuals?.();
    this.rigPool.disposeAll();
    for (const mesh of this.wheelMeshes.values()) this.renderer.releaseMesh(mesh);
    this.wheelMeshes.clear();
    this.agentMeshes.dispose();
    for (const mesh of this.remoteBodyMeshes.values()) this.renderer.releaseMesh(mesh);
    this.remoteBodyMeshes.clear();
    this.renderer.releaseMesh(this.shadowMesh);
    this.renderer.releaseMesh(this.arrowMesh);
    for (const mesh of Object.values(this.gateMeshes)) this.renderer.releaseMesh(mesh);
    this.mipStreamer.clear();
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
      if (h.entity < 0) continue;
      const volume = honkVolume(this.distanceTo(h));
      if (volume <= 0 || played === 2) break;
      this.audio.playHorn(volume, h.pitch, { x: h.x, y: 1.2, z: h.z });
      played++;
    }
  }

  /** Someone scared by a car cries out: the nearest one this step. */
  private playShouts(): void {
    let nearest: ShoutEvent | null = null;
    const { rangeM, nearM, leapVolume, startledVolume } = PEOPLE_TUNING.shout;
    let nearestM: number = rangeM;
    for (const s of this.ecs.events.read(ShoutEvent)) {
      const d = Math.hypot(s.x - this.vehicle.position.x, s.z - this.vehicle.position.z);
      if (d >= nearestM) continue;
      nearest = s;
      nearestM = d;
    }
    if (nearest) this.audio.playShout(nearest.sound, nearest.loud ? leapVolume : startledVolume, nearest.pitch, { x: nearest.x, y: nearest.y + 1.6, z: nearest.z }, nearM);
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

  /** What was said over the police radio in the steps since, one line a picture; a picture that starts the siren has none, as both take a moment to make. */
  private readonly radioCalls: PoliceRadioEvent[] = [];
  private sirenStarted = false;

  /** A cop has just begun a chase: a short sign and a burst of siren. */
  private showSpotted(): void {
    if (this.ecs.events.read(PoliceSpottedEvent).length === 0) return;
    this.events.emit('POLICE_SPOTTED');
    if (!this.settings.get().spottedSiren) return;
    this.audio.playSpotted();
    this.sirenStarted = true;
  }

  /** What the police say next, on screen with a crackle. */
  private playPoliceRadio(): void {
    if (this.sirenStarted) {
      this.sirenStarted = false;
      return;
    }
    const call = this.radioCalls.shift();
    if (!call || !this.settings.get().policeRadio) return;
    const { kind, part } = call;
    const words = this.policeTalk.say(call, this.vehicle.position);
    if (!words) return;
    this.audio.playPoliceRadio(part === 'call' && (kind === 'block' || kind === 'block-known'));
    this.events.emit('POLICE_RADIO', { kind, part, ...words, place: placeNamed(call) });
  }

  private distanceTo(h: HonkEvent): number {
    return Math.hypot(h.x - this.vehicle.position.x, h.z - this.vehicle.position.z);
  }


  /** Smoke, mist behind the cars and wheels off wrecks, for this much time played (below 0: played back). */
  private stepSpray(dt: number): void {
    this.smoke.step(dt, this.camera.position);
    this.lostWheels.step(dt);
    this.roadSpray.step(this.ecs, dt, { eye: this.camera.position, raining: this.settings.get().weather === 'rain', surfaceAt: this.sim.city.getSurfaceAt });
  }

  /** The air past cars in a slipstream; none while time runs back or in a replay. */
  private stepWind(dt: number): void {
    if (dt > 0) this.wind.step(this.ecs, dt, this.camera.position);
    else this.wind.clear();
  }

  private splash(): void {
    const { x, z } = this.vehicle.position;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      this.particles.spawn(x, 0.3, z, Math.cos(a) * 4, 6 + (i % 4), Math.sin(a) * 4, 0.5, 0.5, 0.5, SPLASH_TINT, 0.9, -14);
    }
    this.audio.playSplash({ x, y: 0.3, z });
  }

  /** The car was put somewhere: the view goes with it, and automatic gas waits until the player is ready. */
  private snapCamera(): void {
    this.input.touch.restGas();
    this.chaseCam.snapToVehicle(this.camera, this.vehicle);
  }

  public resetVehicle(): void {
    if (this.replayPlayer) this.exitReplayTheatre();
    if (this.onlineRace.blocksReset || this.sim.busted) return;
    this.sim.resetVehicle();
    this.snapCamera();
  }

  /** What the player can choose for a race of this city; null for what is no race. */
  public raceOptions(mission: MissionDefinition): RaceOptions | null {
    const options = raceOptions(mission, getLevel(this.citySelection.levelId).population?.rivals ?? [], this.settings.usualWeather);
    // A server that drives the cars knows nothing of the weather here.
    return options && this.prediction ? { ...options, weather: [] } : options;
  }

  /** A server that drives the cars only knows the starts of the city's own events. */
  public get canDriveOwnRaces(): boolean {
    return !this.prediction && !this.onlineRace.racing;
  }

  /**
   * Starts an event or mission; one of several steps where the player left off, unless `over` asks for the first again.
   * `setup`: a race as the player wants it, else the standard one.
   */
  public startMission(id: string, over = false, setup?: RaceSetup): void {
    if (this.missions.find(id)?.own && !this.canDriveOwnRaces) return;
    if (over) this.progression.forgetSteps(id);
    if (this.replayPlayer) this.exitReplayTheatre();
    this.timeTrial.stop();
    this.fitCarToMission(id);
    this.sim.startMission(id, setup);
    this.snapCamera();
  }

  /** The race the player has just practiced. */
  public raceAfterPractice(): void {
    const { id, setup } = this.missions.getCurrentMission();
    if (setup?.practice) this.startMission(id, false, raceAfter(setup) ?? undefined);
  }

  /** The car a class race puts the player into. */
  private carForClass(carClass: CarClass): VehicleArchetypeSpec | undefined {
    return rosterOfClass(carClass).find((v) => this.isVehicleUnlocked(v.id));
  }

  /**
   * The world's first moments, before anybody sees it: the first steps
   * take many times as long as later ones, as everybody plans their way and
   * the browser has not compiled the code yet.
   */
  public *firstSteps(): Steps<void> {
    const { firstSteps } = CATCH_UP;
    for (let i = 0; i < firstSteps; i++) {
      yield { part: 'drivers', done: (i / firstSteps) * 0.9 };
      this.tellWhatIsSeen();
      this.sim.step(FIXED_DT);
    }
    // There is nothing to go back to.
    this.sim.rewind.clear();
  }

  /** What the player sees, for the world to move nobody in or out of it. */
  private tellWhatIsSeen(): void {
    const camView = this.camera;
    const fdx = camView.target.x - camView.position.x;
    const fdz = camView.target.z - camView.position.z;
    const flen = Math.hypot(fdx, fdz) || 1;
    const halfFovRad = ((camView.fovDeg * Math.PI) / 180) * 0.55;
    this.sim.setBubbleView(
      {
        camX: camView.position.x,
        camZ: camView.position.z,
        fwdX: fdx / flen,
        fwdZ: fdz / flen,
        cosHalfFov: Math.cos(halfFovRad),
        fogRangeM: this.renderer.fog.far || 520,
      },
      this.settings.get().timeOfDay,
      clamp(this.lastFps / 58, 0.4, 1.0),
    );
  }

  /** Makes the cars the player would be given for this city's class races, so that no race does at its start. */
  public *prepareClassCars(): Steps<void> {
    for (const carClass of new Set(this.missions.list().map((m) => m.carClass))) {
      const car = carClass && !vehicleFitsClass(this.activeVehicleId, carClass) && this.carForClass(carClass);
      if (!car) continue;
      yield { part: 'picture', done: 0.7 };
      this.prewarmVehicle(car.id);
    }
  }

  /**
   * A class race only takes cars of its class: if the current car isn't one,
   * switch to the first unlocked car of the class (every class has a starter)
   * and say so. Returns false when no car of the class is unlocked.
   */
  private fitCarToMission(missionId: string): boolean {
    const mission = this.missions.find(missionId);
    const carClass = mission?.carClass;
    if (!carClass || vehicleFitsClass(this.activeVehicleId, carClass)) return true;
    const car = this.carForClass(carClass);
    if (!car) return false;
    this.changeVehicle(car.id);
    this.events.emit('CAR_SWAPPED', { vehicleId: car.id, carName: car.name, classLabel: CAR_CLASS_LABELS[carClass], missionTitle: mission.title });
    return true;
  }

  public restartMission(): void {
    if (this.replayPlayer) this.exitReplayTheatre();
    // Retry in a time trial is another time trial, against the same ghost.
    const trial = this.timeTrial.state;
    if (trial && this.lastGhostChoice) {
      this.startTimeTrial(trial.missionId, this.lastGhostChoice);
      return;
    }
    this.sim.restartMission();
    this.snapCamera();
  }

  /** An online race can only be left with its room. */
  public get canLeaveEvent(): boolean {
    return !this.onlineRace.racing && this.missions.getCurrentMission() !== this.missions.freeRoam;
  }

  /** Free roam from where the car is. */
  public leaveEvent(): void {
    if (!this.canLeaveEvent) return;
    if (this.replayPlayer) this.exitReplayTheatre();
    this.timeTrial.stop();
    this.sim.leaveEvent();
  }

  public cycleMission(): void {
    if (this.replayPlayer) this.exitReplayTheatre();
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
    if (this.replayPlayer || this.prediction || this.onlineRace.racing) return false;
    this.fitCarToMission(missionId);
    // Use factory stock spec for verifiable time trial leaderboard replays.
    this.vehicle.applyArchetype(getVehicleArchetype(this.activeVehicleId));
    this.lastGhostChoice = ghost;
    return this.timeTrial.start(missionId, ghost);
  }

  public stopTimeTrial(): void {
    this.timeTrial.stop();
    this.applyGarageCustomization(this.activeVehicleId);
  }

  public resetArenaProps(): void {
    if (this.replayPlayer) this.exitReplayTheatre();
    this.sim.resetArenaProps();
    this.decals.clear();
  }

  public cycleCamera(): void {
    this.settings.cycleCamera();
    this.keepPlaySettings();
  }

  public toggleRetroMode(): void {
    this.settings.toggleRetroMode();
    this.keepPlaySettings();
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

  private readonly step = (dt: number): void => {
    const frames = this.meter?.frames;
    const from = performance.now();
    frames?.beginStep();
    this.fixedUpdate(dt);
    frames?.endStep();
    this.stepMs += performance.now() - from;
    this.stepped = true;
  };

  /** Steps have run since the last picture, and the last of them hears the world's sounds (not in a replay or a rewind). */
  private stepped = false;
  private worldHeard = false;

  /**
   * Hands on what steps leave to be seen and heard. A slow device runs several
   * steps for a picture, all in one moment, and only the last one ever shows:
   * so this is done once for all of them.
   */
  private handOnSteps(): void {
    if (!this.stepped) return;
    const { renderer, audio, camera: { position: eye, target } } = this;
    this.particles.upload(renderer);
    this.decals.upload(renderer);
    renderer.smoke.load(this.smoke, SMOKE_LOOK);
    renderer.mist.load(this.roadSpray.puffs);
    renderer.streaks.load(this.wind);
    audio.applyMix();
    audio.setListener(eye.x, eye.y, eye.z, target.x - eye.x, target.y - eye.y, target.z - eye.z);
    if (this.worldHeard) audio.updateEmitters(collectWorldSounds(this.ecs, eye.x, eye.y, eye.z, this.elapsedTime));
    this.playPoliceRadio();
    this.stepped = this.worldHeard = false;
  }

  private readonly draw = (alpha: number, fps: number, frameDt: number): void => {
    const { meter, renderer } = this;
    const from = performance.now();
    if (this.resizeNext) {
      this.resizeNext = false;
      this.handleResize();
    }
    if (!meter) {
      this.handOnSteps();
      this.render(alpha, fps, frameDt);
      const drawn = performance.now();
      return this.keepSharpness(drawn - from, drawn);
    }
    meter.gpu.begin();
    this.handOnSteps();
    this.render(alpha, fps, frameDt);
    meter.gpu.end();
    const now = performance.now();
    meter.frames.onGpu(meter.gpu.take());
    const cost = meter.frames.drew(now, now - from, {
      triangles: renderer.lastTriangles,
      drawCalls: renderer.lastDrawCalls,
      width: renderer.gl.drawingBufferWidth,
      height: renderer.gl.drawingBufferHeight,
      quality: renderer.graphicsQuality,
      gpuExact: meter.gpu.exact,
    });
    if (cost) this.events.emit('FRAME_COST', cost);
    this.keepSharpness(now - from, now);
  };

  private readonly fixedUpdate = (dt: number): void => {
    this.impactSoundCooldown = Math.max(0, this.impactSoundCooldown - dt);
    this.swapBannerTimer = Math.max(0, this.swapBannerTimer - dt);

    if (this.fastTravel.active) {
      const camPose = this.fastTravel.update(
        dt,
        (tx, tz) => this.getFastTravelReadiness(tx, tz),
        (t) => {
          this.sim.settleAtPose(t.x, t.z, t.yawRad, undefined, false);
          this.lastPropsSmashed = this.vehicle.propsSmashed;
          return this.vehicle.position;
        },
      );
      if (camPose.active) {
        this.chaseCam.setFastTravelOverride(camPose.position, camPose.target, camPose.fovDeg);
      } else {
        this.chaseCam.setFastTravelOverride(null, null);
        this.clearFastTravelPrefetch();
        this.snapCamera();
      }
      this.city.updateVisuals(this.elapsedTime, this.camera.position);
      this.city.updatePropInstances(1);
      this.particles.update(dt);
      this.stepSpray(dt);
      this.audio.update(idleDrive(getVehicleArchetype(this.activeVehicleId).engineSound));
      return;
    }

    if (this.replayPlayer) {
      this.stepReplayTheatre(dt);
      return;
    }

    if (this.rewinding) {
      this.input.beginStep();
      const stillHeld =
        !this.prediction &&
        !this.onlineRace.racing &&
        (this.hudRewindHeld || this.input.getActionValue('rewind') > 0.5);
      if (!stillHeld || this.input.wasPressed('resetVehicle')) {
        this.rewinding = false;
        this.sim.resumeRewind();
        this.audio.setRewindMode(false);
        this.lastPropsSmashed = this.vehicle.propsSmashed;
        this.emitTelemetry();
      } else {
        this.sim.stepRewind(dt, REWIND_PACE);
        this.vehicle.isNitroActive = false;
        rewindSmoke(this.ecs, this.vehicle, this.camera.position, this.puffSmokeBack);
        this.particles.stepReverse(dt * REWIND_PACE);
        this.stepSpray(-dt * REWIND_PACE);
        this.stepWind(0);
        this.city.updateVisuals(this.elapsedTime, this.camera.position);
        this.city.updatePropInstances(1);
        this.audio.update(idleDrive(getVehicleArchetype(this.activeVehicleId).engineSound));
        return;
      }
    }

    this.tellWhatIsSeen();

    this.sim.replayHeadlightsOn = this.renderer.headlightPower > 0.05;
    this.sim.roamers.mayRaceEachOther = !this.prediction && this.realtime.alone;
    this.sim.bustAllowed = !this.prediction && !this.onlineRace.racing && this.realtime.alone;
    this.sim.eventEndHeld = this.prediction !== null || this.onlineRace.racing || this.timeTrial.state !== null;
    this.missions.smallGoalsCount = !this.onlineRace.racing && this.timeTrial.state === null;
    this.sim.slipstream.others = remoteLeads(this.ecs);
    const stepEvents = this.prediction ? this.prediction.step(dt) : this.sim.step(dt);
    const ch = this.sim.getRoamerChallenge();
    const nextChStatus = ch?.status ?? null;
    if (this.lastRoamerChallengeStatus === 'active' && (nextChStatus === 'won' || nextChStatus === 'lost')) {
      this.audio.playCheckpoint(nextChStatus === 'won');
      this.announcer.say(`street-${nextChStatus}`);
    }
    this.lastRoamerChallengeStatus = nextChStatus;
    this.timeTrial.afterStep();
    const { duel, receivedAt } = this.realtime.duelState;
    this.onlineDuel.update(duel, receivedAt, this.freeToRace, performance.now());
    if (!this.prediction && !this.onlineRace.racing) {
      const wantRewind = this.hudRewindHeld || this.input.getActionValue('rewind') > 0.5;
      if (wantRewind && this.canRewind) {
        this.rewinding = true;
        this.sim.beginRewind();
        this.audio.setRewindMode(true);
        this.emitTelemetry();
        return;
      }
    }
    // Inputs go to the server 30 times a second, each batch repeating the last few.
    if (this.prediction && ++this.stepsSinceInputSend >= 2) {
      this.stepsSinceInputSend = 0;
      const batch = this.prediction.takeBatch();
      if (batch) this.realtime.sendInputs(batch);
    }
    this.playHorns();
    this.playShouts();
    this.playAgentCrashes();
    this.showSpotted();
    this.radioCalls.push(...this.ecs.events.read(PoliceRadioEvent));
    if (stepEvents.splashed) this.splash();
    if (stepEvents.repaired) this.events.emit('CAR_PATCHED_UP');
    if (stepEvents.busted) this.audio.playCheckpoint(false);
    if (stepEvents.backOnBank || stepEvents.released) this.snapCamera();

    const speedMs = Math.abs(this.vehicle.forwardSpeedMs);
    const v = this.vehicle;

    const { gear: gearLabel, rpmNorm } = this.computeGearAndRpm();
    this.lastRpmNorm = rpmNorm;

    // 1. Per-Wheel Cross-System Surface VFX, Audio Metrics & Mud Grime
    let peakSlipRatio = 0;
    let peakSlipAngle = 0;
    let dominantSurfaceId: SurfaceMaterialID =
      v.currentSurface === 'water' ? 'water' : v.currentSurface === 'grass' ? 'grass' : v.currentSurface === 'sidewalk' ? 'concrete' : 'dry_asphalt';
    let bestLoad = -1;
    let kerbIntensity = 0;
    let hasDirtSurface = false;
    let hasWaterSurface = false;
    let hasWetSurface = false;
    const raining = this.settings.get().weather === 'rain';

    for (let wIdx = 0; wIdx < 4; wIdx++) {
      const w = v.wheels[wIdx];
      const wa = this.wheelAudioScratch[wIdx];
      wa.grounded = w.grounded;
      wa.isFront = w.isFront;
      wa.isLeft = w.sideSign < 0;
      wa.slipRatio = w.slipRatio;
      wa.slipAngleRad = w.slipAngleRad;
      wa.normalLoadN = w.normalLoadN;
      wa.surfaceId = w.surfaceId;
      if (!w.grounded) continue;

      const sId = w.surfaceId;
      const matSpec = SURFACE_MATERIAL_SPECS[sId];
      peakSlipRatio = Math.max(peakSlipRatio, Math.abs(w.slipRatio));
      peakSlipAngle = Math.max(peakSlipAngle, Math.abs(w.slipAngleRad));
      if (w.normalLoadN > bestLoad) {
        bestLoad = w.normalLoadN;
        dominantSurfaceId = sId;
      }
      if (sId === 'rumble_strip' && speedMs > 2) {
        kerbIntensity = Math.max(kerbIntensity, clamp(speedMs / 25, 0.2, 1));
      }
      if (sId === 'gravel' || sId === 'sand' || sId === 'grass') hasDirtSurface = true;
      else if (sId === 'water') hasWaterSurface = true;
      else if (sId === 'wet_tarmac') hasWetSurface = true;

      if (speedMs > 4) {
        const { x: hx, y: hy, z: hz } = w.worldHitPoint;
        const vfx = matSpec.vfxLayer;
        if (vfx === 'dirt_plume') {
          if (Math.abs(w.slipRatio) > 0.12 || Math.abs(w.slipAngleRad) > 0.14 || speedMs > 8) {
            this.particles.spawnDirtPlume(hx, hy, hz, v.velocity.x, v.velocity.z);
          }
        } else if (vfx === 'sand_plume') {
          if (Math.abs(w.slipRatio) > 0.12 || Math.abs(w.slipAngleRad) > 0.14 || speedMs > 7.5) {
            this.particles.spawnSandPlume(hx, hy, hz, v.velocity.x, v.velocity.z);
          }
        } else if (vfx === 'grass_clods') {
          if (v.isDrifting || Math.abs(w.slipRatio) > 0.14 || speedMs > 9) {
            this.particles.spawnGrassClods(hx, hy, hz, v.velocity.x, v.velocity.z);
          }
        } else if (vfx === 'tire_smoke') {
          const slipping = v.isDrifting || Math.abs(w.slipRatio) > 0.28 || Math.abs(w.slipAngleRad) > 0.24;
          if (slipping && (!w.isFront || Math.abs(w.slipRatio) > 0.28) && speedMs > 5.5) {
            this.smoke.tire(hx, hy, hz, v.velocity);
            const headingYaw = Math.atan2(-v.velocity.x, -v.velocity.z);
            this.decals.addTrack(hx, hy, hz, headingYaw, Math.max(0.45, speedMs * dt * 1.4), 0.26, 0.06, 0.06, 0.07, 0.65);
          }
        }
        if ((sId === 'gravel' || sId === 'sand' || sId === 'grass') && speedMs > 6.5 && (v.isDrifting || Math.abs(w.slipRatio) > 0.14)) {
          const headingYaw = Math.atan2(-v.velocity.x, -v.velocity.z);
          this.decals.addTrack(hx, hy, hz, headingYaw, Math.max(0.45, speedMs * dt * 1.3), 0.28, 0.22, 0.17, 0.12, 0.48);
        }
      }
    }

    if (hasWaterSurface) {
      this.mudGrime = Math.max(0, this.mudGrime - dt * 0.55);
    } else if (hasDirtSurface) {
      this.mudGrime = Math.min(1, this.mudGrime + dt * 0.085 * clamp(speedMs / 12, 0, 1));
    } else if (hasWetSurface || raining) {
      this.mudGrime = Math.min(0.45, this.mudGrime + dt * 0.025 * clamp(speedMs / 14, 0, 1));
    }
    this.playerVisual.bodyRenderItem.mudGrime = this.mudGrime;

    playerSmoke(v, this.puffDamageSmoke);
    policeSmoke(this.ecs, this.camera.position, this.puffDamageSmoke);

    if (this.boostLook.lit && Math.random() < 0.85) {
      quat.getForward(this.acousticFwdScratch, v.rotation);
      const rx = -this.acousticFwdScratch.z;
      const rz = this.acousticFwdScratch.x;
      const rearDist = v.config.halfLength + 0.14;
      for (const side of [-0.42, 0.42]) {
        const px = v.position.x - this.acousticFwdScratch.x * rearDist + rx * side;
        const pz = v.position.z - this.acousticFwdScratch.z * rearDist + rz * side;
        this.particles.spawn(
          px,
          v.position.y + 0.22,
          pz,
          -this.acousticFwdScratch.x * (5 + Math.random() * 3),
          0.15 + Math.random() * 0.35,
          -this.acousticFwdScratch.z * (5 + Math.random() * 3),
          0.18,
          0.18,
          0.22,
          [0.32, 0.78, 1.0, 0.95],
          0.12,
          0,
        );
      }
    }

    if (v.lastWallMaterial !== null && v.lastScrapeIntensity > 0.08) {
      this.particles.spawnSparks(
        v.lastImpactPoint.x || v.position.x,
        v.lastImpactPoint.y || v.position.y,
        v.lastImpactPoint.z || v.position.z,
        Math.min(6, Math.max(1, Math.round(v.lastScrapeIntensity * 5))),
      );
    }

    if (v.lastPartDetachments.length > 0) {
      const fwd = vec3.create();
      quat.getForward(fwd, v.rotation);
      for (const partKey of v.lastPartDetachments) {
        const signZ = partKey === 'frontBumper' || partKey === 'hood' ? 1 : -1;
        const bx = v.position.x + fwd.x * (v.config.halfLength * 0.7 * signZ);
        const by = v.position.y + (partKey === 'spoiler' || partKey === 'hood' ? 0.55 : 0.1);
        const bz = v.position.z + fwd.z * (v.config.halfLength * 0.7 * signZ);
        for (let k = 0; k < 10; k++) {
          this.particles.spawn(
            bx + (Math.random() - 0.5) * 0.6,
            by + Math.random() * 0.3,
            bz + (Math.random() - 0.5) * 0.6,
            v.velocity.x * 0.4 + (Math.random() - 0.5) * 9,
            3.5 + Math.random() * 6,
            v.velocity.z * 0.4 + (Math.random() - 0.5) * 9,
            0.28,
            0.14,
            0.34,
            k % 3 === 0 ? [0.22, 0.24, 0.28, 1] : [0.7, 0.22, 0.18, 1],
            1.1,
            -18,
          );
        }
      }
      this.audio.playSmash({ x: v.position.x, y: v.position.y, z: v.position.z });
    }

    this.announcer.crashed(v.lastImpactDeltaV);
    const feels = this.settings.get().vibration && !this.input.suspended && !this.lessMotion;
    this.haptics.step(dt, feels, { crashMs: v.lastImpactDeltaV, nitroLit: this.boostLook.lit });
    if (v.lastImpactDeltaV > 4.2) {
      this.particles.spawnSparks(
        v.lastImpactPoint.x || v.position.x,
        v.lastImpactPoint.y || v.position.y,
        v.lastImpactPoint.z || v.position.z,
        Math.min(12, Math.round(v.lastImpactDeltaV * 0.8)),
      );
      if (this.impactSoundCooldown <= 0) {
        const at = v.lastImpactPoint;
        this.audio.playImpact(v.lastImpactDeltaV / 22, at.x || at.y || at.z ? { x: at.x, y: at.y, z: at.z } : undefined);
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
    this.stepSpray(dt);
    this.stepWind(dt);

    // 2. Audio: multi-RPM engine DSP, overrun backfires, camera EQ, tunnel/bridge reverb & per-wheel stereo acoustics.
    const drive = this.input.getDriveInputs();
    if (v.propsSmashed > this.lastPropsSmashed) this.audio.playSmash({ x: v.position.x, y: v.position.y, z: v.position.z });
    this.lastPropsSmashed = v.propsSmashed;
    const playerSpec = getVehicleArchetype(this.activeVehicleId);
    const activeCustom = this.garage.getFor(this.activeVehicleId);
    const activeTuning = activeCustom.tuning;
    quat.getForward(this.acousticFwdScratch, v.rotation);
    const acoustics = queryAcousticSpace(this.sim.city, v.position, this.acousticFwdScratch);
    const isPerformanceKit = (v: ModularKitVariant): boolean => v === 'aero' || v === 'carbon';
    const hasPerfKit =
      isPerformanceKit(activeCustom.kits.spoiler) ||
      isPerformanceKit(activeCustom.kits.hood) ||
      isPerformanceKit(activeCustom.kits.frontBumper) ||
      isPerformanceKit(activeCustom.kits.rearBumper);
    const upgradeLevel =
      Math.abs(activeTuning.gearRatio) > 0.08 || activeTuning.suspensionStiffness > 1.1 || hasPerfKit ? 2 : 0;
    this.audio.update({
      engine: playerSpec.engineSound,
      rpm: rpmNorm,
      throttle: drive.throttle,
      speedMs,
      nitro: this.boostLook.lit,
      tow: this.boostLook.tow,
      skidding: v.isDrifting,
      surface: v.currentSurface,
      grounded: v.groundedCount > 0,
      slipRatio: peakSlipRatio,
      slipAngleRad: peakSlipAngle,
      wheelSurfaceId: dominantSurfaceId,
      kerbIntensity,
      scrapeIntensity: v.lastScrapeIntensity,
      dt,
      gear: gearLabel,
      cameraMode: this.chaseCam.mode,
      upgradeLevel,
      drivetrain: playerSpec.drivetrain,
      acoustics,
      wheelTelemetry: this.wheelAudioScratch,
      onExhaustFlame: (intensity) => {
        const rearX = v.position.x - this.acousticFwdScratch.x * (v.config.halfLength + 0.15);
        const rearZ = v.position.z - this.acousticFwdScratch.z * (v.config.halfLength + 0.15);
        const count = intensity > 0.7 ? 5 : 3;
        for (let k = 0; k < count; k++) {
          this.particles.spawn(
            rearX + (Math.random() - 0.5) * 0.35,
            v.position.y + 0.25,
            rearZ + (Math.random() - 0.5) * 0.35,
            -this.acousticFwdScratch.x * (3 + Math.random() * 2.5) + (Math.random() - 0.5) * 1.4,
            0.3 + Math.random() * 0.9,
            -this.acousticFwdScratch.z * (3 + Math.random() * 2.5) + (Math.random() - 0.5) * 1.4,
            0.22,
            0.22,
            0.22,
            k % 2 === 0 ? [1.0, 0.72, 0.2, 0.96] : [0.45, 0.74, 1.0, 0.92],
            0.16,
            0,
          );
        }
      },
    });
    this.worldHeard = true;
    this.audio.setMusicIntensity(musicIntensity(this.sim.anyPoliceChasing, speedMs));
  };

  private readonly puffSmokeBack = (x: number, y: number, z: number, healthRatio: number, wake?: SmokeWake): void => this.smoke.damage(x, y, z, healthRatio, wake, true);

  private readonly puffDamageSmoke = (x: number, y: number, z: number, healthRatio: number, wake?: SmokeWake): void => this.smoke.damage(x, y, z, healthRatio, wake);

  private applyReplayPoses(timeSec: number): void {
    this.replaySignals.show(timeSec);
    const rp = this.replayPlayer;
    if (!rp) return;

    this.replayParked.show(this.ecs, rp);
    this.replayPeople.show(this.ecs, rp);
    if (this.replayHelicopter !== null) {
      const h = this.ecs.requireComponent(this.replayHelicopter, HelicopterComponent);
      rp.showHelicopter(h);
      this.ecs.requireComponent(this.replayHelicopter, ActiveComponent).active = h.phase !== 'away';
    }

    const pPose = rp.getCarPose(0);
    if (pPose) {
      vec3.copy(this.vehicle.position, pPose.position);
      vec3.copy(this.vehicle.prevPosition, pPose.position);
      quat.copy(this.vehicle.rotation, pPose.rotation);
      quat.copy(this.vehicle.prevRotation, pPose.rotation);
      vec3.copy(this.vehicle.velocity, pPose.velocity);
      vec3.copy(this.vehicle.angularVelocity, pPose.angularVelocity);
      const speed = Math.hypot(pPose.velocity.x, pPose.velocity.z);
      this.vehicle.forwardSpeedMs = speed;
      this.vehicle.isDrifting = pPose.drifting;
      this.vehicle.groundedCount = pPose.airborne ? 0 : 4;
      this.vehicle.visualPitch = 0;
      this.vehicle.visualRoll = 0;
      this.vehicle.deformLevels[0] = pPose.deformLevels[0];
      this.vehicle.deformLevels[1] = pPose.deformLevels[1];
      this.vehicle.deformLevels[2] = pPose.deformLevels[2];
      this.vehicle.deformLevels[3] = pPose.deformLevels[3];
      this.lostWheels.playerInReplay = rp.isWrecked(0);
      this.vehicle.detachedParts.frontBumper = pPose.detachedFrontBumper;
      this.vehicle.detachedParts.rearBumper = pPose.detachedRearBumper;
      this.vehicle.detachedParts.spoiler = pPose.detachedSpoiler;
      this.vehicle.detachedParts.hood = pPose.detachedHood;
      for (let w = 0; w < 4; w++) {
        const wh = this.vehicle.wheels[w];
        wh.steerAngle = w < 2 ? pPose.steerRad : 0;
        wh.spinAngle = pPose.wheelSpinRad;
        wh.suspensionCompression = pPose.suspension[w];
        wh.visualYOffset = wh.localOffset.y + (pPose.suspension[w] - 0.35) * 0.25;
      }

      const tf = this.ecs.getComponent(this.sim.playerEntity, TransformComponent);
      if (tf) {
        vec3.copy(tf.position, pPose.position);
        vec3.copy(tf.prevPosition, pPose.position);
        quat.copy(tf.rotation, pPose.rotation);
        quat.copy(tf.prevRotation, pPose.rotation);
      }
      this.renderer.headlightPower = pPose.headlightsOn ? 1 : 0;
      this.renderer.brakingIntensity = pPose.braking ? 0.95 : 0;
    }

    for (const [slot, eid] of this.replayEntities) {
      const pose = rp.getCarPose(slot);
      const remote = this.ecs.getComponent(eid, RemoteVehicleComponent);
      const tf = this.ecs.getComponent(eid, TransformComponent);
      if (!remote || !tf) continue;
      if (!pose) {
        remote.outOfBubble = true;
        continue;
      }
      remote.outOfBubble = false;
      remote.ghostAlpha = 1;
      vec3.copy(tf.position, pose.position);
      vec3.copy(tf.prevPosition, pose.position);
      quat.copy(tf.rotation, pose.rotation);
      quat.copy(tf.prevRotation, pose.rotation);
      remote.steerRad = pose.steerRad;
      remote.wheelSpinAngle = pose.wheelSpinRad;
      remote.brake = pose.braking ? 1 : 0;
      remote.headlightsOn = pose.headlightsOn;
      remote.beaconOn = pose.beaconOn === true;
      remote.isDrifting = pose.drifting;
      showDamage(remote, pose.deformLevels, rp.isWrecked(slot));
    }
  }

  private triggerReplayEvents(events: readonly ReplayEventRecord[], timeSec: number): void {
    const rp = this.replayPlayer;
    if (!rp || events.length === 0) return;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.carSlot === this.replayFocusSlot && (ev.tag === 'collision' || ev.tag === 'partDetach' || ev.tag === 'exhaustBackfire')) {
        this.replayLastDramaAt = timeSec;
      }

      switch (ev.tag) {
        case 'collision':
          this.particles.spawnSparks(ev.x, ev.y + 0.35, ev.z, Math.min(12, Math.max(4, Math.round(ev.intensity * 7))));
          this.audio.playImpact(ev.intensity * 0.85, { x: ev.x, y: ev.y, z: ev.z });
          break;
        case 'sparks':
          this.particles.spawnSparks(ev.x, ev.y + 0.25, ev.z, Math.min(8, Math.max(3, Math.round(ev.intensity * 5))));
          break;
        case 'tireSmokeBurst':
          this.smoke.tire(ev.x, ev.y, ev.z);
          this.smoke.tire(ev.x + 0.4, ev.y, ev.z - 0.3);
          this.decals.addTrack(ev.x, ev.y + 0.02, ev.z, 0, 0.85, 0.28, 0.06, 0.06, 0.07, 0.65);
          break;
        case 'gearShift':
          if (ev.carSlot === this.replayFocusSlot) {
            this.audio.playGearShift(ev.intensity >= 0.8, { x: ev.x, y: ev.y, z: ev.z });
          }
          break;
        case 'exhaustBackfire': {
          const pose = rp.getCarPose(ev.carSlot);
          let bx = ev.x;
          let bz = ev.z;
          if (pose) {
            const fwd = vec3.create();
            quat.getForward(fwd, pose.rotation);
            bx = pose.position.x - fwd.x * 2.1;
            bz = pose.position.z - fwd.z * 2.1;
          }
          for (let k = 0; k < 4; k++) {
            this.particles.spawn(
              bx + (Math.random() - 0.5) * 0.25,
              ev.y + 0.28,
              bz + (Math.random() - 0.5) * 0.25,
              (Math.random() - 0.5) * 2.5,
              0.7 + Math.random() * 1.2,
              (Math.random() - 0.5) * 2.5,
              0.24,
              0.24,
              0.24,
              k % 2 === 0 ? [1.0, 0.68, 0.16, 0.96] : [0.95, 0.35, 0.08, 0.9],
              0.18,
              0,
            );
          }
          this.audio.playExhaustBackfire({ x: bx, y: ev.y, z: bz }, ev.intensity);
          break;
        }
        case 'partDetach':
          for (let k = 0; k < 8; k++) {
            this.particles.spawn(
              ev.x + (Math.random() - 0.5) * 0.6,
              ev.y + 0.3 + Math.random() * 0.3,
              ev.z + (Math.random() - 0.5) * 0.6,
              (Math.random() - 0.5) * 8,
              3 + Math.random() * 5,
              (Math.random() - 0.5) * 8,
              0.26,
              0.14,
              0.32,
              k % 2 === 0 ? [0.22, 0.24, 0.28, 1] : [0.75, 0.25, 0.18, 1],
              0.9,
              -18,
            );
          }
          this.audio.playSmash({ x: ev.x, y: ev.y, z: ev.z });
          break;
      }
    }
  }

  private updateReplayDirector(dt: number): void {
    const rp = this.replayPlayer;
    if (!rp) return;
    const focusPose = rp.getCarPose(this.replayFocusSlot) ?? rp.getCarPose(0);
    if (!focusPose) return;

    this.replayOtherCarsScratch.length = 0;
    const roster = rp.getRoster();
    for (let i = 0; i < roster.length; i++) {
      const s = roster[i].slot;
      if (s === focusPose.slot) continue;
      const op = rp.getCarPose(s);
      if (op) this.replayOtherCarsScratch.push(op);
    }

    const shot = this.replayDirector.update({
      timeSec: rp.currentTimeSec,
      dt,
      focusPose,
      otherCars: this.replayOtherCarsScratch,
      recentDramaAgeSec: Math.abs(rp.currentTimeSec - this.replayLastDramaAt),
      groundHeightAt: (x, z, hintY) => this.sim.city.groundHeightAt(x, z, hintY),
      clearShare: (from, to) => clearShare(this.sim.city, from, to),
    });
    this.replayShotKind = shot.shot;
    this.chaseCam.setReplayOverride(shot.position, shot.target, shot.fovDeg);
  }

  private stepReplayTheatre(dt: number): void {
    const rp = this.replayPlayer;
    if (!rp) return;

    const { timeSec, events } = rp.stepPlayback(dt);
    this.applyReplayPoses(timeSec);
    if (events.length > 0) {
      this.triggerReplayEvents(events, timeSec);
    }
    this.updateReplayDirector(rp.playing ? Math.abs(dt * rp.playbackSpeed) : 0);

    const stepDelta = rp.playing ? Math.abs(dt * rp.playbackSpeed) : 0;
    if (rp.playing && rp.playbackSpeed < 0) {
      this.particles.stepReverse(stepDelta);
    } else if (stepDelta > 0) {
      replayWreckSmoke(this.ecs, this.camera.position, this.puffDamageSmoke);
      this.particles.spawnWeatherAround(this.camera.position.x, this.camera.position.y, this.camera.position.z, this.settings.get().weather);
      this.particles.update(stepDelta);
    }
    this.stepSpray(rp.playing ? dt * rp.playbackSpeed : 0);
    this.stepWind(0);
    this.city.updateVisuals(this.shownClock, this.camera.position);
    this.city.updatePropInstances(1);

    const focusPose = rp.getCarPose(this.replayFocusSlot) ?? rp.getCarPose(0);
    const focusRoster = rp.getRoster().find((r) => r.slot === (focusPose?.slot ?? 0));
    const focusSpec = findVehicleSpec(focusRoster?.vehicleId ?? this.activeVehicleId) ?? getVehicleArchetype(this.activeVehicleId);
    if (focusPose && rp.playing) {
      const speedMs = Math.hypot(focusPose.velocity.x, focusPose.velocity.z);
      const gear = computeGearAndRpm(
        { forwardSpeedMs: speedMs, transmissionMode: 'auto', manualGear: 1, config: { topSpeedMs: focusSpec.topSpeedMs } },
        speedMs > 2 ? 0.8 : 0,
      );
      this.lastRpmNorm = gear.rpmNorm;
      quat.getForward(this.acousticFwdScratch, focusPose.rotation);
      const replayAcoustics = queryAcousticSpace(this.sim.city, focusPose.position, this.acousticFwdScratch);
      this.audio.update({
        engine: focusSpec.engineSound,
        rpm: gear.rpmNorm,
        throttle: speedMs > 2 ? 0.75 : 0.05,
        speedMs,
        skidding: focusPose.drifting,
        surface: 'asphalt',
        grounded: !focusPose.airborne,
        dt: stepDelta,
        gear: gear.gear,
        cameraMode: this.replayShotKind === 'bumper' ? 'bumper' : 'chase',
        drivetrain: focusSpec.drivetrain,
        acoustics: replayAcoustics,
      });
    } else {
      this.audio.update(idleDrive(focusSpec.engineSound));
    }
    this.audio.updateEmitters([]);
  }

  private readonly render = (alpha: number, fps: number, frameDt: number): void => {
    this.lastFps = fps;
    this.ecs.stepRender(alpha, frameDt, this.shownClock);

    const rateHz = this.replayPlayer || this.fastTravel.active || this.rewinding || this.swapBannerTimer > 0 ? 30 : GameWorld.TELEMETRY_HZ;
    this.hudEmitAccum += frameDt;
    if (this.hudEmitAccum >= 1 / rateHz) {
      this.hudEmitAccum = 0;
      this.emitTelemetry();
    }
  };

  /** Whom the player races now, for the marks on the maps. */
  private raceInProgress(): RaceInProgress {
    if (this.onlineRace.racing) {
      const { race } = this.realtime.getStatus();
      return { peers: new Set(race?.racers.filter((r) => r.slot >= 0).map((r) => r.peerId)) };
    }
    const { opponentId } = this.onlineDuel;
    if (opponentId) return { peers: new Set([opponentId]) };
    const mission = this.missions.getCurrentMission();
    return { rivals: this.missions.eventRunning && mission.hasRivals && this.sim.rivals.enabled ? { carClass: mission.carClass, opponents: mission.setup?.opponents } : null };
  }

  /** The places in the race being driven, against AI rivals or the room's players; null outside one. */
  private raceStandings(): StandingRow[] | null {
    const { missions } = this;
    const { position } = this.vehicle;
    const mission = missions.getCurrentMission();
    const status = this.realtime.getStatus();
    if (this.onlineRace.racing) {
      const { race } = status;
      const peers = status.peers.flatMap((p) => (p.lastSnapshot ? [{ peerId: p.peerId, x: p.lastSnapshot.position.x, y: p.lastSnapshot.position.y, z: p.lastSnapshot.position.z }] : []));
      const racers = onlineRacers(race, status.localPeerId, missions.course, position, peers);
      const running = race?.phase === 'racing' ? performance.now() - status.raceReceivedAt : 0;
      return this.standings.update(`online:${mission.id}`, ((race?.elapsedMs ?? 0) + running) / 1000, racers, true);
    }
    // Over: the list stays as it was at the line, as long as the result does.
    if (missions.state !== 'idle' && missions.state !== 'active') return missions.resultShown ? this.standings.current : null;
    const racers: Racer[] = [];
    if (mission.hasRivals && this.sim.rivals.enabled) {
      for (const id of this.ecs.query(RivalBrainComponent, KinematicBodyComponent)) {
        const r = this.ecs.requireComponent(id, RivalBrainComponent);
        if (!r.racesIn(mission.carClass, mission.setup?.opponents)) continue;
        const at = this.ecs.requireComponent(id, KinematicBodyComponent).body.position;
        racers.push({ id: String(id), name: r.name, me: false, distanceM: courseDistance(missions.course, r, at.x, at.z, at.y), finishSec: r.finished ? r.lastGateTime : null });
      }
      const name = getVehicleArchetype(this.activeVehicleId).name;
      racers.push({ id: 'me', name, me: true, distanceM: missions.playerCourseDistance(position), finishSec: null });
    }
    return this.standings.update(mission.id, missions.elapsed, racers);
  }

  private emitTelemetry(): void {
    const rp = this.replayPlayer;
    const fp = this.sim.raceReplay.getMemoryFootprint();
    const focusRoster = rp?.getRoster().find((r) => r.slot === this.replayFocusSlot);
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
        garage: this.garage.getFor(this.activeVehicleId),
        stickShiftMode: this.sim.stickShiftMode,
        policeChasing: this.sim.anyPoliceChasing,
        policeSearching: this.sim.policeSearching,
        sinking: this.sim.sinking,
        busted: this.sim.busted,
        bustLeftSec: this.sim.bustLeftSec,
        topSpeedKmh: this.topSpeedKmh,
        fps: this.lastFps,
        drawCalls: this.renderer.lastDrawCalls,
        timeTrial: this.timeTrial.state,
        standings: this.raceStandings(),
        menuLock: this.menuLock,
        rewinding: this.rewinding,
        rewindAvailableSec: this.sim.rewind.availableSeconds,
        rewindCursorSec: this.sim.rewind.rewindCursorSeconds,
        rewindDurationSec: this.sim.rewind.durationSec,
        fastTravelActive: this.fastTravel.active,
        fastTravelFade: this.fastTravel.fade,
        fastTravelLabel: this.fastTravel.target?.label ?? null,
        fastTravelProgress: this.fastTravel.readinessProgress,
        carSwapping: this.swapBannerTimer > 0,
        roamers: this.sim.getRoamerSummary(),
        duel: this.onlineDuel.hud(performance.now()),
        duelFinish: this.onlineDuel.finish,
        playerNearby: this.playerNearby,
        race: this.raceInProgress(),
        replayAvailable: this.canOpenReplayTheatre,
        replayActive: rp !== null,
        replayPlaying: rp?.playing ?? false,
        replayTimeSec: rp?.currentTimeSec ?? 0,
        replayDurationSec: rp ? rp.durationSec : fp.durationSec,
        replaySpeed: rp?.playbackSpeed ?? 1,
        replayCameraMode: this.replayDirector.mode,
        replayDirectorShot: this.replayShotKind,
        replayFocusSlot: this.replayFocusSlot,
        replayFocusName: focusRoster?.name ?? getVehicleArchetype(this.activeVehicleId).name,
        replayCars: this.replayCarsSummary,
      }),
    );
  }
}

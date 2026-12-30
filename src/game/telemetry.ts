import type { DuelHud, PlayerNearby } from './onlineDuel';
import type { CarClass } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import type { MixerVolumes } from './services/SettingsService';
import {
  ActiveComponent,
  HelicopterComponent,
  KinematicBodyComponent,
  ParkedCarComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  RoamerBrainComponent,
  TailTargetComponent,
  TrafficBrainComponent,
  TransformComponent,
} from '@metro/sim/ecs/components';
import type { RoamerTelemetrySummary } from '@metro/sim/ecs/roamerSystem';
import { RemoteVehicleComponent } from '../ecs/presentationComponents';
import { clamp, quat, vec3, Vec3 } from '@metro/sim/engine/math';
import type { WeatherMode } from '../engine/particles';
import type { RimFinish, RimSpokeCount } from '../engine/vehicleMesh';
import { DEFAULT_GARAGE_KITS, GarageCustomization, GarageKitSelection } from './services/GarageSettings';
import {
  ENGINE_REDLINE_NORM,
  MANUAL_GEAR_TOP_FRACTIONS,
  RaycastVehicle,
  SurfaceType,
  TransmissionMode,
  VehicleTuning,
} from '@metro/sim/engine/physics';
import type { GraphicsQuality, TimeOfDay } from '../engine/renderer';
import type { CameraMode } from './chaseCamera';
import type { DifficultyTier, MissionHudState, MissionManager } from '@metro/sim/game/missions';
import type { ReplayCameraMode, ReplayShotKind } from '@metro/sim/sim/replayDirector';
import type { TimeTrialHud } from './timeTrial';
import { BUSTED_MESSAGE } from '@metro/sim/game/bustSpot';
import type { MenuLock } from './menuLock';
import type { StandingRow } from './raceStandings';
import { SPLASH_MESSAGE } from '@metro/sim/game/river';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import { GuidedCar, planGuideRoute, RoutePoint } from '@metro/sim/game/roadRoute';
import type { SignalMode } from './carSignals';
import type { TouchGas } from '../engine/input';
import type { WorldSettings } from './services/SettingsService';
import type { DrivetrainType, VehicleArchetypeId, VehicleArchetypeSpec } from '@metro/sim/game/vehicles';

/*
 * Builds the HUD snapshot the UI receives on the TELEMETRY event. Pure reads:
 * nothing here changes the world.
 */

export interface MinimapPeerPose {
  peerId: string;
  name: string;
  x: number;
  z: number;
  /** In the race the player is in. */
  racing?: boolean;
}

export interface MinimapAgentMarker {
  x: number;
  z: number;
  kind: 'traffic' | 'police' | 'rival' | 'roamer' | 'train' | 'tail' | 'helicopter';
  chasing?: boolean;
  /** In the race the player is in. */
  racing?: boolean;
  /** A street racer in a race with other street racers. */
  racesOthers?: boolean;
}

const RACING = { racing: true } as const;

/** Whom the player races right now. */
export interface RaceInProgress {
  /** An event that AI rivals race in, for which class of cars (none: all of them), and how many if the player chose that. */
  rivals?: { carClass?: CarClass; opponents?: number } | null;
  /** The players in the online race, by peer id. */
  peers?: ReadonlySet<string>;
}

export interface ReplayCarSummary {
  slot: number;
  name: string;
  role: string;
}

export interface TelemetrySnapshot {
  speedKmh: number;
  speedMph: number;
  rpmNorm: number;
  gear: string;
  transmissionMode: TransmissionMode;
  health: number;
  engineHealth: number;
  engineHeat: number;
  engineTempC: number;
  nitro: number;
  nitroActive: boolean;
  overRevving: boolean;
  stickShiftMode: boolean;
  cleanShifts: number;
  overRevEvents: number;
  deformLevels: [number, number, number, number];
  garagePaintHex: string | null;
  garageRimFinish: RimFinish;
  garageRimSpokes: RimSpokeCount;
  garageHasStripes: boolean;
  garageKits: GarageKitSelection;
  garageTuning: VehicleTuning;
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
  rearViewMirror: boolean;
  signalMode: SignalMode;
  touchGas: TouchGas;
  vibration: boolean;
  retroMode: boolean;
  fogEnabled: boolean;
  graphicsQuality: GraphicsQuality;
  sharpness: WorldSettings['sharpness'];
  /** Mixer volumes, 0..1 per channel. */
  volumes: MixerVolumes;
  /** Radio station id, or `off`. */
  radioStation: string;
  policeRadio: boolean;
  spottedSiren: boolean;
  frameReadout: boolean;
  headlightsMode: 'auto' | 'on' | 'off';
  timeOfDay: TimeOfDay;
  weather: WeatherMode;
  difficulty: DifficultyTier;
  trafficDensity: number;
  policeDensity: number;
  policeChasing: boolean;
  /** Still after the player, but none of them sees where they are. */
  policeSearching: boolean;
  audioMuted: boolean;
  missionWins: number;
  unlockAll: boolean;
  fps: number;
  drawCalls: number;
  ecsEntityCount: number;
  drawbridgeOpenRatio: number;
  /** The level has a drawbridge (the header only reports one that exists). */
  hasDrawbridge: boolean;
  /** Seconds left before a cop beside the player catches them; null when none is about to. */
  bustLeftSec: number | null;
  /** Shown big on screen while the car sinks in the river or the player is busted; null otherwise. */
  bigMessage: string | null;
  playerX: number;
  playerZ: number;
  playerHeadingRad: number;
  remotePeers: MinimapPeerPose[];
  aiMarkers: MinimapAgentMarker[];
  bubbleTrafficCount: number;
  roamers: RoamerTelemetrySummary;
  /** The race with another player, from the question to its result. */
  duel: DuelHud | null;
  /** Another player who can be asked for a race now. */
  playerNearby: PlayerNearby | null;
  /** The finish of a race met on the road, against a street racer or another player. */
  streetFinish: { x: number; z: number } | null;
  mission: MissionHudState;
  gpsPath: RoutePoint[];
  /** The places in a race against others, first to last; null outside one. */
  standings: StandingRow[] | null;
  /** Why the menu offers no car change, repair or fast travel. */
  menuLock: MenuLock | null;
  /** The time trial being driven, if any. */
  timeTrial: TimeTrialHud | null;
  rewinding: boolean;
  rewindAvailableSec: number;
  rewindCursorSec: number;
  rewindDurationSec: number;
  fastTravelActive: boolean;
  fastTravelFade: number;
  fastTravelLabel: string | null;
  fastTravelProgress: number;
  carSwapping: boolean;
  replayAvailable: boolean;
  replayActive: boolean;
  replayPlaying: boolean;
  replayTimeSec: number;
  replayDurationSec: number;
  replaySpeed: number;
  replayCameraMode: ReplayCameraMode;
  replayDirectorShot: ReplayShotKind;
  replayFocusSlot: number;
  replayFocusName: string;
  replayCars: readonly ReplayCarSummary[];
}

/** What the gearbox shows: gear label (R, N, 1-5, M1-M5) and needle position 0..1. */
export interface GearReadout {
  gear: string;
  rpmNorm: number;
}

/** The parts of the player's car the gear readout depends on. */
export interface GearboxView {
  forwardSpeedMs: number;
  transmissionMode: TransmissionMode;
  manualGear: number;
  config: { topSpeedMs: number };
}

/**
 * Derive the displayed gear and RPM from speed (the arcade gearbox has no
 * real engine model). `throttle` only matters in manual neutral, where it revs.
 */
export function computeGearAndRpm(vehicle: GearboxView, throttle: number): GearReadout {
  const speedMs = Math.abs(vehicle.forwardSpeedMs);
  const speedKmh = Math.round(speedMs * 3.6);
  const maxKmh = Math.round(vehicle.config.topSpeedMs * 3.6);

  if (vehicle.transmissionMode === 'manual') {
    const g = vehicle.manualGear;
    if (g === -1) {
      return { gear: 'R', rpmNorm: clamp(0.18 + speedMs / 22, 0.18, 0.96) };
    }
    if (g === 0) {
      const rev = throttle * 0.72;
      return { gear: 'N', rpmNorm: clamp(0.16 + rev, 0.16, 0.9) };
    }
    const high = maxKmh * (MANUAL_GEAR_TOP_FRACTIONS[g] ?? 1.0);
    const low = g === 1 ? 0 : maxKmh * (MANUAL_GEAR_TOP_FRACTIONS[g - 1] ?? 0) * 0.65;
    const rawRatio = speedKmh / Math.max(high, 10);
    let rpm = clamp(0.2 + ((speedKmh - low) / Math.max(high - low, 10)) * 0.78, 0.2, 0.99);
    if (rawRatio >= ENGINE_REDLINE_NORM) {
      rpm = clamp(ENGINE_REDLINE_NORM + ((rawRatio - ENGINE_REDLINE_NORM) / (1 - ENGINE_REDLINE_NORM)) * (0.99 - ENGINE_REDLINE_NORM), ENGINE_REDLINE_NORM, 0.99);
    }
    return { gear: `M${g}`, rpmNorm: rpm };
  }

  if (vehicle.forwardSpeedMs < -0.6) {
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

/** Peers and AI agents as minimap dots. Agents switched off by a density slider are left out. */
export function collectMinimapMarkers(
  ecs: ECSWorld,
  trainPose: { x: number; z: number },
  race: Readonly<RaceInProgress> = {},
): { remotePeers: MinimapPeerPose[]; aiMarkers: MinimapAgentMarker[] } {
  const remotePeers: MinimapPeerPose[] = [];
  const remoteEntities = ecs.query(RemoteVehicleComponent, TransformComponent);
  for (let i = 0; i < remoteEntities.length; i++) {
    const remote = ecs.requireComponent(remoteEntities[i], RemoteVehicleComponent);
    if (!remote.ghost && (remote.outOfBubble || remote.ghostAlpha <= 0.03)) continue;
    const tf = ecs.requireComponent(remoteEntities[i], TransformComponent);
    remotePeers.push({ peerId: remote.peerId, name: remote.name, x: tf.position.x, z: tf.position.z, ...(!remote.ghost && race.peers?.has(remote.peerId) ? RACING : {}) });
  }

  const aiMarkers: MinimapAgentMarker[] = [{ x: trainPose.x, z: trainPose.z, kind: 'train' }];
  const agents = ecs.query(KinematicBodyComponent, ActiveComponent);
  for (let i = 0; i < agents.length; i++) {
    const id = agents[i];
    if (!ecs.requireComponent(id, ActiveComponent).active) continue;
    const { position } = ecs.requireComponent(id, KinematicBodyComponent).body;
    const cop = ecs.getComponent(id, PoliceBrainComponent);
    if (cop) {
      // A wreck is no threat, and is off the map until it drives again.
      if (cop.wrecked) continue;
      aiMarkers.push({ x: position.x, z: position.z, kind: 'police', chasing: cop.chasing });
    } else if (ecs.hasComponent(id, RivalBrainComponent)) {
      const racing = !!race.rivals && ecs.requireComponent(id, RivalBrainComponent).racesIn(race.rivals.carClass, race.rivals.opponents);
      aiMarkers.push({ x: position.x, z: position.z, kind: 'rival', ...(racing ? RACING : {}) });
    } else if (ecs.hasComponent(id, RoamerBrainComponent)) {
      const racer = ecs.requireComponent(id, RoamerBrainComponent);
      aiMarkers.push({ x: position.x, z: position.z, kind: 'roamer', ...(racer.challenged ? RACING : racer.race === 'race' ? { racesOthers: true } : {}) });
    } else if (ecs.hasComponent(id, TailTargetComponent)) {
      aiMarkers.push({ x: position.x, z: position.z, kind: 'tail' });
    } else if (ecs.hasComponent(id, TrafficBrainComponent) && !ecs.getComponent(id, ParkedCarComponent)?.parked) {
      aiMarkers.push({ x: position.x, z: position.z, kind: 'traffic' });
    }
  }
  for (const id of ecs.query(HelicopterComponent, ActiveComponent)) {
    const { x, z } = ecs.requireComponent(id, HelicopterComponent);
    if (ecs.requireComponent(id, ActiveComponent).active) aiMarkers.push({ x, z, kind: 'helicopter' });
  }
  return { remotePeers, aiMarkers };
}

/** Everything the HUD snapshot is read from. */
export interface TelemetrySources {
  ecs: ECSWorld;
  vehicle: RaycastVehicle;
  spec: VehicleArchetypeSpec;
  gear: GearReadout;
  settings: Readonly<WorldSettings>;
  missions: MissionManager;
  city: {
    /** The level's own breakables, without the police barriers in store. */
    bake: { props: { length: number } };
    drawbridgeOpenRatio: number;
    drawbridge?: unknown;
    trainPose: { x: number; z: number };
    roadGraph?: CityRoadGraph;
  };
  progression: { missionWins: number; unlockAll: boolean };
  garage?: GarageCustomization;
  stickShiftMode?: boolean;
  policeChasing: boolean;
  /** Still after the player, but none of them sees where they are. */
  policeSearching: boolean;
  /** The car went into the river and is sinking before it is put back on the bank. */
  sinking?: boolean;
  /** The police caught the player. */
  busted?: boolean;
  bustLeftSec?: number | null;
  topSpeedKmh: number;
  fps: number;
  drawCalls: number;
  timeTrial?: TimeTrialHud | null;
  standings?: StandingRow[] | null;
  menuLock?: MenuLock | null;
  rewinding?: boolean;
  rewindAvailableSec?: number;
  rewindCursorSec?: number;
  rewindDurationSec?: number;
  fastTravelActive?: boolean;
  fastTravelFade?: number;
  fastTravelLabel?: string | null;
  fastTravelProgress?: number;
  carSwapping?: boolean;
  roamers?: RoamerTelemetrySummary;
  duel?: DuelHud | null;
  /** The finish of a race with another player. */
  duelFinish?: { x: number; z: number } | null;
  playerNearby?: PlayerNearby | null;
  race?: RaceInProgress;
  replayAvailable?: boolean;
  replayActive?: boolean;
  replayPlaying?: boolean;
  replayTimeSec?: number;
  replayDurationSec?: number;
  replaySpeed?: number;
  replayCameraMode?: ReplayCameraMode;
  replayDirectorShot?: ReplayShotKind;
  replayFocusSlot?: number;
  replayFocusName?: string;
  replayCars?: readonly ReplayCarSummary[];
}

const tmpForward: Vec3 = vec3.create();
/** The middle of a car is about this far above the road. */
const RIDE_HEIGHT_M = 0.6;
let gpsCacheGraph: CityRoadGraph | undefined;
let gpsCacheFromX = 0;
let gpsCacheFromZ = 0;
let gpsCacheToX = 0;
let gpsCacheToZ = 0;
let gpsCachePath: RoutePoint[] = [];

function resolveGpsPath(
  graph: CityRoadGraph | undefined,
  car: GuidedCar,
  target: { x: number; z: number } | null,
): RoutePoint[] {
  if (!graph || !target || graph.nodes.length === 0) return [];
  if (
    gpsCacheGraph === graph &&
    Math.hypot(car.x - gpsCacheFromX, car.z - gpsCacheFromZ) < 8 &&
    Math.hypot(target.x - gpsCacheToX, target.z - gpsCacheToZ) < 1.5
  ) {
    return gpsCachePath;
  }
  gpsCacheGraph = graph;
  gpsCacheFromX = car.x;
  gpsCacheFromZ = car.z;
  gpsCacheToX = target.x;
  gpsCacheToZ = target.z;
  gpsCachePath = planGuideRoute(graph, car, target.x, target.z);
  return gpsCachePath;
}

export function buildTelemetry(src: TelemetrySources): TelemetrySnapshot {
  const { vehicle, spec, settings } = src;
  const speedMs = Math.abs(vehicle.forwardSpeedMs);
  quat.getForward(tmpForward, vehicle.rotation);
  const { remotePeers, aiMarkers } = collectMinimapMarkers(src.ecs, src.city.trainPose, src.race);
  const missionHud = src.missions.getHudState(vehicle.position, tmpForward);
  const challenge = src.roamers?.challenge;
  const streetFinish = src.duelFinish ?? (challenge?.status === 'active' ? { x: challenge.finishX, z: challenge.finishZ } : null);
  const gpsTarget =
    missionHud.targetPosition && missionHud.status === 'active'
      ? missionHud.targetPosition
      : streetFinish;

  return {
    speedKmh: Math.round(speedMs * 3.6),
    speedMph: Math.round(speedMs * 2.23694),
    rpmNorm: src.gear.rpmNorm,
    gear: src.gear.gear,
    transmissionMode: vehicle.transmissionMode,
    health: Math.round(vehicle.health),
    engineHealth: Math.round(vehicle.engineHealth),
    engineHeat: Number(vehicle.engineHeat.toFixed(2)),
    engineTempC: Math.round(vehicle.engineTempC),
    nitro: Number(vehicle.nitro.toFixed(3)),
    nitroActive: vehicle.isNitroActive,
    overRevving: vehicle.isOverRevving,
    stickShiftMode: Boolean(src.stickShiftMode),
    cleanShifts: vehicle.cleanShifts,
    overRevEvents: vehicle.overRevEvents,
    deformLevels: [...vehicle.deformLevels],
    garagePaintHex: src.garage?.paintHex ?? null,
    garageRimFinish: src.garage?.rimFinish ?? 'alloy',
    garageRimSpokes: src.garage?.rimSpokes ?? 5,
    garageHasStripes: src.garage?.hasStripes ?? false,
    garageKits: src.garage?.kits ?? { ...DEFAULT_GARAGE_KITS },
    garageTuning: src.garage?.tuning ?? {
      gearRatio: 0,
      suspensionStiffness: 1,
      rideHeightOffset: 0,
      driftGripBias: 0,
      brakeBalance: 1,
    },
    disabledTimer: vehicle.disabledTimer,
    surface: vehicle.currentSurface,
    vehicleId: spec.id,
    vehicleName: spec.name,
    drivetrain: spec.drivetrain,
    isDrifting: vehicle.isDrifting,
    airborne: vehicle.groundedCount === 0,
    propsSmashed: vehicle.propsSmashed,
    totalProps: src.city.bake.props.length,
    topSpeedKmh: src.topSpeedKmh,
    cameraMode: settings.cameraMode,
    wideFov: settings.wideFov,
    rearViewMirror: settings.rearViewMirror,
    signalMode: settings.signalMode,
    touchGas: settings.touchGas,
    vibration: settings.vibration,
    retroMode: settings.retroMode,
    fogEnabled: settings.fogEnabled,
    graphicsQuality: settings.graphicsQuality,
    sharpness: settings.sharpness,
    volumes: settings.volumes,
    radioStation: settings.radioStation,
    policeRadio: settings.policeRadio,
    spottedSiren: settings.spottedSiren,
    frameReadout: settings.frameReadout,
    headlightsMode: settings.headlightsMode,
    timeOfDay: settings.timeOfDay,
    weather: settings.weather,
    difficulty: src.missions.difficulty,
    trafficDensity: settings.trafficDensity,
    policeDensity: settings.policeDensity,
    policeChasing: src.policeChasing,
    policeSearching: src.policeSearching,
    audioMuted: settings.audioMuted,
    missionWins: src.progression.missionWins,
    unlockAll: src.progression.unlockAll,
    fps: src.fps,
    drawCalls: src.drawCalls,
    ecsEntityCount: src.ecs.getEntityCount(),
    drawbridgeOpenRatio: src.city.drawbridgeOpenRatio,
    hasDrawbridge: src.city.drawbridge !== undefined,
    bustLeftSec: src.bustLeftSec ?? null,
    bigMessage: src.busted ? BUSTED_MESSAGE : src.sinking ? SPLASH_MESSAGE : null,
    playerX: vehicle.position.x,
    playerZ: vehicle.position.z,
    playerHeadingRad: Math.atan2(tmpForward.x, -tmpForward.z),
    remotePeers,
    aiMarkers,
    bubbleTrafficCount: aiMarkers.filter((m) => m.kind === 'traffic').length,
    duel: src.duel ?? null,
    playerNearby: src.playerNearby ?? null,
    streetFinish,
    roamers: src.roamers ?? {
      activeCount: 0,
      promotedCount: 0,
      assetBudgetUsed: 0,
      assetBudgetMax: 8,
      candidate: null,
      challenge: null,
    },
    mission: missionHud,
    standings: src.standings ?? null,
    menuLock: src.menuLock ?? null,
    gpsPath: resolveGpsPath(
      src.city.roadGraph,
      { x: vehicle.position.x, y: vehicle.position.y - RIDE_HEIGHT_M, z: vehicle.position.z, facingX: tmpForward.x, facingZ: tmpForward.z },
      gpsTarget,
    ),
    // A copy: the session changes its own as the run goes on.
    timeTrial: src.timeTrial
      ? {
          ...src.timeTrial,
          ghost: src.timeTrial.ghost && { ...src.timeTrial.ghost },
          result: src.timeTrial.result && { ...src.timeTrial.result },
        }
      : null,
    rewinding: Boolean(src.rewinding),
    rewindAvailableSec: src.rewindAvailableSec ?? 0,
    rewindCursorSec: src.rewindCursorSec ?? 0,
    rewindDurationSec: src.rewindDurationSec ?? 30,
    fastTravelActive: Boolean(src.fastTravelActive),
    fastTravelFade: src.fastTravelFade ?? 0,
    fastTravelLabel: src.fastTravelLabel ?? null,
    fastTravelProgress: src.fastTravelProgress ?? 0,
    carSwapping: Boolean(src.carSwapping),
    replayAvailable: Boolean(src.replayAvailable),
    replayActive: Boolean(src.replayActive),
    replayPlaying: Boolean(src.replayPlaying),
    replayTimeSec: src.replayTimeSec ?? 0,
    replayDurationSec: src.replayDurationSec ?? 0,
    replaySpeed: src.replaySpeed ?? 1,
    replayCameraMode: src.replayCameraMode ?? 'auto',
    replayDirectorShot: src.replayDirectorShot ?? 'trackside',
    replayFocusSlot: src.replayFocusSlot ?? 0,
    replayFocusName: src.replayFocusName ?? spec.name,
    replayCars: src.replayCars ?? [],
  };
}

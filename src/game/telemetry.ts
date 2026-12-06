import { ECSWorld } from '@metro/shared';
import type { MixerVolumes } from './services/SettingsService';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PoliceBrainComponent,
  RivalBrainComponent,
  TailTargetComponent,
  TrafficBrainComponent,
  TransformComponent,
} from '@metro/sim/ecs/components';
import { RemoteVehicleComponent } from '../ecs/presentationComponents';
import { clamp, quat, vec3, Vec3 } from '@metro/sim/engine/math';
import type { WeatherMode } from '../engine/particles';
import type { RaycastVehicle, SurfaceType, TransmissionMode } from '@metro/sim/engine/physics';
import type { GraphicsQuality, TimeOfDay } from '../engine/renderer';
import type { CameraMode } from './chaseCamera';
import type { DifficultyTier, MissionHudState, MissionManager } from '@metro/sim/game/missions';
import type { TimeTrialHud } from './timeTrial';
import { SPLASH_MESSAGE } from '@metro/sim/game/river';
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
}

export interface MinimapAgentMarker {
  x: number;
  z: number;
  kind: 'traffic' | 'police' | 'rival' | 'train' | 'tail';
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
  rearViewMirror: boolean;
  retroMode: boolean;
  fogEnabled: boolean;
  graphicsQuality: GraphicsQuality;
  /** Mixer volumes, 0..1 per channel. */
  volumes: MixerVolumes;
  /** Radio station id, or `off`. */
  radioStation: string;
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
  /** The level has a drawbridge (the header only reports one that exists). */
  hasDrawbridge: boolean;
  /** Shown big on screen while the car is sinking in the river; null otherwise. */
  splashMessage: string | null;
  playerX: number;
  playerZ: number;
  playerHeadingRad: number;
  remotePeers: MinimapPeerPose[];
  aiMarkers: MinimapAgentMarker[];
  mission: MissionHudState;
  /** The time trial being driven, if any. */
  timeTrial: TimeTrialHud | null;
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
    const gearTopFractions = [0, 0.25, 0.45, 0.66, 0.85, 1.0];
    const high = maxKmh * gearTopFractions[g];
    const low = g === 1 ? 0 : maxKmh * gearTopFractions[g - 1] * 0.65;
    const rpm = clamp(0.22 + ((speedKmh - low) / Math.max(high - low, 10)) * 0.75, 0.2, 0.99);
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
): { remotePeers: MinimapPeerPose[]; aiMarkers: MinimapAgentMarker[] } {
  const remotePeers: MinimapPeerPose[] = [];
  const remoteEntities = ecs.query(RemoteVehicleComponent, TransformComponent);
  for (let i = 0; i < remoteEntities.length; i++) {
    const remote = ecs.requireComponent(remoteEntities[i], RemoteVehicleComponent);
    const tf = ecs.requireComponent(remoteEntities[i], TransformComponent);
    remotePeers.push({ peerId: remote.peerId, name: remote.name, x: tf.position.x, z: tf.position.z });
  }

  const aiMarkers: MinimapAgentMarker[] = [{ x: trainPose.x, z: trainPose.z, kind: 'train' }];
  const agents = ecs.query(KinematicBodyComponent, ActiveComponent);
  for (let i = 0; i < agents.length; i++) {
    const id = agents[i];
    if (!ecs.requireComponent(id, ActiveComponent).active) continue;
    const { position } = ecs.requireComponent(id, KinematicBodyComponent).body;
    const cop = ecs.getComponent(id, PoliceBrainComponent);
    if (cop) {
      aiMarkers.push({ x: position.x, z: position.z, kind: 'police', chasing: cop.chasing });
    } else if (ecs.hasComponent(id, RivalBrainComponent)) {
      aiMarkers.push({ x: position.x, z: position.z, kind: 'rival' });
    } else if (ecs.hasComponent(id, TailTargetComponent)) {
      aiMarkers.push({ x: position.x, z: position.z, kind: 'tail' });
    } else if (ecs.hasComponent(id, TrafficBrainComponent)) {
      aiMarkers.push({ x: position.x, z: position.z, kind: 'traffic' });
    }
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
    props: { length: number };
    drawbridgeOpenRatio: number;
    drawbridge?: unknown;
    trainPose: { x: number; z: number };
  };
  progression: { missionWins: number; unlockAll: boolean };
  policeChasing: boolean;
  /** The car went into the river and is sinking before it is put back on the bank. */
  sinking?: boolean;
  topSpeedKmh: number;
  fps: number;
  drawCalls: number;
  timeTrial?: TimeTrialHud | null;
}

const tmpForward: Vec3 = vec3.create();

export function buildTelemetry(src: TelemetrySources): TelemetrySnapshot {
  const { vehicle, spec, settings } = src;
  const speedMs = Math.abs(vehicle.forwardSpeedMs);
  quat.getForward(tmpForward, vehicle.rotation);
  const { remotePeers, aiMarkers } = collectMinimapMarkers(src.ecs, src.city.trainPose);

  return {
    speedKmh: Math.round(speedMs * 3.6),
    speedMph: Math.round(speedMs * 2.23694),
    rpmNorm: src.gear.rpmNorm,
    gear: src.gear.gear,
    transmissionMode: vehicle.transmissionMode,
    health: Math.round(vehicle.health),
    disabledTimer: vehicle.disabledTimer,
    surface: vehicle.currentSurface,
    vehicleId: spec.id,
    vehicleName: spec.name,
    drivetrain: spec.drivetrain,
    isDrifting: vehicle.isDrifting,
    airborne: vehicle.groundedCount === 0,
    propsSmashed: vehicle.propsSmashed,
    totalProps: src.city.props.length,
    topSpeedKmh: src.topSpeedKmh,
    cameraMode: settings.cameraMode,
    wideFov: settings.wideFov,
    rearViewMirror: settings.rearViewMirror,
    retroMode: settings.retroMode,
    fogEnabled: settings.fogEnabled,
    graphicsQuality: settings.graphicsQuality,
    volumes: settings.volumes,
    radioStation: settings.radioStation,
    headlightsMode: settings.headlightsMode,
    timeOfDay: settings.timeOfDay,
    weather: settings.weather,
    difficulty: src.missions.difficulty,
    trafficDensity: settings.trafficDensity,
    policeDensity: settings.policeDensity,
    policeChasing: src.policeChasing,
    audioMuted: settings.audioMuted,
    missionWins: src.progression.missionWins,
    unlockAll: src.progression.unlockAll,
    fps: src.fps,
    drawCalls: src.drawCalls,
    ecsEntityCount: src.ecs.getEntityCount(),
    drawbridgeOpenRatio: src.city.drawbridgeOpenRatio,
    hasDrawbridge: src.city.drawbridge !== undefined,
    splashMessage: src.sinking ? SPLASH_MESSAGE : null,
    playerX: vehicle.position.x,
    playerZ: vehicle.position.z,
    playerHeadingRad: Math.atan2(tmpForward.x, -tmpForward.z),
    remotePeers,
    aiMarkers,
    mission: src.missions.getHudState(vehicle.position, tmpForward),
    // A copy: the session changes its own as the run goes on.
    timeTrial: src.timeTrial
      ? {
          ...src.timeTrial,
          ghost: src.timeTrial.ghost && { ...src.timeTrial.ghost },
          result: src.timeTrial.result && { ...src.timeTrial.result },
        }
      : null,
  };
}

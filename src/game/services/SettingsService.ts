import { clamp } from '../../engine/math';
import type { WeatherMode } from '../../engine/particles';
import type { GraphicsQuality, TimeOfDay } from '../../engine/renderer';
import { CAMERA_MODES, CameraMode } from '../chaseCamera';

export type HeadlightsMode = 'auto' | 'on' | 'off';

/** Player-facing world and presentation settings. Plain data, safe to snapshot. */
export interface WorldSettings {
  timeOfDay: TimeOfDay;
  weather: WeatherMode;
  retroMode: boolean;
  fogEnabled: boolean;
  headlightsMode: HeadlightsMode;
  trafficDensity: number;
  policeDensity: number;
  cameraMode: CameraMode;
  wideFov: boolean;
  rearViewMirror: boolean;
  audioMuted: boolean;
  /** Shadows and post-processing: low is the 1999 look (blob shadows), high the full set. */
  graphicsQuality: GraphicsQuality;
}

export const DEFAULT_SETTINGS: Readonly<WorldSettings> = {
  timeOfDay: 'noon',
  weather: 'clear',
  retroMode: false,
  fogEnabled: true,
  headlightsMode: 'auto',
  trafficDensity: 0.75,
  policeDensity: 0.75,
  cameraMode: 'chase',
  wideFov: false,
  rearViewMirror: true,
  audioMuted: false,
  graphicsQuality: 'high',
};

/** Tyre grip per weather, applied to the player's car. */
export const WEATHER_GRIP: Readonly<Record<WeatherMode, number>> = {
  clear: 1.0,
  cloudy: 0.95,
  rain: 0.78,
  snow: 0.56,
};

const HEADLIGHT_POWER_ON = 1.55;
const RETRO_RESOLUTION_SCALE = 0.45;
const HEADLIGHT_CYCLE: Record<HeadlightsMode, HeadlightsMode> = { auto: 'on', on: 'off', off: 'auto' };

/**
 * The narrow slices of engine objects that settings drive. Structural types,
 * so tests can pass plain objects.
 */
export interface SettingsTargets {
  renderer: {
    applyEnvironment(timeOfDay: TimeOfDay, weather: WeatherMode): void;
    fogEnabled: boolean;
    headlightPower: number;
    retroResolutionScale: number;
    setGraphicsQuality(quality: GraphicsQuality): void;
  };
  vehicle: { weatherGripMultiplier: number };
  traffic: { density: number };
  police: { density: number };
  camera: { mode: CameraMode; wideFov: boolean };
  /** The render pass that draws the rear-view mirror. */
  mirror: { mirrorEnabled: boolean };
  audio: { setMuted(muted: boolean): void; unlock(): void };
  /** Called after the render resolution scale changes (the canvas must be resized). */
  onResolutionChanged?: () => void;
}

/**
 * Owns the world settings and pushes them into the renderer, physics, AI,
 * camera and audio. GameWorld delegates every settings command here, so the
 * settings have one source of truth that can be read, snapshotted and restored.
 */
export class SettingsService {
  private state: WorldSettings;

  constructor(
    private readonly targets: SettingsTargets,
    initial: Readonly<WorldSettings> = DEFAULT_SETTINGS,
  ) {
    this.state = { ...initial };
    this.applyAll();
  }

  public get(): Readonly<WorldSettings> {
    return this.state;
  }

  /** A copy for snapshots (session restore, saving). */
  public snapshot(): WorldSettings {
    return { ...this.state };
  }

  /** Replace every setting at once (e.g. after a WebGL context restore). */
  public restore(settings: Readonly<WorldSettings>): void {
    this.state = { ...DEFAULT_SETTINGS, ...settings };
    this.applyAll();
  }

  public setTimeOfDay(timeOfDay: TimeOfDay): void {
    this.state.timeOfDay = timeOfDay;
    this.applyLighting();
  }

  public setWeather(weather: WeatherMode): void {
    this.state.weather = weather;
    this.targets.vehicle.weatherGripMultiplier = WEATHER_GRIP[weather];
    this.applyLighting();
  }

  public toggleFog(): void {
    this.state.fogEnabled = !this.state.fogEnabled;
    this.applyLighting();
  }

  public cycleHeadlights(): void {
    this.state.headlightsMode = HEADLIGHT_CYCLE[this.state.headlightsMode];
    this.applyLighting();
  }

  public toggleRetroMode(): void {
    this.state.retroMode = !this.state.retroMode;
    this.applyRetro();
  }

  public setTrafficDensity(density: number): void {
    this.state.trafficDensity = clamp(density, 0, 1);
    this.targets.traffic.density = this.state.trafficDensity;
  }

  public setPoliceDensity(density: number): void {
    this.state.policeDensity = clamp(density, 0, 1);
    this.targets.police.density = this.state.policeDensity;
  }

  public cycleCamera(): void {
    const idx = CAMERA_MODES.indexOf(this.state.cameraMode);
    this.state.cameraMode = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
    this.targets.camera.mode = this.state.cameraMode;
  }

  public toggleWideFov(): void {
    this.state.wideFov = !this.state.wideFov;
    this.targets.camera.wideFov = this.state.wideFov;
  }

  public toggleRearViewMirror(): void {
    this.state.rearViewMirror = !this.state.rearViewMirror;
    this.targets.mirror.mirrorEnabled = this.state.rearViewMirror;
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.state.graphicsQuality = quality;
    this.targets.renderer.setGraphicsQuality(quality);
  }

  public toggleMute(): void {
    // A click is a user gesture: the browser lets the audio context start now.
    this.targets.audio.unlock();
    this.state.audioMuted = !this.state.audioMuted;
    this.targets.audio.setMuted(this.state.audioMuted);
  }

  private applyAll(): void {
    const { targets, state } = this;
    targets.vehicle.weatherGripMultiplier = WEATHER_GRIP[state.weather];
    targets.traffic.density = clamp(state.trafficDensity, 0, 1);
    targets.police.density = clamp(state.policeDensity, 0, 1);
    targets.camera.mode = state.cameraMode;
    targets.camera.wideFov = state.wideFov;
    targets.mirror.mirrorEnabled = state.rearViewMirror;
    targets.audio.setMuted(state.audioMuted);
    targets.renderer.setGraphicsQuality(state.graphicsQuality);
    this.applyLighting();
    this.applyRetro();
  }

  /** Fog, sun, sky and headlights all derive from time of day + weather + the overrides. */
  private applyLighting(): void {
    const { renderer } = this.targets;
    renderer.fogEnabled = this.state.fogEnabled;
    renderer.applyEnvironment(this.state.timeOfDay, this.state.weather);
    // applyEnvironment picks headlight power for the time of day ('auto'); the override wins.
    if (this.state.headlightsMode === 'on') renderer.headlightPower = HEADLIGHT_POWER_ON;
    else if (this.state.headlightsMode === 'off') renderer.headlightPower = 0;
  }

  private applyRetro(): void {
    const scale = this.state.retroMode ? RETRO_RESOLUTION_SCALE : 1.0;
    if (this.targets.renderer.retroResolutionScale === scale) return;
    this.targets.renderer.retroResolutionScale = scale;
    this.targets.onResolutionChanged?.();
  }
}

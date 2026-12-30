import type { MixerChannel } from '../../engine/audio';
import { clamp } from '@metro/sim/engine/math';
import { RACE_CHOICES } from '@metro/sim/game/content/raceChoices';
import type { WeatherMode } from '../../engine/particles';
import type { GraphicsQuality, TimeOfDay } from '../../engine/renderer';
import type { SignalMode } from '../carSignals';
import type { TouchGas } from '../../engine/input';
import { CAMERA_MODES, CameraMode } from '../chaseCamera';
import { DEFAULT_STATION_ID, nextStationId } from '../content/stations';

export type HeadlightsMode = 'auto' | 'on' | 'off';
export const HEADLIGHTS_MODES: readonly HeadlightsMode[] = ['auto', 'on', 'off'];

/** Mixer volumes, 0..1 per channel. */
export type MixerVolumes = Record<MixerChannel, number>;

export const DEFAULT_VOLUMES: Readonly<MixerVolumes> = {
  master: 1,
  engines: 1,
  sfx: 1,
  sirens: 1,
  ui: 1,
  music: 0.6,
  voice: 0.9,
};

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
  /** `auto`: drawn smaller while the graphics chip holds the game up. */
  sharpness: 'auto' | 'full';
  /** The audio mixer (roadmap 4.5). */
  volumes: MixerVolumes;
  /** The in-car radio: a station id, or `off`. */
  radioStation: string;
  /** Whether the police radio is heard and shown during a chase. */
  policeRadio: boolean;
  /** Whether a burst of siren tells that the police have spotted the player. */
  spottedSiren: boolean;
  /** Whether what each frame costs is shown. */
  frameReadout: boolean;
  /** The player's turn signals: by the wheels, or by two keys. */
  signalMode: SignalMode;
  /** Who works the gas on a touch screen. */
  touchGas: TouchGas;
  /** Whether a phone shakes on crashes and as nitro lights. */
  vibration: boolean;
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
  sharpness: 'full',
  volumes: DEFAULT_VOLUMES,
  radioStation: DEFAULT_STATION_ID,
  policeRadio: true,
  spottedSiren: true,
  frameReadout: false,
  signalMode: 'auto',
  touchGas: 'hand',
  vibration: true,
};

/** Tyre grip per weather, applied to the player's car. */
export const WEATHER_GRIP: Readonly<Record<WeatherMode, number>> = RACE_CHOICES.weatherGrip;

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
  audio: {
    setMuted(muted: boolean): void;
    unlock(): void;
    setVolume(channel: MixerChannel, volume: number): void;
    /** A station id, or `off`. */
    tuneRadio(stationId: string): void;
  };
  /** Called after a mixer volume or the radio station changes (to remember them). */
  onAudioChanged?: (settings: Readonly<WorldSettings>) => void;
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
  /** The weather while no race has its own. */
  private usual: WeatherMode;
  private usualTime: TimeOfDay;
  /** What a replay was driven in, while it is shown. */
  private scene: Readonly<Pick<WorldSettings, 'timeOfDay' | 'weather'>> | null = null;
  /** That of the race being driven, if the player chose one. */
  private raceWeather: WeatherMode | null = null;

  constructor(
    private readonly targets: SettingsTargets,
    initial: Readonly<WorldSettings> = DEFAULT_SETTINGS,
  ) {
    this.state = withDefaults(initial);
    this.usual = this.state.weather;
    this.usualTime = this.state.timeOfDay;
    this.applyAll();
  }

  public get(): Readonly<WorldSettings> {
    return this.state;
  }

  /** A copy for snapshots (session restore, saving). */
  public snapshot(): WorldSettings {
    return { ...this.state, timeOfDay: this.usualTime, weather: this.usual, volumes: { ...this.state.volumes } };
  }

  /** Replace every setting at once (e.g. after a WebGL context restore). */
  public restore(settings: Readonly<WorldSettings>): void {
    this.state = withDefaults(settings);
    this.usual = this.state.weather;
    this.usualTime = this.state.timeOfDay;
    this.state.weather = this.raceWeather ?? this.usual;
    this.applyAll();
  }

  public setTimeOfDay(timeOfDay: TimeOfDay): void {
    this.usualTime = timeOfDay;
    this.showSky();
  }

  /** Shows another time and weather for as long as a replay lasts; null brings back the player's own. */
  public setScene(scene: Readonly<Pick<WorldSettings, 'timeOfDay' | 'weather'>> | null): void {
    this.scene = scene;
    this.showSky();
  }

  /** The weather that is there when no race brings its own. */
  public get usualWeather(): WeatherMode {
    return this.usual;
  }

  public setWeather(weather: WeatherMode): void {
    this.usual = weather;
    this.showSky();
  }

  /** The weather the player chose for the race being driven; null brings back the usual one. */
  public setRaceWeather(weather: WeatherMode | null): void {
    if (weather === this.raceWeather) return;
    this.raceWeather = weather;
    this.showSky();
  }

  private showSky(): void {
    const weather = this.scene?.weather ?? this.raceWeather ?? this.usual;
    this.state.weather = weather;
    this.state.timeOfDay = this.scene?.timeOfDay ?? this.usualTime;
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

  public toggleSignalMode(): void {
    this.state.signalMode = this.state.signalMode === 'auto' ? 'manual' : 'auto';
  }

  public toggleTouchGas(): void {
    this.state.touchGas = this.state.touchGas === 'auto' ? 'hand' : 'auto';
  }

  public toggleVibration(): void {
    this.state.vibration = !this.state.vibration;
  }

  public toggleSpottedSiren(): void {
    this.state.spottedSiren = !this.state.spottedSiren;
  }

  public toggleFrameReadout(): void {
    this.state.frameReadout = !this.state.frameReadout;
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.state.graphicsQuality = quality;
    this.targets.renderer.setGraphicsQuality(quality);
  }

  public toggleSharpness(): void {
    this.state.sharpness = this.state.sharpness === 'auto' ? 'full' : 'auto';
  }

  public toggleMute(): void {
    // A click is a user gesture: the browser lets the audio context start now.
    this.targets.audio.unlock();
    this.state.audioMuted = !this.state.audioMuted;
    this.targets.audio.setMuted(this.state.audioMuted);
  }

  public setVolume(channel: MixerChannel, volume: number): void {
    if (!Number.isFinite(volume)) return;
    this.state.volumes = { ...this.state.volumes, [channel]: clamp(volume, 0, 1) };
    this.targets.audio.setVolume(channel, this.state.volumes[channel]);
    this.targets.onAudioChanged?.(this.state);
  }

  /** Tunes the radio to a station id, or `off`. */
  public setRadioStation(stationId: string): void {
    // A click or key press is a user gesture: the browser lets the audio context start now.
    this.targets.audio.unlock();
    this.state.radioStation = stationId;
    this.targets.audio.tuneRadio(stationId);
    this.targets.onAudioChanged?.(this.state);
  }

  public togglePoliceRadio(): void {
    this.state.policeRadio = !this.state.policeRadio;
    this.targets.onAudioChanged?.(this.state);
  }

  /** The next station on the dial (then off, then the first again). */
  public cycleRadio(): void {
    this.setRadioStation(nextStationId(this.state.radioStation));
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
    for (const channel of Object.keys(state.volumes) as MixerChannel[]) targets.audio.setVolume(channel, state.volumes[channel]);
    targets.audio.tuneRadio(state.radioStation);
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

/** Fills anything a saved or older snapshot lacks (new settings, new mixer channels). */
function withDefaults(settings: Readonly<Partial<WorldSettings>>): WorldSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    volumes: { ...DEFAULT_VOLUMES, ...settings.volumes },
  };
}

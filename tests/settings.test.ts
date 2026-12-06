import { describe, expect, test } from 'bun:test';
import type { WeatherMode } from '../src/engine/particles';
import type { GraphicsQuality, TimeOfDay } from '../src/engine/renderer';
import type { CameraMode } from '../src/game/chaseCamera';
import { DEFAULT_SETTINGS, SettingsService, SettingsTargets, WEATHER_GRIP } from '../src/game/services/SettingsService';

/** Fake engine objects that record what the service pushed into them. */
function fakeTargets() {
  const calls: string[] = [];
  const renderer = {
    fogEnabled: true,
    headlightPower: -1,
    retroResolutionScale: 1,
    env: null as [TimeOfDay, WeatherMode] | null,
    quality: 'medium' as GraphicsQuality,
    setGraphicsQuality(q: GraphicsQuality) {
      this.quality = q;
    },
    applyEnvironment(t: TimeOfDay, w: WeatherMode) {
      this.env = [t, w];
      // Mimic the renderer: time of day picks its own headlight level.
      this.headlightPower = t === 'night' ? 1.45 : 0;
      calls.push(`env:${t}/${w}`);
    },
  };
  const audio = {
    muted: false,
    setMuted(m: boolean) {
      this.muted = m;
    },
    unlock() {
      calls.push('unlock');
    },
    volumes: {} as Record<string, number>,
    station: '',
    setVolume(channel: string, v: number) {
      this.volumes[channel] = v;
    },
    tuneRadio(id: string) {
      this.station = id;
    },
  };
  const targets = {
    renderer,
    vehicle: { weatherGripMultiplier: 0 },
    traffic: { density: -1 },
    police: { density: -1 },
    camera: { mode: 'far' as CameraMode, wideFov: true as boolean },
    mirror: { mirrorEnabled: false as boolean },
    audio,
    onResolutionChanged: () => calls.push('resize'),
  } satisfies SettingsTargets;
  return { targets, calls };
}

describe('SettingsService', () => {
  test('pushes the defaults into every target on construction', () => {
    const { targets } = fakeTargets();
    const s = new SettingsService(targets);
    expect(s.get()).toEqual(DEFAULT_SETTINGS);
    expect(targets.renderer.env).toEqual(['noon', 'clear']);
    expect(targets.vehicle.weatherGripMultiplier).toBe(1);
    expect(targets.traffic.density).toBe(0.75);
    expect(targets.camera).toEqual({ mode: 'chase', wideFov: false });
    expect(targets.audio.muted).toBe(false);
    expect(targets.renderer.quality).toBe('high');
  });

  test('graphics quality reaches the renderer and survives a restore', () => {
    const { targets } = fakeTargets();
    const s = new SettingsService(targets);
    s.setGraphicsQuality('low');
    expect(targets.renderer.quality).toBe('low');
    const saved = s.snapshot();
    s.setGraphicsQuality('medium');
    s.restore(saved);
    expect(targets.renderer.quality).toBe('low');
    // Saves from before the setting existed fall back to the default.
    const { graphicsQuality: _drop, ...old } = saved;
    s.restore(old as typeof saved);
    expect(targets.renderer.quality).toBe('high');
  });

  test('weather changes grip and lighting together', () => {
    const { targets } = fakeTargets();
    const s = new SettingsService(targets);
    s.setWeather('snow');
    expect(targets.vehicle.weatherGripMultiplier).toBe(WEATHER_GRIP.snow);
    expect(targets.renderer.env).toEqual(['noon', 'snow']);
  });

  test('a headlight override survives a time-of-day change', () => {
    const { targets } = fakeTargets();
    const s = new SettingsService(targets);
    s.cycleHeadlights(); // auto -> on
    expect(s.get().headlightsMode).toBe('on');
    s.setTimeOfDay('noon');
    expect(targets.renderer.headlightPower).toBe(1.55);
    s.cycleHeadlights(); // on -> off
    s.setTimeOfDay('night');
    expect(targets.renderer.headlightPower).toBe(0);
    s.cycleHeadlights(); // off -> auto: the renderer's own level for night
    expect(targets.renderer.headlightPower).toBe(1.45);
  });

  test('fog is set before the environment is recomputed', () => {
    const { targets } = fakeTargets();
    const s = new SettingsService(targets);
    s.toggleFog();
    expect(targets.renderer.fogEnabled).toBe(false);
    expect(s.get().fogEnabled).toBe(false);
  });

  test('retro mode rescales the canvas only when the scale changes', () => {
    const { targets, calls } = fakeTargets();
    const s = new SettingsService(targets);
    expect(calls.filter((c) => c === 'resize')).toHaveLength(0);
    s.toggleRetroMode();
    expect(targets.renderer.retroResolutionScale).toBe(0.45);
    s.toggleRetroMode();
    expect(targets.renderer.retroResolutionScale).toBe(1);
    expect(calls.filter((c) => c === 'resize')).toHaveLength(2);
  });

  test('densities are clamped to 0..1', () => {
    const { targets } = fakeTargets();
    const s = new SettingsService(targets);
    s.setTrafficDensity(1.7);
    s.setPoliceDensity(-0.2);
    expect(targets.traffic.density).toBe(1);
    expect(targets.police.density).toBe(0);
    expect(s.get().trafficDensity).toBe(1);
  });

  test('camera cycles through every mode and back', () => {
    const { targets } = fakeTargets();
    const s = new SettingsService(targets);
    const seen = [s.get().cameraMode];
    for (let i = 0; i < 4; i++) {
      s.cycleCamera();
      seen.push(targets.camera.mode);
    }
    expect(seen).toEqual(['chase', 'far', 'hood', 'cockpit', 'chase']);
  });

  test('mute unlocks audio first (it is a user gesture)', () => {
    const { targets, calls } = fakeTargets();
    const s = new SettingsService(targets);
    s.toggleMute();
    expect(calls).toContain('unlock');
    expect(targets.audio.muted).toBe(true);
    expect(s.get().audioMuted).toBe(true);
  });

  test('snapshot and restore round-trip into a fresh service', () => {
    const a = new SettingsService(fakeTargets().targets);
    a.setTimeOfDay('night');
    a.setWeather('rain');
    a.toggleRetroMode();
    a.cycleHeadlights();
    a.toggleWideFov();
    const saved = a.snapshot();

    const { targets } = fakeTargets();
    const b = new SettingsService(targets);
    b.restore(saved);
    expect(b.get()).toEqual(saved);
    expect(targets.renderer.env).toEqual(['night', 'rain']);
    expect(targets.renderer.retroResolutionScale).toBe(0.45);
    expect(targets.renderer.headlightPower).toBe(1.55);
    expect(targets.camera.wideFov).toBe(true);
    expect(targets.vehicle.weatherGripMultiplier).toBe(WEATHER_GRIP.rain);
  });

  test('the rear-view mirror is on by default and toggles', () => {
    const { targets } = fakeTargets();
    const s = new SettingsService(targets);
    expect(targets.mirror.mirrorEnabled).toBe(true);
    s.toggleRearViewMirror();
    expect(targets.mirror.mirrorEnabled).toBe(false);
    expect(s.get().rearViewMirror).toBe(false);
  });

  test('a snapshot is a copy, not a live view', () => {
    const s = new SettingsService(fakeTargets().targets);
    const snap = s.snapshot();
    s.setWeather('snow');
    expect(snap.weather).toBe('clear');
  });
});

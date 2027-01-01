import { describe, expect, test } from 'bun:test';
import { PLAY_SETTINGS_STORAGE_KEY, PlaySettings, PlaySettingsPreference } from '../src/game/services/PlaySettingsPreference';
import { SHARPNESS } from '../src/game/content/sharpness';
import { DEFAULT_SETTINGS } from '../src/game/services/SettingsService';

const store = (saved?: string) => {
  const kept = new Map<string, string>(saved === undefined ? [] : [[PLAY_SETTINGS_STORAGE_KEY, saved]]);
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
};
const USUAL: PlaySettings = { graphicsQuality: 'high', sharpness: 'full', cameraMode: 'chase', headlightsMode: 'auto', wideFov: false, retroMode: false, vibration: true, gearbox: 'auto' };

describe('how the player likes to drive', () => {
  test('a new player has what every start had before', () => {
    expect(new PlaySettingsPreference(store()).load()).toEqual(USUAL);
    expect(DEFAULT_SETTINGS).toMatchObject({ graphicsQuality: 'high', cameraMode: 'chase', headlightsMode: 'auto', wideFov: false, retroMode: false, vibration: true });
  });

  test('comes back at the next start, and nothing else is kept with it', () => {
    const device = store();
    const chosen: PlaySettings = { graphicsQuality: 'medium', sharpness: 'auto', cameraMode: 'hood', headlightsMode: 'off', wideFov: true, retroMode: true, vibration: false, gearbox: 'manual' };
    new PlaySettingsPreference(device).save({ ...DEFAULT_SETTINGS, ...chosen, weather: 'snow' } as PlaySettings);
    expect(new PlaySettingsPreference(device).load()).toEqual(chosen);
    expect(Object.keys(JSON.parse(device.kept.get(PLAY_SETTINGS_STORAGE_KEY)!)).sort()).toEqual(Object.keys(chosen).sort());
  });

  test('a phone starts with less until the player chooses, and a saved choice stays', () => {
    const start = SHARPNESS.newPlayers.phone;
    expect(new PlaySettingsPreference(store(), true).load()).toEqual({ ...USUAL, ...start });
    // Saved before there was automatic sharpness: the quality stays, the rest is the phone's.
    const before = store(JSON.stringify({ graphicsQuality: 'high', cameraMode: 'hood' }));
    expect(new PlaySettingsPreference(before, true).load()).toEqual({ ...USUAL, cameraMode: 'hood', sharpness: start.sharpness });
  });

  test('a value that is broken or unknown falls back alone', () => {
    const saved = JSON.stringify({ graphicsQuality: 'ultra', cameraMode: 7, wideFov: 'yes', retroMode: true, gearbox: 'manual' });
    expect(new PlaySettingsPreference(store(saved)).load()).toEqual({ ...USUAL, retroMode: true, gearbox: 'manual' });
    for (const broken of ['', '{', 'null', '[]', '"high"', '12']) expect(new PlaySettingsPreference(store(broken)).load()).toEqual(USUAL);
  });

  test('a device that keeps nothing still plays', () => {
    const shut = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
    const kept = new PlaySettingsPreference(shut);
    expect(kept.load()).toEqual(USUAL);
    expect(() => kept.save(USUAL)).not.toThrow();
    expect(new PlaySettingsPreference(null).load()).toEqual(USUAL);
  });
});

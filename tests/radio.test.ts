import { describe, expect, test } from 'bun:test';
import { degreeToMidi, notesForStep, stepSeconds } from '../src/engine/music';
import { findStation, nextStationId, RADIO_OFF, radioStations, stationLabel } from '../src/game/content/stations';
import { MIXER } from '../src/game/content/mixer';
import { AudioPreference, validAudioSettings } from '../src/game/services/AudioPreference';
import { DEFAULT_VOLUMES } from '../src/game/services/SettingsService';
import { musicIntensity, outsideRpm } from '../src/game/worldSounds';

describe('radio stations', () => {
  test('the dial lists every station in order, then off, then wraps', () => {
    const ids = radioStations().map((s) => s.id);
    expect(ids).toEqual(['krsh-99-1', 'low-tide-88-4', 'breakline-104-7', 'boulevard-92-3']);
    expect(nextStationId('krsh-99-1')).toBe('low-tide-88-4');
    expect(nextStationId('boulevard-92-3')).toBe(RADIO_OFF);
    expect(nextStationId(RADIO_OFF)).toBe('krsh-99-1');
    expect(stationLabel('krsh-99-1')).toBe('KRSH 99.1');
    expect(stationLabel(RADIO_OFF)).toBe('Radio off');
  });

  test('scale degrees wrap into octaves', () => {
    const am = { rootMidi: 45, scale: 'minor' as const };
    expect(degreeToMidi(am, 0, 0)).toBe(45);
    expect(degreeToMidi(am, 0, 2)).toBe(48); // C
    expect(degreeToMidi(am, 0, 7)).toBe(57); // octave
    expect(degreeToMidi(am, 5, 0)).toBe(53); // F
    expect(degreeToMidi(am, 0, -1)).toBe(43); // G below
    expect(degreeToMidi(am, 0, 0, 1)).toBe(57);
  });

  test('a step plays its pattern hits; intensity bands switch tracks', () => {
    const krsh = findStation('krsh-99-1')!;
    const step = stepSeconds(krsh);
    expect(step).toBeCloseTo(0.15, 9);
    const calm = notesForStep(krsh, 0, 0, step, 0, []);
    const chase = notesForStep(krsh, 0, 0, step, 1, []);
    expect(calm.length).toBeGreaterThan(0);
    expect(chase.length).toBeGreaterThan(calm.length);
    const pad = calm.find((n) => krsh.tracks[n.track].instrument === 'pad')!;
    expect(pad.midi).toEqual([57, 60, 64]); // A minor triad
    expect(pad.duration).toBeCloseTo(16 * step, 9);
  });
});

describe('world sounds and audio settings', () => {
  test('outside rev climbs through gears and idles when stopped', () => {
    expect(outsideRpm(0)).toBe(0.14);
    expect(outsideRpm(5)).toBeGreaterThan(outsideRpm(1));
    expect(outsideRpm(12)).toBeLessThan(outsideRpm(10)); // shifted up
    expect(musicIntensity(true, 0)).toBe(1);
    expect(musicIntensity(false, 100)).toBe(0.55);
  });

  test('saved audio settings are checked and survive a round trip', () => {
    expect(validAudioSettings({ volumes: { music: 3, sfx: 'x', bogus: 1 }, radioStation: 'no-such' })).toEqual({
      volumes: { ...DEFAULT_VOLUMES, music: 1 },
      radioStation: 'krsh-99-1',
      policeRadio: true,
    });
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const pref = new AudioPreference(store);
    pref.save({ volumes: { ...DEFAULT_VOLUMES, engines: 0.3 }, radioStation: RADIO_OFF, policeRadio: false });
    expect(pref.load()).toEqual({ volumes: { ...DEFAULT_VOLUMES, engines: 0.3 }, radioStation: RADIO_OFF, policeRadio: false });
  });

  test('new players on a phone start with a silent announcer, a saved volume stays', () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const phone = new AudioPreference(store, true);
    expect(phone.load().volumes).toEqual({ ...DEFAULT_VOLUMES, voice: MIXER.devices.phone.announcerVolume });
    expect(new AudioPreference(store, false).load().volumes).toEqual(DEFAULT_VOLUMES);
    phone.save({ ...phone.load(), volumes: { ...DEFAULT_VOLUMES, voice: 0.7 } });
    expect(phone.load().volumes.voice).toBe(0.7);
  });
});

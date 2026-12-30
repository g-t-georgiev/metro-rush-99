import { MIXER_CHANNELS } from '../../engine/audio';
import { clamp } from '@metro/sim/engine/math';
import { isPhone } from '../../config/device';
import { MIXER } from '../content/mixer';
import { findStation, RADIO_OFF } from '../content/stations';
import type { KeyValueStore } from './ProgressionService';
import { DEFAULT_SETTINGS, DEFAULT_VOLUMES, MixerVolumes, WorldSettings } from './SettingsService';

export const AUDIO_STORAGE_KEY = 'metro_rush_99_audio_v1';

/** The audio settings remembered between sessions: the mixer, the radio and the police radio. */
export type AudioSettings = Pick<WorldSettings, 'volumes' | 'radioStation' | 'policeRadio'>;

/** Keeps known channels as numbers in 0..1 and a station that exists (or off). */
export function validAudioSettings(value: unknown, phone = false): AudioSettings {
  const v = (value ?? {}) as Partial<{ volumes: Record<string, unknown>; radioStation: unknown; policeRadio: unknown }>;
  const volumes: MixerVolumes = { ...DEFAULT_VOLUMES, voice: MIXER.devices[phone ? 'phone' : 'others'].announcerVolume };
  for (const channel of MIXER_CHANNELS) {
    const n = v.volumes?.[channel];
    if (typeof n === 'number' && Number.isFinite(n)) volumes[channel] = clamp(n, 0, 1);
  }
  const station = v.radioStation;
  const radioStation =
    typeof station === 'string' && (station === RADIO_OFF || findStation(station)) ? station : DEFAULT_SETTINGS.radioStation;
  return { volumes, radioStation, policeRadio: typeof v.policeRadio === 'boolean' ? v.policeRadio : DEFAULT_SETTINGS.policeRadio };
}

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** The player's mixer volumes and radio station, remembered between sessions. */
export class AudioPreference {
  constructor(
    private readonly store: KeyValueStore | null = browserStore(),
    private readonly phone: boolean = isPhone(),
  ) {}

  public load(): AudioSettings {
    try {
      const raw = this.store?.getItem(AUDIO_STORAGE_KEY);
      return validAudioSettings(raw ? JSON.parse(raw) : null, this.phone);
    } catch {
      return validAudioSettings(null, this.phone);
    }
  }

  public save(settings: AudioSettings): void {
    try {
      this.store?.setItem(
        AUDIO_STORAGE_KEY,
        JSON.stringify(validAudioSettings({ volumes: settings.volumes, radioStation: settings.radioStation, policeRadio: settings.policeRadio })),
      );
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}

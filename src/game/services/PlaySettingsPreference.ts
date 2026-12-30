import type { TransmissionMode } from '@metro/sim/engine/physics';
import { GRAPHICS_QUALITIES } from '../../engine/renderer';
import { CAMERA_MODES } from '../chaseCamera';
import type { KeyValueStore } from './ProgressionService';
import { DEFAULT_SETTINGS, HEADLIGHTS_MODES, type WorldSettings } from './SettingsService';

export const PLAY_SETTINGS_STORAGE_KEY = 'metro_rush_99_play_settings_v1';

/** How the player likes to drive and to see it. Time of day and weather are not among them: each start has the city's usual ones. */
export type PlaySettings = Pick<WorldSettings, 'graphicsQuality' | 'cameraMode' | 'headlightsMode' | 'wideFov' | 'retroMode' | 'vibration'> & {
  gearbox: TransmissionMode;
};

const GEARBOXES: readonly TransmissionMode[] = ['auto', 'manual'];

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** What was saved, with the default for each value that is missing or that this version doesn't know. */
function checked(saved: unknown): PlaySettings {
  const v = (typeof saved === 'object' && saved !== null ? saved : {}) as Record<string, unknown>;
  const oneOf = <T>(all: readonly T[], value: unknown, usual: T): T => all.find((known) => known === value) ?? usual;
  const flag = (value: unknown, usual: boolean): boolean => (typeof value === 'boolean' ? value : usual);
  return {
    graphicsQuality: oneOf(GRAPHICS_QUALITIES, v.graphicsQuality, DEFAULT_SETTINGS.graphicsQuality),
    cameraMode: oneOf(CAMERA_MODES, v.cameraMode, DEFAULT_SETTINGS.cameraMode),
    headlightsMode: oneOf(HEADLIGHTS_MODES, v.headlightsMode, DEFAULT_SETTINGS.headlightsMode),
    wideFov: flag(v.wideFov, DEFAULT_SETTINGS.wideFov),
    retroMode: flag(v.retroMode, DEFAULT_SETTINGS.retroMode),
    vibration: flag(v.vibration, DEFAULT_SETTINGS.vibration),
    gearbox: oneOf(GEARBOXES, v.gearbox, 'auto'),
  };
}

/** Remembers them between sessions. */
export class PlaySettingsPreference {
  constructor(private readonly store: KeyValueStore | null = browserStore()) {}

  public load(): PlaySettings {
    try {
      return checked(JSON.parse(this.store?.getItem(PLAY_SETTINGS_STORAGE_KEY) ?? 'null'));
    } catch {
      return checked(null);
    }
  }

  public save({ graphicsQuality, cameraMode, headlightsMode, wideFov, retroMode, vibration, gearbox }: Readonly<PlaySettings>): void {
    try {
      const kept: PlaySettings = { graphicsQuality, cameraMode, headlightsMode, wideFov, retroMode, vibration, gearbox };
      this.store?.setItem(PLAY_SETTINGS_STORAGE_KEY, JSON.stringify(kept));
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}

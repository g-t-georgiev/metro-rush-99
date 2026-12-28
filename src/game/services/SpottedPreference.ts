import type { KeyValueStore } from './ProgressionService';

export const SPOTTED_STORAGE_KEY = 'metro_rush_99_spotted_v1';

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** Whether the view and a siren show who spotted the player, remembered between sessions; they do at first. */
export class SpottedPreference {
  constructor(private readonly store: KeyValueStore | null = browserStore()) {}

  public load(): boolean {
    try {
      return this.store?.getItem(SPOTTED_STORAGE_KEY) !== 'off';
    } catch {
      return true;
    }
  }

  public save(on: boolean): void {
    try {
      this.store?.setItem(SPOTTED_STORAGE_KEY, on ? 'on' : 'off');
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}

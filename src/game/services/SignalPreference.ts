import type { SignalMode } from '../carSignals';
import type { KeyValueStore } from './ProgressionService';

export const SIGNAL_STORAGE_KEY = 'metro_rush_99_signals_v1';

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** Whether the player's turn signals are automatic, remembered between sessions; they are at first. */
export class SignalPreference {
  constructor(private readonly store: KeyValueStore | null = browserStore()) {}

  public load(): SignalMode {
    try {
      return this.store?.getItem(SIGNAL_STORAGE_KEY) === 'manual' ? 'manual' : 'auto';
    } catch {
      return 'auto';
    }
  }

  public save(mode: SignalMode): void {
    try {
      this.store?.setItem(SIGNAL_STORAGE_KEY, mode);
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}

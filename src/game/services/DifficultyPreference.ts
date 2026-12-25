import { DEFAULT_DIFFICULTY, DIFFICULTY_TIERS, DifficultyTier } from '@metro/content';
import type { KeyValueStore } from './ProgressionService';

export const DIFFICULTY_STORAGE_KEY = 'metro_rush_99_difficulty_v1';

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** The difficulty the player chose, remembered between sessions; a new player starts on the default one. */
export class DifficultyPreference {
  constructor(private readonly store: KeyValueStore | null = browserStore()) {}

  public load(): DifficultyTier {
    try {
      const saved = this.store?.getItem(DIFFICULTY_STORAGE_KEY);
      return DIFFICULTY_TIERS.find((tier) => tier === saved) ?? DEFAULT_DIFFICULTY;
    } catch {
      return DEFAULT_DIFFICULTY;
    }
  }

  public save(tier: DifficultyTier): void {
    try {
      this.store?.setItem(DIFFICULTY_STORAGE_KEY, tier);
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}

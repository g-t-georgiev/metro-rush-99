import { ContentFormat, DIFFICULTY_TIERS, DifficultyLevel, DifficultyTier } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(tier: DifficultyTier): DifficultyLevel {
  const level = GAME_CONTENT.get(ContentFormat.Difficulty, tier);
  if (!level) throw new Error(`No difficulty "${tier}" in content/catalog/difficulty/`);
  return level;
}

/** Every difficulty (`content/catalog/difficulty/`), from the easiest up. */
export const DIFFICULTY_LEVELS: readonly DifficultyLevel[] = DIFFICULTY_TIERS.map(load);

const byTier = new Map(DIFFICULTY_LEVELS.map((level) => [level.id, level]));

/** The numbers one difficulty plays by. */
export const difficultyLevel = (tier: DifficultyTier): DifficultyLevel => byTier.get(tier)!;

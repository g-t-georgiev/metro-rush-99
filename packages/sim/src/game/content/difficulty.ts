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

/** The difficulty `steps` harder than this one (easier below 0), as far as there are any. */
export function shiftedTier(tier: DifficultyTier, steps: number): DifficultyTier {
  const at = DIFFICULTY_TIERS.indexOf(tier) + steps;
  return DIFFICULTY_TIERS[Math.min(DIFFICULTY_TIERS.length - 1, Math.max(0, at))];
}

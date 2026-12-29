import { ContentFormat, type DamageHandling } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): DamageHandling {
  const rules = GAME_CONTENT.get(ContentFormat.DamageHandling, 'default');
  if (!rules) throw new Error('No damage handling "default" in content/catalog/damage/');
  return rules;
}

/** What damage does to how the player's car drives (`content/catalog/damage/default.json`). */
export const DAMAGE_HANDLING: DamageHandling = load();

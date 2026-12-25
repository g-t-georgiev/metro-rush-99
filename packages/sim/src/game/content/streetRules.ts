import { ContentFormat, type StreetRules } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): StreetRules {
  const rules = GAME_CONTENT.get(ContentFormat.StreetRules, 'default');
  if (!rules) throw new Error('No street rules "default" in content/catalog/streets/');
  return rules;
}

/** Traffic lights, horns and making way (`content/catalog/streets/default.json`). */
export const STREET_RULES: StreetRules = load();

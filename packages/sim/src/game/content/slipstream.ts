import { ContentFormat, type Slipstream } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): Slipstream {
  const rules = GAME_CONTENT.get(ContentFormat.Slipstream, 'default');
  if (!rules) throw new Error('No slipstream "default" in content/catalog/slipstream/');
  return rules;
}

/** The pull behind a car ahead (`content/catalog/slipstream/default.json`). */
export const SLIPSTREAM: Slipstream = load();

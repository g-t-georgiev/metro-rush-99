import { ContentFormat, PoliceTuning } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): PoliceTuning {
  const tuning = GAME_CONTENT.get(ContentFormat.PoliceTuning, 'default');
  if (!tuning) throw new Error('No police tuning "default" in content/catalog/police/');
  return tuning;
}

/** How the police notice, chase, lose and look for the player (`content/catalog/police/default.json`). */
export const POLICE_TUNING: PoliceTuning = load();

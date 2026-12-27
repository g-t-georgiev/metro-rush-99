import { ContentFormat, type PeopleTuning } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): PeopleTuning {
  const tuning = GAME_CONTENT.get(ContentFormat.PeopleTuning, 'default');
  if (!tuning) throw new Error('No people tuning "default" in content/catalog/people/');
  return tuning;
}

/** How people walk together, take fright and shout (`content/catalog/people/default.json`). */
export const PEOPLE_TUNING: PeopleTuning = load();

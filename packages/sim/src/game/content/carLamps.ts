import { type CarLamps, ContentFormat } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): CarLamps {
  const lamps = GAME_CONTENT.get(ContentFormat.CarLamps, 'default');
  if (!lamps) throw new Error('No car lamps "default" in content/catalog/lamps/');
  return lamps;
}

/** Turn signals and police roof bars (`content/catalog/lamps/default.json`). */
export const CAR_LAMPS: CarLamps = load();

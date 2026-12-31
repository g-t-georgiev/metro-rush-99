import { type CityStore, ContentFormat } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): CityStore {
  const store = GAME_CONTENT.get(ContentFormat.CityStore, 'default');
  if (!store) throw new Error('No city store "default" in content/catalog/cityStore/');
  return store;
}

/** How much of a city is kept ready to use (`content/catalog/cityStore/default.json`). */
export const CITY_STORE: CityStore = load();

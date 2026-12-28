import { type BoostLook, ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): BoostLook {
  const look = GAME_CONTENT.get(ContentFormat.BoostLook, 'default');
  if (!look) throw new Error('No boost look "default" in content/catalog/boost/');
  return look;
}

/** What nitro looks like (`content/catalog/boost/default.json`). */
export const BOOST_LOOK: BoostLook = load();

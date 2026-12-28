import { ContentFormat, type SpottedLook } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): SpottedLook {
  const look = GAME_CONTENT.get(ContentFormat.SpottedLook, 'default');
  if (!look) throw new Error('No spotted look "default" in content/catalog/spotted/');
  return look;
}

/** The look at the police car that spotted the player (`content/catalog/spotted/default.json`). */
export const SPOTTED_LOOK: SpottedLook = load();

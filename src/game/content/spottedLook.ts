import { ContentFormat, type SpottedLook } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(id: string): SpottedLook {
  const look = GAME_CONTENT.get(ContentFormat.SpottedLook, id);
  if (!look) throw new Error(`No spotted look "${id}" in content/catalog/spotted/`);
  return look;
}

/** The look at the police car that spotted the player (`content/catalog/spotted/default.json`). */
export const SPOTTED_LOOK: SpottedLook = load('default');
/** The look at the street racer the player has just picked to race (`content/catalog/spotted/rival.json`). */
export const RIVAL_LOOK: SpottedLook = load('rival');

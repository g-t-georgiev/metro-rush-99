import { ContentFormat, type GlanceLook } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(id: string): GlanceLook {
  const look = GAME_CONTENT.get(ContentFormat.GlanceLook, id);
  if (!look) throw new Error(`No glance "${id}" in content/catalog/glance/`);
  return look;
}

/** The look at the street racer the player has just picked to race (`content/catalog/glance/rival.json`). */
export const RIVAL_LOOK: GlanceLook = load('rival');

import { ContentFormat, type SmokeLook } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): SmokeLook {
  const smoke = GAME_CONTENT.get(ContentFormat.SmokeLook, 'default');
  if (!smoke) throw new Error('No smoke look "default" in content/catalog/smoke/');
  return smoke;
}

/** Smoke from tires and damaged cars (`content/catalog/smoke/default.json`). */
export const SMOKE_LOOK: SmokeLook = load();

import { ContentFormat, type DrawDistance } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): DrawDistance {
  const found = GAME_CONTENT.get(ContentFormat.DrawDistance, 'default');
  if (!found) throw new Error('No draw distance "default" in content/catalog/drawDistance/');
  return found;
}

/** How far the city is drawn (`content/catalog/drawDistance/default.json`). */
export const DRAW_DISTANCE: DrawDistance = load();

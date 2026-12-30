import { type CatchUp, ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): CatchUp {
  const numbers = GAME_CONTENT.get(ContentFormat.CatchUp, 'default');
  if (!numbers) throw new Error('No catch-up numbers "default" in content/catalog/catchUp/');
  return numbers;
}

/** How a frame catches up after a slow moment (`content/catalog/catchUp/default.json`). */
export const CATCH_UP: CatchUp = load();

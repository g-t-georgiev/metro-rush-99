import { ContentFormat, type Sharpness } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): Sharpness {
  const numbers = GAME_CONTENT.get(ContentFormat.Sharpness, 'default');
  if (!numbers) throw new Error('No sharpness numbers "default" in content/catalog/sharpness/');
  return numbers;
}

/** How sharp the picture is drawn, and what new players start with (`content/catalog/sharpness/default.json`). */
export const SHARPNESS: Sharpness = load();

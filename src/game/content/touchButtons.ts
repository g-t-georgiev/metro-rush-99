import { ContentFormat, type TouchButtons } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): TouchButtons {
  const numbers = GAME_CONTENT.get(ContentFormat.TouchButtons, 'default');
  if (!numbers) throw new Error('No touch button numbers "default" in content/catalog/touchButtons/');
  return numbers;
}

/** What the player can change about the touch buttons (`content/catalog/touchButtons/default.json`). */
export const TOUCH_BUTTONS: TouchButtons = load();

import { ContentFormat, type Vibration } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): Vibration {
  const numbers = GAME_CONTENT.get(ContentFormat.Vibration, 'default');
  if (!numbers) throw new Error('No vibration numbers "default" in content/catalog/vibration/');
  return numbers;
}

/** When the phone shakes, and for how long (`content/catalog/vibration/default.json`). */
export const VIBRATION: Vibration = load();

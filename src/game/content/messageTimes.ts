import { ContentFormat, type MessageTimes } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): MessageTimes {
  const times = GAME_CONTENT.get(ContentFormat.MessageTimes, 'default');
  if (!times) throw new Error('No message times "default" in content/catalog/messages/');
  return times;
}

/** How long short messages stay (`content/catalog/messages/default.json`). */
export const MESSAGE_TIMES: MessageTimes = load();

import { type Announcer, ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): Announcer {
  const announcer = GAME_CONTENT.get(ContentFormat.Announcer, 'default');
  if (!announcer) throw new Error('No announcer "default" in content/catalog/announcer/');
  return announcer;
}

/** What the announcer says and when (`content/catalog/announcer/default.json`). */
export const ANNOUNCER: Announcer = load();

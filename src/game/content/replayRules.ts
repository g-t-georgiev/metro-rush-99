import { ContentFormat, type ReplayRules } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): ReplayRules {
  const rules = GAME_CONTENT.get(ContentFormat.ReplayRules, 'default');
  if (!rules) throw new Error('No replay rules "default" in content/catalog/replays/');
  return rules;
}

/** What can be kept and shared of replays (`content/catalog/replays/default.json`). */
export const REPLAY_RULES: ReplayRules = load();

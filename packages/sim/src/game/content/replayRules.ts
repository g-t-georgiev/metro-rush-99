import { ContentFormat, type ReplayRules } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): ReplayRules {
  const rules = GAME_CONTENT.get(ContentFormat.ReplayRules, 'default');
  if (!rules) throw new Error('No replay rules "default" in content/catalog/replays/');
  return rules;
}

/** How much of a drive a replay holds, and what can be kept and shared (`content/catalog/replays/default.json`). */
export const REPLAY_RULES: ReplayRules = load();

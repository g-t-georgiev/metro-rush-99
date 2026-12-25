import { ContentFormat, type MissionRules } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): MissionRules {
  const rules = GAME_CONTENT.get(ContentFormat.MissionRules, 'default');
  if (!rules) throw new Error('No mission rules "default" in content/catalog/missionRules/');
  return rules;
}

/** What each kind of mission goes by (`content/catalog/missionRules/default.json`). */
export const MISSION_RULES: MissionRules = load();

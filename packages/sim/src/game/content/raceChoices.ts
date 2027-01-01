import { ContentFormat, type RaceChoices } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): RaceChoices {
  const choices = GAME_CONTENT.get(ContentFormat.RaceChoices, 'default');
  if (!choices) throw new Error('No race choices "default" in content/catalog/raceChoices/');
  return choices;
}

/** What the player may choose for a race of their own (`content/catalog/raceChoices/default.json`). */
export const RACE_CHOICES: RaceChoices = load();

import { ContentFormat, RacerTuning } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): RacerTuning {
  const tuning = GAME_CONTENT.get(ContentFormat.RacerTuning, 'default');
  if (!tuning) throw new Error('No racer tuning "default" in content/catalog/racers/');
  return tuning;
}

/** How street racers drive (`content/catalog/racers/default.json`). */
export const RACER_TUNING: RacerTuning = load();

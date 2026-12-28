import { ContentFormat, type RoadSpray } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

function load(): RoadSpray {
  const spray = GAME_CONTENT.get(ContentFormat.RoadSpray, 'default');
  if (!spray) throw new Error('No road spray "default" in content/catalog/spray/');
  return spray;
}

/** The mist behind cars on wet roads (`content/catalog/spray/default.json`). */
export const ROAD_SPRAY: RoadSpray = load();

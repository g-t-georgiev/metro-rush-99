import { ContentFormat, Level } from '@metro/content';
import { bakeLevel, CityRoadNode, levelRoadNodes } from '../src/game/cityBake';
import { GAME_CONTENT } from '../src/game/content/catalog';

/** Midtown as the game loads it, for tests that need the real city layout. */
export const MIDTOWN_LEVEL: Level = GAME_CONTENT.get(ContentFormat.Level, 'midtown')!;
export const MIDTOWN_AVENUES_X: readonly number[] = MIDTOWN_LEVEL.roads.grid!.avenuesX;
export const MIDTOWN_STREETS_Z: readonly number[] = MIDTOWN_LEVEL.roads.grid!.streetsZ;

/** Midtown's road nodes with every junction open (before the bake closes blocked ones). */
export function midtownRoadNodes(): CityRoadNode[] {
  return levelRoadNodes(MIDTOWN_LEVEL);
}

export function bakeMidtown() {
  return bakeLevel(MIDTOWN_LEVEL, GAME_CONTENT);
}

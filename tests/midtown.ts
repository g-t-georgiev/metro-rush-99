import { ContentFormat, Level } from '@metro/content';
import { bakeLevel, CityRoadNode, levelRoadNodes } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

/** The original hand-made Midtown (kept hidden as `midtown-classic`), for tests that need a fixed city layout. */
export const MIDTOWN_LEVEL: Level = GAME_CONTENT.get(ContentFormat.Level, 'midtown-classic')!;
export const MIDTOWN_AVENUES_X: readonly number[] = MIDTOWN_LEVEL.roads.grid!.avenuesX;
export const MIDTOWN_STREETS_Z: readonly number[] = MIDTOWN_LEVEL.roads.grid!.streetsZ;

/** Midtown's road nodes with every junction open (before the bake closes blocked ones). */
export function midtownRoadNodes(): CityRoadNode[] {
  return levelRoadNodes(MIDTOWN_LEVEL);
}

export function bakeMidtown() {
  return bakeLevel(MIDTOWN_LEVEL, GAME_CONTENT);
}

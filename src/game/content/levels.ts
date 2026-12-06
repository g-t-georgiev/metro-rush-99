import { ContentCatalog, ContentFormat, Level } from '@metro/content';
import { GAME_CONTENT } from './catalog';

/** The level the game loads until level select arrives (roadmap PR 1.6). */
export const DEFAULT_LEVEL_ID = 'midtown';

/** A level from the catalog; throws for an unknown id, since every caller names a bundled level. */
export function getLevel(id: string, catalog: ContentCatalog = GAME_CONTENT): Level {
  const level = catalog.get(ContentFormat.Level, id);
  if (!level) throw new Error(`No level "${id}" in the content catalog`);
  return level;
}

export const DEFAULT_LEVEL: Level = getLevel(DEFAULT_LEVEL_ID);

/**
 * The key time-trial records are kept under: the level's id, plus its
 * `revision` once that is past 1, so a rebuilt layout starts fresh records
 * (old ones stay stored, under the old key).
 */
export function timeTrialTrack(level: Pick<Level, 'id' | 'revision'>): string {
  return level.revision && level.revision > 1 ? `${level.id}.r${level.revision}` : level.id;
}

/** Every bundled level, by name, for level select; `includeHidden` adds the ones kept only for tests (the editor lists them). */
export function listLevels(catalog: ContentCatalog = GAME_CONTENT, includeHidden = false): Array<{ id: string; name: string; theme: string }> {
  return catalog
    .all(ContentFormat.Level)
    .filter((l) => includeHidden || !l.hidden)
    .map((l) => ({ id: l.id, name: l.name, theme: l.theme }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

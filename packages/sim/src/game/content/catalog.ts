import { buildCatalog, ContentCatalog } from '@metro/content';
import { CONTENT_FILES } from './contentFiles.generated';

function loadGameContent(): ContentCatalog {
  const { catalog, errors } = buildCatalog(CONTENT_FILES);
  // Tests fail on any invalid file, so this only fires for a hand-edited build.
  // Invalid files are skipped and the rest of the content still loads.
  if (errors.length > 0) console.error(`Invalid game content:\n${errors.join('\n')}`);
  return catalog;
}

/** Every validated content file bundled with the game, by format and id. */
export const GAME_CONTENT: ContentCatalog = loadGameContent();

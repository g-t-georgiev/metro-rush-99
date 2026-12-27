import { buildCatalog, ContentCatalog } from '@metro/content';
import { CONTENT_FILES } from './contentFiles.generated';

function loadGameContent(): ContentCatalog {
  // The tests check every bundled file in full, so a built page only fills in their
  // defaults. The dev server, where files are edited by hand, still checks them, and so does Bun.
  const { catalog, errors } = buildCatalog(CONTENT_FILES, !!import.meta.env?.PROD);
  if (errors.length > 0) console.error(`Invalid game content:\n${errors.join('\n')}`);
  return catalog;
}

/** Every content file bundled with the game, by format and id. */
export const GAME_CONTENT: ContentCatalog = loadGameContent();

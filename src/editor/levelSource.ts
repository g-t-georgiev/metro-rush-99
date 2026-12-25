import { buildCatalog, ContentCatalog, ContentFile, ContentFormat, Level } from '@metro/content';
import { bakeLevel, CityBake } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import type { EditResult } from './levelEdits';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';

/**
 * A level opened in the editor: the parsed level and its bake when it is
 * valid, and every problem found, each naming the file and field
 * (`midtown.json: entities[4].prefab: no structure "tower_x"`).
 */
export interface OpenedLevel {
  source: string;
  level: Level | null;
  bake: CityBake | null;
  /** The catalog the level was checked and baked against (bundled content plus this file). */
  catalog: ContentCatalog;
  errors: string[];
}

/** A bundled level's file as written (no defaults filled in), for editing. */
export function bundledLevelFile(id: string, files: readonly ContentFile[] = CONTENT_FILES): ContentFile | null {
  const file = files.find((f) => isLevelData(f.data) && f.data.id === id);
  return file ? { source: file.source, data: structuredClone(file.data) } : null;
}

/** Opens a bundled level by id. */
export function openBundledLevel(id: string, files: readonly ContentFile[] = CONTENT_FILES): OpenedLevel {
  const file = files.find((f) => isLevelData(f.data) && f.data.id === id);
  if (!file) return failed(`levels/${id}`, [`levels/${id}: no bundled level "${id}"`]);
  return openLevelData(file.data, file.source, files);
}

/** Opens a level from JSON text, e.g. a file the user picked or dropped. */
export function openLevelText(text: string, source: string, files: readonly ContentFile[] = CONTENT_FILES): OpenedLevel {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return failed(source, [`${source}: (root): invalid JSON: ${(err as Error).message}`]);
  }
  return openLevelData(data, source, files);
}

/**
 * Checks a level the way the game's content build does (schema, `extends`,
 * references to bundled cars, structures and markers) and bakes it. The file
 * replaces any bundled level with the same id.
 */
export function openLevelData(data: unknown, source: string, files: readonly ContentFile[] = CONTENT_FILES): OpenedLevel {
  if (!isLevelData(data)) {
    const format = data && typeof data === 'object' ? (data as { format?: unknown }).format : undefined;
    return failed(source, [
      `${source}: format: expected "${ContentFormat.Level}"${format === undefined ? '' : `, got ${JSON.stringify(format)}`}`,
    ]);
  }
  const others = files.filter((f) => f.source !== source && !(isLevelData(f.data) && f.data.id === data.id));
  const { catalog, errors: all } = buildCatalog([...others, { source, data }]);
  const errors = all.filter((e) => e.startsWith(`${source}:`));
  // One whose parts only do not fit together (a missing marker, blocks that clash) stays open, to be mended here.
  const level = typeof data.id === 'string' ? (catalog.get(ContentFormat.Level, data.id) ?? Level.safeParse(data).data ?? null) : null;
  if (!level) {
    return { source, level: null, bake: null, catalog, errors: errors.length > 0 ? errors : [`${source}: (root): not a valid level`] };
  }
  // A level with broken references would only fail again in the bake, which has no use for the missions.
  let bake: CityBake | null = null;
  if (errors.every((e) => e.startsWith(`${source}: missions[`))) {
    try {
      bake = bakeLevel(level, catalog);
    } catch (err) {
      errors.push(`${source}: bake: ${(err as Error).message}`);
    }
  }
  return { source, level, bake, catalog, errors };
}

/**
 * An edit from a form, refused when the schema does not take it: such a level
 * could not be opened, and the form would be gone. Parts that only do not fit
 * together are fine, the problems list names them.
 */
export function checkedEdit(r: EditResult): EditResult {
  if (!r.ok) return r;
  const { success, error } = Level.safeParse(r.doc);
  if (success) return r;
  const [{ path, message }] = error.issues;
  return { ok: false, error: `Not changed: ${path.join('.')}: ${message}` };
}

function isLevelData(data: unknown): data is { format: string; id: unknown } {
  return !!data && typeof data === 'object' && !Array.isArray(data) && (data as { format?: unknown }).format === ContentFormat.Level;
}

function failed(source: string, errors: string[]): OpenedLevel {
  return { source, level: null, bake: null, catalog: GAME_CONTENT, errors };
}

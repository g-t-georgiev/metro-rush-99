import { buildCatalog, ContentCatalog, ContentFile, ContentFormat, Level } from '@metro/content';
import type { KeyValueStore } from '../services/ProgressionService';

/**
 * Play-testing from the level editor. The editor writes the level it is
 * editing to local storage and opens the game with `?playtest`; the game then
 * loads that level in place of the bundled one with the same id, and reloads
 * it whenever the editor writes a newer version (the `storage` event).
 */
export const PLAYTEST_STORAGE_KEY = 'metro_rush_99_playtest_v1';
export const PLAYTEST_PARAM = 'playtest';

/** What the editor hands the game: the level as written in its file. */
export interface PlaytestLevel {
  source: string;
  data: unknown;
  /** Bumped on every write, so an identical level still counts as new. */
  savedAt: number;
}

/** Whether the page was opened for a play-test. */
export function isPlaytestUrl(search: string): boolean {
  return new URLSearchParams(search).has(PLAYTEST_PARAM);
}

export function writePlaytest(store: KeyValueStore, source: string, data: unknown, now = Date.now()): void {
  const entry: PlaytestLevel = { source, data, savedAt: now };
  store.setItem(PLAYTEST_STORAGE_KEY, JSON.stringify(entry));
}

export function readPlaytest(store: KeyValueStore | null): PlaytestLevel | null {
  try {
    const raw = store?.getItem(PLAYTEST_STORAGE_KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw) as Partial<PlaytestLevel>;
    return typeof entry.source === 'string' && entry.data !== undefined
      ? { source: entry.source, data: entry.data, savedAt: Number(entry.savedAt) || 0 }
      : null;
  } catch {
    return null;
  }
}

export type PlaytestResult = { ok: true; level: Level } | { ok: false; errors: string[] };

/**
 * Checks a play-test level against the bundled content (it replaces the
 * bundled level with its id) and, when it is valid, adds it to `catalog`.
 */
export function applyPlaytest(entry: PlaytestLevel, files: readonly ContentFile[], catalog: ContentCatalog): PlaytestResult {
  const data = entry.data as { format?: unknown; id?: unknown } | null;
  if (!data || typeof data !== 'object' || data.format !== ContentFormat.Level || typeof data.id !== 'string') {
    return { ok: false, errors: [`${entry.source}: not a level`] };
  }
  const id = data.id;
  const others = files.filter(
    (f) => !(f.data && typeof f.data === 'object' && (f.data as { format?: unknown; id?: unknown }).format === ContentFormat.Level && (f.data as { id?: unknown }).id === id),
  );
  const built = buildCatalog([...others, { source: entry.source, data }]);
  const errors = built.errors.filter((e) => e.startsWith(`${entry.source}:`));
  const level = built.catalog.get(ContentFormat.Level, id);
  if (errors.length > 0 || !level) return { ok: false, errors: errors.length > 0 ? errors : [`${entry.source}: not a valid level`] };
  catalog.add(ContentFormat.Level, id, level, entry.source);
  return { ok: true, level };
}

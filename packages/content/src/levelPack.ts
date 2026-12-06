import { checkCatalogReferences, ContentCatalog } from './catalog';
import { CONTENT_FORMATS, ContentFormat } from './kinds';
import type { Level } from './schemas/level';
import { parseContent } from './validate';

/**
 * Level packs (roadmap 6.4): a level the game server hands out by itself,
 * outside the app bundle, so a new or rebuilt city reaches players without
 * an app update and is kept on the device for offline play.
 */

/** What the server says about each level it can send (`GET /api/levels`). */
export interface LevelPackInfo {
  id: string;
  name: string;
  theme: string;
  /** The layout revision (time-trial records are kept per revision). */
  revision: number;
  /** Changes whenever anything in the level changes: `levelVersion`. */
  version: string;
  /** Size of the level's JSON, bytes. */
  bytes: number;
  /** Also bundled with the app (the server may still have a newer layout of it). */
  bundled: boolean;
}

/**
 * A short fingerprint of a validated level, the same in the browser and on
 * the server: two 53-bit string hashes over its JSON, as 16 hex digits.
 * Not cryptographic; it only tells layouts apart.
 */
export function levelVersion(level: Level): string {
  const text = JSON.stringify(level);
  return hash53(text, 0x9e3779b9).toString(16).padStart(14, '0').slice(-8) + hash53(text, 0x85ebca6b).toString(16).padStart(14, '0').slice(-8);
}

function hash53(text: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export type LevelPackCheck = { ok: true; level: Level; version: string } | { ok: false; errors: string[] };

/**
 * Validates a level that arrives on its own: the level schema, then every
 * structure, prefab, car and theme it names must be in `base` (a pack
 * brings only the level; the rest comes with the app).
 */
export function checkLevelPack(raw: unknown, source: string, base: ContentCatalog): LevelPackCheck {
  const parsed = parseContent(raw, source, ContentFormat.Level);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const level = parsed.value;
  const scratch = new ContentCatalog();
  for (const format of CONTENT_FORMATS) {
    if (format === ContentFormat.Level) continue;
    for (const entry of base.all(format)) scratch.add(format, (entry as { id: string }).id, entry as never, base.sourceOf(format, (entry as { id: string }).id));
  }
  scratch.add(ContentFormat.Level, level.id, level, source);
  const errors = checkCatalogReferences(scratch);
  if (!base.get(ContentFormat.Theme, level.theme)) errors.push(`${source}: theme: no theme "${level.theme}"`);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, level, version: levelVersion(level) };
}

/** The listing entry for a validated level. */
export function levelPackInfo(level: Level, bytes: number, bundled: boolean): LevelPackInfo {
  return {
    id: level.id,
    name: level.name,
    theme: level.theme,
    revision: level.revision ?? 1,
    version: levelVersion(level),
    bytes,
    bundled,
  };
}

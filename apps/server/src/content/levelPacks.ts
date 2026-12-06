import fs from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import { checkLevelPack, ContentCatalog, ContentFormat, Level, LevelPackInfo, levelPackInfo } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

/**
 * The content service for level packs (roadmap 6.4). The server reads every
 * level on disk, `content/levels/` (also bundled with the app, maybe in an
 * older layout than the server's) and `content/packs/` (only handed out
 * here), checks each like the content build does, and serves them:
 *
 *   GET /api/levels       → { levels: LevelPackInfo[] }
 *   GET /api/levels/:id   → { level, version }   (ETag: the version)
 *
 * Packs are also added to the server's own catalog, so online rooms, races
 * and time trials work on them like on any bundled city.
 */

interface LoadedLevel {
  info: LevelPackInfo;
  level: Level;
}

export interface LevelPackLibrary {
  list(): LevelPackInfo[];
  get(id: string): LoadedLevel | null;
  /** Files that failed the check, with why. */
  errors: string[];
}

function levelFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(dir, e.name, 'level.json'))
    .filter((f) => fs.existsSync(f))
    .sort();
}

/** Reads and checks every level under `contentDir`, adding the packs (not the bundled levels) to `catalog`. */
export function loadLevelPacks(contentDir: string, catalog: ContentCatalog = GAME_CONTENT): LevelPackLibrary {
  const levels = new Map<string, LoadedLevel>();
  const errors: string[] = [];
  const read = (file: string, bundled: boolean) => {
    const source = path.relative(contentDir, file).split(path.sep).join('/');
    let raw: unknown;
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
      raw = JSON.parse(text);
    } catch (err) {
      errors.push(`${source}: ${err instanceof Error ? err.message : 'unreadable'}`);
      return;
    }
    const checked = checkLevelPack(raw, source, catalog);
    if (!checked.ok) {
      errors.push(...checked.errors);
      return;
    }
    if (levels.has(checked.level.id)) {
      errors.push(`${source}: id: "${checked.level.id}" is already served`);
      return;
    }
    if (!bundled) catalog.add(ContentFormat.Level, checked.level.id, checked.level, source);
    levels.set(checked.level.id, { level: checked.level, info: levelPackInfo(checked.level, Buffer.byteLength(text), bundled) });
  };
  for (const file of levelFiles(path.join(contentDir, 'levels'))) read(file, true);
  for (const file of levelFiles(path.join(contentDir, 'packs'))) read(file, false);
  return {
    list: () => [...levels.values()].filter((l) => !l.level.hidden).map((l) => l.info),
    get: (id) => {
      const l = levels.get(id);
      return l && !l.level.hidden ? l : null;
    },
    errors,
  };
}

export function createLevelPackRouter(library: () => LevelPackLibrary): Router {
  const router = express.Router();
  router.get('/levels', (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json({ levels: library().list() });
  });
  router.get('/levels/:id', (req, res) => {
    const found = library().get(req.params.id);
    if (!found) {
      res.status(404).json({ error: `No level "${req.params.id}"` });
      return;
    }
    const etag = `"${found.info.version}"`;
    res.set('Cache-Control', 'no-cache');
    res.set('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.json({ level: found.level, version: found.info.version });
  });
  return router;
}

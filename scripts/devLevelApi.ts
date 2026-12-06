/**
 * The level editor's dev-only save endpoint, as a Vite plugin so it runs
 * under both `bun run dev` (Express + Vite middleware) and `bun run dev:web`.
 * It is never part of a build: production servers and Pages previews have no
 * way to write content files.
 *
 *   GET  /api/dev/levels        → { ok: true, levels: ["midtown", ...] }  (the editor probes this)
 *   PUT  /api/dev/levels/:id    body: the level as written in its file
 *                               → writes content/levels/<id>/level.json in the repo's JSON style
 */
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';
import { ContentFormat, formatContentJson, parseContent } from '../packages/content/src/index';
import { listContentJson, renderContentIndex } from './gen-content';

export const DEV_LEVELS_PATH = '/api/dev/levels';
/** Level ids are folder names: lower-case words joined by dashes. */
export const LEVEL_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface SaveResult {
  status: number;
  body: { ok: true; file: string; created: boolean } | { ok: false; errors: string[] };
  /** Files written, relative to the repo root. */
  written: string[];
}

/** Lists the level ids that have a `content/levels/<id>/level.json`. */
export function listLevelIds(root: string): string[] {
  const dir = path.join(root, 'content/levels');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'level.json')))
    .map((e) => e.name)
    .sort();
}

/**
 * Checks and writes one level. The file is written only when it changed; a
 * new level also regenerates the content index so the game bundles it.
 */
export function saveLevel(root: string, id: string, doc: unknown): SaveResult {
  const fail = (status: number, errors: string[]): SaveResult => ({ status, body: { ok: false, errors }, written: [] });
  if (!LEVEL_ID_PATTERN.test(id)) return fail(400, [`"${id}" is not a level id (lower-case letters, digits and dashes)`]);
  const file = `content/levels/${id}/level.json`;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return fail(400, [`${file}: (root): expected a JSON object`]);
  const raw = doc as { format?: unknown; id?: unknown; extends?: unknown };
  if (raw.format !== ContentFormat.Level) return fail(400, [`${file}: format: expected "${ContentFormat.Level}"`]);
  if (raw.id !== id) return fail(400, [`${file}: id: expected "${id}", found ${JSON.stringify(raw.id)}`]);
  // A level that extends another is only complete once merged, which the catalog build does.
  if (raw.extends === undefined) {
    const parsed = parseContent(doc, file, ContentFormat.Level);
    if (!parsed.ok) return fail(422, parsed.errors);
  }

  const target = path.join(root, file);
  const text = formatContentJson(doc);
  const created = !fs.existsSync(target);
  const written: string[] = [];
  if (created || fs.readFileSync(target, 'utf8') !== text) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    written.push(file);
  }
  if (created) {
    const index = 'packages/sim/src/game/content/contentFiles.generated.ts';
    fs.writeFileSync(path.join(root, index), renderContentIndex(listContentJson(path.join(root, 'content'))));
    written.push(index);
  }
  return { status: created ? 201 : 200, body: { ok: true, file, created }, written };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

/** The body as JSON; Express may already have parsed it into `req.body`. */
async function readJson(req: IncomingMessage & { body?: unknown }): Promise<unknown> {
  if (req.body !== undefined) return req.body;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Serves the endpoint on the dev server. Files it writes skip hot reload, so
 * the editor that saved keeps its state (the game play-tests through the
 * editor's own hot reload instead).
 */
export function devLevelApi(root: string): Plugin {
  const recent = new Map<string, number>();
  return {
    name: 'metro-dev-level-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(DEV_LEVELS_PATH, (req, res, next) => {
        const id = decodeURIComponent((req.url ?? '/').split('?')[0].replace(/^\/+|\/+$/g, ''));
        if (req.method === 'GET' && id === '') {
          send(res, 200, { ok: true, levels: listLevelIds(root) });
          return;
        }
        if (req.method !== 'PUT' || id === '' || id.includes('/')) {
          next();
          return;
        }
        readJson(req)
          .then((doc) => {
            const result = saveLevel(root, id, doc);
            for (const f of result.written) recent.set(path.join(root, f), Date.now());
            if (result.status < 300) server.config.logger.info(`[editor] saved ${result.body.ok ? result.body.file : id}`);
            send(res, result.status, result.body);
          })
          .catch((err: Error) => send(res, 400, { ok: false, errors: [`(root): invalid JSON: ${err.message}`] }));
      });
    },
    handleHotUpdate({ file }) {
      const at = recent.get(path.normalize(file));
      if (at !== undefined && Date.now() - at < 3000) return [];
      return undefined;
    },
  };
}

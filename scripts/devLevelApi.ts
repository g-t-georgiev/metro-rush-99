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
import { overpassFailure } from '../src/editor/osm/osmData';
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

export const DEV_OSM_PATH = '/api/dev/osm';
export const DEV_OSM_LIVE_PATH = '/api/dev/osm/live';
export const DEV_OSM_STATUS_PATH = '/api/dev/osm/status';

const CACHED_OSM_FILES: Record<string, string> = {
  'los-angeles': 'data/osm/los-angeles-full.json',
  chicago: 'data/osm/chicago-full.json',
};

const UPSTREAM_OVERPASS_MIRRORS = [
  { id: 'overpass-de', label: 'overpass-api.de', url: 'https://overpass-api.de/api/interpreter' },
  { id: 'kumi', label: 'overpass.kumi.systems', url: 'https://overpass.kumi.systems/api/interpreter' },
  { id: 'mailru', label: 'maps.mail.ru', url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter' },
] as const;

/** OpenStreetMap's servers ask clients to say what they are; it names no project and nobody. */
const OSM_USER_AGENT = 'level-editor/1.0 (+https://openstreetmap.org/copyright)';

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

let lastGoodMirror = '';
/** A busy server takes its time over a city tile. */
const OVERPASS_TIMEOUT_MS = 45_000;

async function proxyLiveOsmQuery(
  query: string,
  bounds?: { south?: number; west?: number; north?: number; east?: number },
): Promise<{ status: number; contentType: string; body: string; mirror: string }> {
  const errors: string[] = [];
  // The one that answered last goes first: a map is many tiles, and a dead server costs its wait each time.
  const mirrors = [...UPSTREAM_OVERPASS_MIRRORS].sort((a, b) => Number(b.id === lastGoodMirror) - Number(a.id === lastGoodMirror));
  for (const m of mirrors) {
    try {
      const res = await fetchWithTimeout(
        m.url,
        {
          method: 'POST',
          headers: {
            'User-Agent': OSM_USER_AGENT,
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
          body: new URLSearchParams({ data: query }).toString(),
        },
        OVERPASS_TIMEOUT_MS,
      );
      if (!res.ok) {
        errors.push(`${m.label} HTTP ${res.status}`);
        continue;
      }
      const text = await res.text();
      const failure = overpassFailure(text);
      if (failure) {
        errors.push(`${m.label}: ${failure}`);
        continue;
      }
      if (text.trimStart().startsWith('{')) {
        lastGoodMirror = m.id;
        return { status: 200, contentType: 'application/json', body: text, mirror: m.label };
      }
      errors.push(`${m.label} returned non-JSON`);
    } catch (err) {
      errors.push(`${m.label}: ${(err as Error).message}`);
    }
  }

  // Small-tile fallback to the official OpenStreetMap 0.6 XML map API.
  const { south, west, north, east } = bounds ?? {};
  if (
    typeof south === 'number' &&
    typeof west === 'number' &&
    typeof north === 'number' &&
    typeof east === 'number' &&
    Number.isFinite(south) &&
    Number.isFinite(west) &&
    Number.isFinite(north) &&
    Number.isFinite(east) &&
    Math.abs(south) <= 90 &&
    Math.abs(north) <= 90 &&
    Math.abs(west) <= 180 &&
    Math.abs(east) <= 180 &&
    north > south &&
    east > west
  ) {
    const span = Math.max(Math.abs(north - south), Math.abs(east - west));
    if (span <= 0.018) {
      try {
        const bbox = `${west.toFixed(6)},${south.toFixed(6)},${east.toFixed(6)},${north.toFixed(6)}`;
        const res = await fetchWithTimeout(
          `https://api.openstreetmap.org/api/0.6/map?bbox=${bbox}`,
          { method: 'GET', headers: { 'User-Agent': OSM_USER_AGENT } },
          18_000,
        );
        if (res.ok) {
          return { status: 200, contentType: 'application/xml', body: await res.text(), mirror: 'OSM 0.6 API' };
        }
        errors.push(`OSM 0.6 API HTTP ${res.status}`);
      } catch (err) {
        errors.push(`OSM 0.6 API: ${(err as Error).message}`);
      }
    }
  }

  return {
    status: 502,
    contentType: 'application/json',
    body: JSON.stringify({ ok: false, error: `All OSM mirrors failed: ${errors.join('; ')}` }),
    mirror: 'none',
  };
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
      server.middlewares.use(DEV_OSM_STATUS_PATH, (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }
        Promise.all(
          UPSTREAM_OVERPASS_MIRRORS.map(async (m) => {
            const t0 = Date.now();
            const statusUrl = m.url.replace(/\/interpreter$/, '/status');
            try {
              const r = await fetchWithTimeout(statusUrl, { headers: { 'User-Agent': OSM_USER_AGENT } }, 5000);
              return { id: m.id, label: m.label, ok: r.ok, latencyMs: Date.now() - t0, status: r.status };
            } catch (err) {
              return { id: m.id, label: m.label, ok: false, latencyMs: Date.now() - t0, error: (err as Error).message };
            }
          }),
        )
          .then((mirrors) => send(res, 200, { ok: true, mirrors }))
          .catch((err: Error) => send(res, 502, { ok: false, error: err.message }));
      });

      server.middlewares.use(DEV_OSM_LIVE_PATH, (req, res, next) => {
        if (req.method !== 'POST') {
          next();
          return;
        }
        readJson(req)
          .then(async (raw) => {
            const payload = raw as { query?: unknown; bounds?: { south?: number; west?: number; north?: number; east?: number } };
            if (typeof payload?.query !== 'string' || payload.query.length === 0 || payload.query.length > 32_768) {
              send(res, 400, { ok: false, error: 'Invalid Overpass query' });
              return;
            }
            const result = await proxyLiveOsmQuery(payload.query, payload.bounds);
            res.statusCode = result.status;
            res.setHeader('Content-Type', result.contentType);
            res.setHeader('X-OSM-Mirror', result.mirror);
            res.end(result.body);
          })
          .catch((err: Error) => send(res, 400, { ok: false, error: `Invalid request body: ${err.message}` }));
      });

      server.middlewares.use(DEV_OSM_PATH, (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }
        const url = new URL(req.url ?? '/', 'http://localhost');
        const city = url.searchParams.get('city') ?? '';
        const rel = CACHED_OSM_FILES[city];
        if (!rel) {
          send(res, 404, { ok: false, error: 'unknown city OSM extract' });
          return;
        }
        const full = path.join(root, rel);
        if (!fs.existsSync(full)) {
          send(res, 404, { ok: false, error: `missing cached extract ${rel}` });
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        fs.createReadStream(full).pipe(res);
      });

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

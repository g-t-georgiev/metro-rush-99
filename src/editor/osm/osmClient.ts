import { OsmData, OsmRelation, OsmWay, overpassQuery, parseOsm } from './osmData';

/*
 * Resilient live OpenStreetMap / Overpass client for the Level Editor:
 * - Automatic failover & backoff across dev proxy + public Overpass mirrors
 *   + OSM 0.6 XML map API fallback for small tiles.
 * - Bounding-box tile chunking with seam overlap and element deduplication.
 * - IndexedDB caching so live pulls feel instant and survive mirror outages.
 * - Full AbortSignal cancellation & tile/mirror progress callbacks.
 */

export interface GeoBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface OsmTile extends GeoBounds {
  index: number;
  row: number;
  col: number;
}

export interface OsmMirrorSpec {
  id: string;
  label: string;
  kind: 'proxy' | 'overpass' | 'osm06';
  url: string;
  /** OSM 0.6 /map API rejects large bounding boxes. */
  maxBoxDeg?: number;
}

export const DEFAULT_OSM_MIRRORS: readonly OsmMirrorSpec[] = [
  { id: 'proxy', label: 'Dev Proxy', kind: 'proxy', url: '/api/dev/osm/live' },
  { id: 'overpass-de', label: 'overpass-api.de', kind: 'overpass', url: 'https://overpass-api.de/api/interpreter' },
  { id: 'kumi', label: 'overpass.kumi.systems', kind: 'overpass', url: 'https://overpass.kumi.systems/api/interpreter' },
  { id: 'mailru', label: 'maps.mail.ru', kind: 'overpass', url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter' },
  { id: 'osm06', label: 'OSM 0.6 API', kind: 'osm06', url: 'https://api.openstreetmap.org/api/0.6/map', maxBoxDeg: 0.018 },
];

export interface OsmMirrorHealth {
  id: string;
  label: string;
  ok: boolean;
  latencyMs: number;
  status?: number;
  error?: string;
}

export interface OsmFetchProgress {
  completedTiles: number;
  totalTiles: number;
  cachedTiles: number;
  activeMirror: string;
  status: string;
  elementsSoFar: number;
}

export interface OsmFetchOptions {
  /** Split boxes larger than this into overlapping square tiles (m). */
  tileSizeM?: number;
  /** Overlap between adjacent tiles so roads/bridges stay continuous (m). */
  tileOverlapM?: number;
  /** Use IndexedDB cache when available. Defaults to true. */
  useCache?: boolean;
  /** Override mirror list (useful in tests or custom deployments). */
  mirrors?: readonly OsmMirrorSpec[];
  /** Custom fetch implementation (defaults to globalThis.fetch). */
  fetchFn?: typeof fetch;
  /** Base URL prefix for the dev proxy (e.g. import.meta.env.BASE_URL). */
  baseUrl?: string;
  /** Cancellation token. */
  signal?: AbortSignal;
  /** Live progress listener. */
  onProgress?: (p: OsmFetchProgress) => void;
  /** Maximum retry attempts per mirror for transient 429/5xx responses. */
  maxRetriesPerMirror?: number;
  /** Base backoff delay (ms); scaled exponentially per retry. */
  backoffMs?: number;
}

const CACHE_DB_NAME = 'metro_rush_99_osm_cache';
const CACHE_STORE = 'tiles';
const CACHE_VERSION = 1;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function boundsAroundCenter(lat: number, lon: number, halfExtentM: number, marginM = 80): GeoBounds {
  const span = Math.max(50, halfExtentM + marginM);
  const dLat = span / 110_574;
  const dLon = span / (111_320 * Math.max(0.15, Math.cos((lat * Math.PI) / 180)));
  return {
    south: lat - dLat,
    west: lon - dLon,
    north: lat + dLat,
    east: lon + dLon,
  };
}

/** Splits `bounds` into overlapping tiles of roughly `tileSizeM` × `tileSizeM`. */
export function buildOsmTiles(bounds: GeoBounds, tileSizeM = 1000, tileOverlapM = 50): OsmTile[] {
  const midLat = (bounds.south + bounds.north) * 0.5;
  const mPerLat = 110_574;
  const mPerLon = 111_320 * Math.max(0.15, Math.cos((midLat * Math.PI) / 180));
  const totalH = Math.max(1, (bounds.north - bounds.south) * mPerLat);
  const totalW = Math.max(1, (bounds.east - bounds.west) * mPerLon);
  const rows = Math.max(1, Math.min(6, Math.ceil(totalH / Math.max(250, tileSizeM))));
  const cols = Math.max(1, Math.min(6, Math.ceil(totalW / Math.max(250, tileSizeM))));
  const dLat = (bounds.north - bounds.south) / rows;
  const dLon = (bounds.east - bounds.west) / cols;
  const padLat = tileOverlapM / mPerLat;
  const padLon = tileOverlapM / mPerLon;

  const tiles: OsmTile[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      tiles.push({
        index: tiles.length,
        row: r,
        col: c,
        south: bounds.south + r * dLat - (r > 0 ? padLat : 0),
        north: bounds.south + (r + 1) * dLat + (r + 1 < rows ? padLat : 0),
        west: bounds.west + c * dLon - (c > 0 ? padLon : 0),
        east: bounds.west + (c + 1) * dLon + (c + 1 < cols ? padLon : 0),
      });
    }
  }
  return tiles;
}

/** Deduplicates ways and relations across multiple overlapping OSM tiles by OSM id. */
export function mergeOsmData(chunks: readonly OsmData[]): OsmData {
  const waysById = new Map<number, OsmWay>();
  const relsById = new Map<number, OsmRelation>();
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;

  for (const chunk of chunks) {
    if (chunk.bounds) {
      minLat = Math.min(minLat, chunk.bounds.minLat);
      minLon = Math.min(minLon, chunk.bounds.minLon);
      maxLat = Math.max(maxLat, chunk.bounds.maxLat);
      maxLon = Math.max(maxLon, chunk.bounds.maxLon);
    }
    for (const w of chunk.ways) {
      const prev = waysById.get(w.id);
      if (!prev || w.coords.length > prev.coords.length) waysById.set(w.id, w);
    }
    for (const r of chunk.relations) {
      const prev = relsById.get(r.id);
      if (!prev || r.ways.length > prev.ways.length) relsById.set(r.id, r);
    }
  }

  return {
    bounds: Number.isFinite(minLat) ? { minLat, minLon, maxLat, maxLon } : null,
    ways: [...waysById.values()],
    relations: [...relsById.values()],
  };
}

function tileCacheKey(b: GeoBounds): string {
  const q = (v: number) => v.toFixed(4);
  return `v${CACHE_VERSION}:${q(b.south)},${q(b.west)},${q(b.north)},${q(b.east)}`;
}

interface CacheEntry {
  key: string;
  text: string;
  savedAt: number;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CACHE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CACHE_STORE)) {
          db.createObjectStore(CACHE_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readCachedTile(key: string): Promise<string | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE, 'readonly');
      const req = tx.objectStore(CACHE_STORE).get(key);
      req.onsuccess = () => {
        const entry = req.result as CacheEntry | undefined;
        if (!entry || Date.now() - entry.savedAt > CACHE_TTL_MS) {
          resolve(null);
        } else {
          resolve(entry.text);
        }
        db.close();
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function writeCachedTile(key: string, text: string): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE, 'readwrite');
      const entry: CacheEntry = { key, text, savedAt: Date.now() };
      tx.objectStore(CACHE_STORE).put(entry);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function clearOsmTileCache(): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE, 'readwrite');
      tx.objectStore(CACHE_STORE).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const id = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      reject(new DOMException('OSM fetch cancelled', 'AbortError'));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function resolveMirrorUrl(spec: OsmMirrorSpec, baseUrl = '/'): string {
  if (spec.kind !== 'proxy') return spec.url;
  const prefix = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  return `${prefix}${spec.url.startsWith('/') ? '' : '/'}${spec.url}`;
}

async function fetchTileFromMirror(
  spec: OsmMirrorSpec,
  bounds: GeoBounds,
  query: string,
  fetchFn: typeof fetch,
  baseUrl: string,
  signal?: AbortSignal,
): Promise<{ text: string; data: OsmData }> {
  const url = resolveMirrorUrl(spec, baseUrl);
  let res: Response;
  if (spec.kind === 'proxy') {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, bounds }),
      signal,
    });
  } else if (spec.kind === 'overpass') {
    res = await fetchFn(url, {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
      signal,
    });
  } else {
    const bbox = `${bounds.west.toFixed(6)},${bounds.south.toFixed(6)},${bounds.east.toFixed(6)},${bounds.north.toFixed(6)}`;
    res = await fetchFn(`${url}?bbox=${bbox}`, { method: 'GET', signal });
  }
  if (!res.ok) {
    const retryAfter = Number.parseFloat(res.headers.get('Retry-After') ?? '');
    const err = new Error(`${spec.label} HTTP ${res.status}`) as Error & { status?: number; retryAfterMs?: number };
    err.status = res.status;
    if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfterMs = Math.min(8000, retryAfter * 1000);
    throw err;
  }
  const text = await res.text();
  const data = parseOsm(text);
  if (data.ways.length === 0 && data.relations.length === 0) {
    // Valid JSON error body from Overpass can come back with HTTP 200 and a remark field.
    const trimmed = text.trimStart();
    if (trimmed.startsWith('{')) {
      try {
        const raw = JSON.parse(trimmed) as { remark?: string };
        if (raw.remark) throw new Error(`${spec.label}: ${raw.remark}`);
      } catch (e) {
        if ((e as Error).message.startsWith(spec.label)) throw e;
      }
    }
  }
  return { text, data };
}

/** Fetches one bounding box with multi-mirror failover, exponential backoff, and optional caching. */
export async function fetchOsmTile(bounds: GeoBounds, opts: OsmFetchOptions = {}): Promise<{ data: OsmData; mirror: string; cached: boolean }> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const mirrors = opts.mirrors ?? DEFAULT_OSM_MIRRORS;
  const useCache = opts.useCache ?? true;
  const baseUrl = opts.baseUrl ?? '/';
  const maxRetries = opts.maxRetriesPerMirror ?? 1;
  const backoffMs = opts.backoffMs ?? 600;
  const key = tileCacheKey(bounds);

  if (useCache) {
    const cached = await readCachedTile(key);
    if (cached) {
      try {
        return { data: parseOsm(cached), mirror: 'cache', cached: true };
      } catch {
        // Ignore corrupt cache entry and re-fetch live.
      }
    }
  }

  const query = overpassQuery(bounds.south, bounds.west, bounds.north, bounds.east);
  const boxDeg = Math.max(Math.abs(bounds.north - bounds.south), Math.abs(bounds.east - bounds.west));
  const errors: string[] = [];

  for (const spec of mirrors) {
    if (opts.signal?.aborted) throw new DOMException('OSM fetch cancelled', 'AbortError');
    if (spec.maxBoxDeg && boxDeg > spec.maxBoxDeg) continue;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (opts.signal?.aborted) throw new DOMException('OSM fetch cancelled', 'AbortError');
      try {
        const { text, data } = await fetchTileFromMirror(spec, bounds, query, fetchFn, baseUrl, opts.signal);
        if (useCache && (data.ways.length > 0 || data.relations.length > 0)) {
          await writeCachedTile(key, text);
        }
        return { data, mirror: spec.label, cached: false };
      } catch (err) {
        if ((err as Error).name === 'AbortError') throw err;
        const e = err as Error & { status?: number; retryAfterMs?: number };
        const msg = e.message || String(err);
        errors.push(msg);
        // 404/405 on the dev proxy means static build (no proxy mounted) -> move straight to direct mirrors.
        if (spec.kind === 'proxy' && (e.status === 404 || e.status === 405)) break;
        const retryable = e.status === undefined || isRetryableStatus(e.status);
        if (!retryable || attempt >= maxRetries) break;
        const wait = e.retryAfterMs ?? backoffMs * Math.pow(2, attempt);
        await sleep(wait, opts.signal);
      }
    }
  }

  throw new Error(`All OpenStreetMap endpoints failed: ${errors.join('; ')}`);
}

/**
 * Fetches an arbitrary geographic bounding box using overlapping tiles,
 * caching, multi-mirror failover, and deduplication.
 */
export async function fetchOsmArea(
  bounds: GeoBounds,
  opts: OsmFetchOptions = {},
): Promise<{ data: OsmData; tiles: number; cachedTiles: number; mirrorsUsed: string[] }> {
  const tiles = buildOsmTiles(bounds, opts.tileSizeM ?? 1000, opts.tileOverlapM ?? 50);
  const chunks: OsmData[] = [];
  const mirrorsUsed = new Set<string>();
  let cachedTiles = 0;
  let elementsSoFar = 0;

  for (let i = 0; i < tiles.length; i++) {
    if (opts.signal?.aborted) throw new DOMException('OSM fetch cancelled', 'AbortError');
    const tile = tiles[i];
    opts.onProgress?.({
      completedTiles: i,
      totalTiles: tiles.length,
      cachedTiles,
      activeMirror: 'Connecting…',
      status: tiles.length > 1 ? `Fetching tile ${i + 1} of ${tiles.length}…` : 'Fetching map data…',
      elementsSoFar,
    });
    const res = await fetchOsmTile(tile, opts);
    chunks.push(res.data);
    mirrorsUsed.add(res.mirror);
    if (res.cached) cachedTiles++;
    elementsSoFar += res.data.ways.length + res.data.relations.length;
    opts.onProgress?.({
      completedTiles: i + 1,
      totalTiles: tiles.length,
      cachedTiles,
      activeMirror: res.mirror,
      status: res.cached ? `Tile ${i + 1}/${tiles.length} loaded from cache` : `Tile ${i + 1}/${tiles.length} via ${res.mirror}`,
      elementsSoFar,
    });
  }

  return {
    data: mergeOsmData(chunks),
    tiles: tiles.length,
    cachedTiles,
    mirrorsUsed: [...mirrorsUsed],
  };
}

/** Checks live reachability of the dev proxy mirror health endpoint (or direct Overpass status). */
export async function probeOsmMirrors(baseUrl = '/', signal?: AbortSignal): Promise<OsmMirrorHealth[]> {
  const prefix = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  try {
    const res = await fetch(`${prefix}/api/dev/osm/status`, { signal });
    if (res.ok && (res.headers.get('content-type') ?? '').includes('application/json')) {
      const json = (await res.json()) as { mirrors?: OsmMirrorHealth[] };
      if (Array.isArray(json.mirrors)) return json.mirrors;
    }
  } catch {
    // Static build or offline: probe direct Overpass mirrors lightly.
  }

  const direct = DEFAULT_OSM_MIRRORS.filter((m) => m.kind === 'overpass');
  return Promise.all(
    direct.map(async (m): Promise<OsmMirrorHealth> => {
      const t0 = performance.now();
      const statusUrl = m.url.replace(/\/interpreter$/, '/status');
      try {
        const res = await fetch(statusUrl, { signal });
        return {
          id: m.id,
          label: m.label,
          ok: res.ok,
          latencyMs: Math.round(performance.now() - t0),
          status: res.status,
          error: res.ok ? undefined : `HTTP ${res.status}`,
        };
      } catch (err) {
        return {
          id: m.id,
          label: m.label,
          ok: false,
          latencyMs: Math.round(performance.now() - t0),
          error: (err as Error).message,
        };
      }
    }),
  );
}

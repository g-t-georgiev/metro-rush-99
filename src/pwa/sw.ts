/**
 * The service worker (roadmap 6.2), built to `sw.js` at the root of the
 * build. `scripts/pwaServiceWorker.ts` puts the list of files to precache
 * and a version (a hash of their contents) in place of
 * `__PRECACHE_MANIFEST__`. The routing rules are in `swRoutes.ts`.
 *
 * A new build installs alongside the running one and waits; the page offers
 * a restart (`registerServiceWorker.ts`), which tells it to take over.
 * No module imports at run time: this file is bundled on its own.
 */
import { SKIP_WAITING, cacheNames, fontSheetOf, latinFontFiles, routeRequest, staleCaches } from './swRoutes';

declare const __PRECACHE_MANIFEST__: { version: string; urls: string[] };

// The few service worker types used here (the DOM typings the project uses have none).
interface ExtendableEvent extends Event {
  waitUntil(p: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  readonly request: Request;
  respondWith(r: Promise<Response>): void;
}
interface MessageEventLike extends Event {
  readonly data: unknown;
}
interface WorkerScope {
  readonly registration: { readonly scope: string };
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', fn: (e: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', fn: (e: FetchEvent) => void): void;
  addEventListener(type: 'message', fn: (e: MessageEventLike) => void): void;
}

const sw = self as unknown as WorkerScope;
const manifest = __PRECACHE_MANIFEST__;
const scope = sw.registration.scope;
const names = cacheNames(scope, manifest.version);
/** An install waits no longer than this for the fonts, ms. */
const FONTS_WAIT_MS = 15000;

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(names.precache)
      .then((cache) => cache.addAll(manifest.urls.map((u) => new URL(u, scope).href)))
      // The first visit's own font requests come before there is a worker to keep them.
      .then(() => Promise.race([keepFonts().catch(() => undefined), new Promise((done) => setTimeout(done, FONTS_WAIT_MS))])),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(staleCaches(keys, scope, manifest.version).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('message', (event) => {
  if (event.data === SKIP_WAITING) void sw.skipWaiting();
});

sw.addEventListener('fetch', (event) => {
  const req = event.request;
  const route = routeRequest({ url: req.url, method: req.method, mode: req.mode }, scope);
  switch (route.kind) {
    case 'page':
      event.respondWith(page(req, route.path));
      return;
    case 'precache':
      event.respondWith(cacheFirst(req));
      return;
    case 'font':
      event.respondWith(staleWhileRevalidate(req));
      return;
    default:
      return; // the browser fetches it as if there were no worker
  }
});

/** Fetches the game page's web fonts that are not kept yet. The game runs without them, so a failure is no matter. */
async function keepFonts(): Promise<void> {
  const html = await caches.match(new URL('index.html', scope).href, { cacheName: names.precache });
  const sheet = html && fontSheetOf(await html.text());
  if (!sheet) return;
  const cache = await caches.open(names.runtime);
  const keep = async (url: string): Promise<Response | null> => {
    const kept = await cache.match(url, { ignoreVary: true });
    // One kept for a plain link can't be read here, so it is fetched again.
    if (kept && kept.type !== 'opaque') return kept;
    const res = await fetch(url);
    if (!res.ok) return null;
    await cache.put(url, res.clone());
    return res;
  };
  const css = await keep(sheet);
  if (css) await Promise.all(latinFontFiles(await css.text()).map(keep));
}

async function page(req: Request, path: string): Promise<Response> {
  const cached = await caches.match(new URL(path, scope).href, { cacheName: names.precache });
  return cached ?? fetch(req);
}

async function cacheFirst(req: Request): Promise<Response> {
  const cached = await caches.match(req, { cacheName: names.precache, ignoreSearch: true });
  return cached ?? fetch(req);
}

async function staleWhileRevalidate(req: Request): Promise<Response> {
  const cache = await caches.open(names.runtime);
  const cached = await cache.match(req, { ignoreVary: true });
  const fresh = fetch(req)
    .then((res) => {
      if (res.ok || res.type === 'opaque') void cache.put(req, res.clone());
      return res;
    })
    .catch(() => cached ?? Response.error());
  return cached ?? fresh;
}

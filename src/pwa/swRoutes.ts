/**
 * How the service worker (roadmap 6.2) answers each request. Pure, so the
 * rules are tested without a browser; `sw.ts` applies them.
 *
 * - The game's own files are precached at install and served from the cache
 *   first, so single player starts and runs with no network.
 * - A page load (any `?room=` or `?playtest` included) gets the cached page:
 *   the editor's under `editor/`, else the game's.
 * - The API and the realtime socket always go to the network: online play,
 *   leaderboards and saves need the server, and the game copes without it.
 * - The web fonts the page names are fetched at install too, if they can be
 *   had, and refreshed in the background as they are used, so text keeps its
 *   look offline after the first visit.
 */

export type SwRoute =
  | { kind: 'page'; path: string }
  | { kind: 'precache' }
  | { kind: 'font' }
  | { kind: 'network' };

export const FONT_HOSTS: readonly string[] = ['fonts.googleapis.com', 'fonts.gstatic.com'];

/** The style sheet with the web fonts that a page links to, or null. */
export function fontSheetOf(html: string): string | null {
  const href = /href="(https:\/\/fonts\.googleapis\.com\/css2[^"]*)"/.exec(html)?.[1];
  return href ? href.replaceAll('&amp;', '&') : null;
}

/** The font files of a style sheet that the game's texts need: the latin ones, each once. */
export function latinFontFiles(css: string): string[] {
  const files = new Set<string>();
  for (const block of css.split('/* ')) {
    if (!block.startsWith('latin */')) continue;
    const url = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/.exec(block)?.[1];
    if (url) files.add(url);
  }
  return [...files];
}

export interface SwRequestInfo {
  url: string;
  method: string;
  /** `Request.mode`: 'navigate' for a page load. */
  mode: string;
}

/** `scope` is the service worker's scope URL, ending in '/'. */
export function routeRequest(req: SwRequestInfo, scope: string): SwRoute {
  if (req.method !== 'GET') return { kind: 'network' };
  const url = new URL(req.url);
  const base = new URL(scope);
  if (url.origin !== base.origin) {
    return FONT_HOSTS.includes(url.hostname) ? { kind: 'font' } : { kind: 'network' };
  }
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return { kind: 'network' };
  if (!url.pathname.startsWith(base.pathname)) return { kind: 'network' };
  if (req.mode === 'navigate') {
    const rel = url.pathname.slice(base.pathname.length);
    return { kind: 'page', path: rel === 'editor' || rel.startsWith('editor/') ? 'editor/index.html' : 'index.html' };
  }
  return { kind: 'precache' };
}

/** Cache names carry the scope, so previews under other paths on the same origin keep their own caches. */
export function cacheNames(scope: string, version: string): { precache: string; runtime: string; prefix: string } {
  const prefix = `metro-rush:${new URL(scope).pathname}:`;
  return { precache: `${prefix}${version}`, runtime: `${prefix}runtime`, prefix };
}

/** The caches an activating worker deletes: this scope's older versions, nothing of other scopes. */
export function staleCaches(existing: readonly string[], scope: string, version: string): string[] {
  const names = cacheNames(scope, version);
  return existing.filter((n) => n.startsWith(names.prefix) && n !== names.precache && n !== names.runtime);
}

/** Message a page sends to the waiting worker to take over now. */
export const SKIP_WAITING = 'metro-rush:skip-waiting';

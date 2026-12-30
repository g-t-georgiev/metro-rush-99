import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { buildPrecacheManifest, precacheable } from '../scripts/pwaServiceWorker';
import {
  RegistrationLike,
  ServiceWorkerContainerLike,
  ServiceWorkerUpdates,
  SKIP_WAITING_MESSAGE,
  WorkerLike,
} from '../src/pwa/registerServiceWorker';
import { SKIP_WAITING, cacheNames, fontSheetOf, latinFontFiles, routeRequest, staleCaches } from '../src/pwa/swRoutes';

const SCOPE = 'https://example.github.io/metro-rush-99/b/dev/';
const get = (url: string, mode = 'cors') => routeRequest({ url, method: 'GET', mode }, SCOPE);

describe('service worker routes', () => {
  test('page loads get the cached game or editor page, whatever the query', () => {
    expect(get(SCOPE, 'navigate')).toEqual({ kind: 'page', path: 'index.html' });
    expect(get(`${SCOPE}?room=crew&name=A`, 'navigate')).toEqual({ kind: 'page', path: 'index.html' });
    expect(get(`${SCOPE}index.html?playtest`, 'navigate')).toEqual({ kind: 'page', path: 'index.html' });
    expect(get(`${SCOPE}editor/`, 'navigate')).toEqual({ kind: 'page', path: 'editor/index.html' });
    expect(get(`${SCOPE}editor`, 'navigate')).toEqual({ kind: 'page', path: 'editor/index.html' });
  });

  test("the game's files come from the precache; the server and other sites from the network", () => {
    expect(get(`${SCOPE}assets/main-abc.js`)).toEqual({ kind: 'precache' });
    expect(get(`${SCOPE}icons/icon-192.png`)).toEqual({ kind: 'precache' });
    expect(get('https://example.github.io/api/leaderboard/midtown/x')).toEqual({ kind: 'network' });
    expect(get('https://example.github.io/ws')).toEqual({ kind: 'network' });
    expect(routeRequest({ url: `${SCOPE}assets/main-abc.js`, method: 'POST', mode: 'cors' }, SCOPE)).toEqual({ kind: 'network' });
    // Another preview on the same origin is not ours to answer.
    expect(get('https://example.github.io/metro-rush-99/b/main/assets/x.js')).toEqual({ kind: 'network' });
    expect(get('https://tile.example.com/x.png')).toEqual({ kind: 'network' });
  });

  test('web fonts are cached as they are used', () => {
    expect(get('https://fonts.googleapis.com/css2?family=Chakra+Petch')).toEqual({ kind: 'font' });
    expect(get('https://fonts.gstatic.com/s/x.woff2')).toEqual({ kind: 'font' });
  });

  test("the page's own font link gives the style sheet, and that the latin files, each once", () => {
    const sheet = fontSheetOf(fs.readFileSync(path.join(import.meta.dir, '../index.html'), 'utf8'))!;
    expect(sheet).toStartWith('https://fonts.googleapis.com/css2?family=');
    expect(get(sheet)).toEqual({ kind: 'font' });
    expect(fontSheetOf('<link href="https://a.example/x.css">')).toBeNull();

    const face = (set: string, file: string) => `/* ${set} */\n@font-face {\n  src: url(https://fonts.gstatic.com/s/${file}.woff2) format('woff2');\n}\n`;
    const css = face('latin-ext', 'a') + face('latin', 'b') + face('vietnamese', 'c') + face('latin', 'b') + face('latin', 'd');
    expect(latinFontFiles(css)).toEqual(['https://fonts.gstatic.com/s/b.woff2', 'https://fonts.gstatic.com/s/d.woff2']);
  });

  test('an update deletes only its own scope\'s old caches', () => {
    const mine = cacheNames(SCOPE, 'v2');
    const old = cacheNames(SCOPE, 'v1').precache;
    const other = cacheNames('https://example.github.io/metro-rush-99/b/main/', 'v9');
    const existing = [old, mine.precache, mine.runtime, other.precache, other.runtime, 'someone-else'];
    expect(staleCaches(existing, SCOPE, 'v2')).toEqual([old]);
  });

  test('page and worker agree on the restart message', () => {
    expect(SKIP_WAITING_MESSAGE).toBe(SKIP_WAITING);
  });
});

describe('precache list', () => {
  test('lists the build, skips notes, maps and the worker, and versions by content', () => {
    const files = new Map<string, string>([
      ['index.html', '<html>'],
      ['assets/main-1.js', 'a'],
      ['assets/main-1.js.map', '{}'],
      ['sw.js', 'x'],
      ['server.mjs', 's'],
      ['assets/aistudio/spec.md', '#'],
    ]);
    const m = buildPrecacheManifest(files);
    expect(m.urls).toEqual(['assets/main-1.js', 'index.html']);
    expect(m.version).toMatch(/^[0-9a-f]{16}$/);
    expect(buildPrecacheManifest(new Map(files)).version).toBe(m.version);
    expect(buildPrecacheManifest(new Map([...files, ['index.html', '<html lang>']])).version).not.toBe(m.version);
    expect(precacheable('icons/icon-192.png')).toBe(true);
  });

  test('the worker source keeps the placeholder the build fills, and imports only its routes', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dir, '../src/pwa/sw.ts'), 'utf8');
    expect(src).toContain('__PRECACHE_MANIFEST__');
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports).toEqual(['./swRoutes']);
  });
});

describe('update prompt', () => {
  class FakeWorker implements WorkerLike {
    public state = 'installing';
    public posted: unknown[] = [];
    private fns: Array<() => void> = [];
    postMessage(m: unknown) {
      this.posted.push(m);
    }
    addEventListener(_t: 'statechange', fn: () => void) {
      this.fns.push(fn);
    }
    become(state: string) {
      this.state = state;
      for (const fn of this.fns) fn();
    }
  }

  function setup(controlled: boolean, waiting: FakeWorker | null = null) {
    let updateFound: () => void = () => {};
    let controllerChange: () => void = () => {};
    const reg: RegistrationLike = {
      installing: null,
      waiting,
      active: null,
      addEventListener: (_t, fn) => {
        updateFound = fn;
      },
      update: async () => undefined,
    };
    const container: ServiceWorkerContainerLike = {
      controller: controlled ? new FakeWorker() : null,
      register: async () => reg,
      addEventListener: (_t, fn) => {
        controllerChange = fn;
      },
    };
    let reloads = 0;
    const updates = new ServiceWorkerUpdates(container, () => reloads++);
    return {
      updates,
      reg,
      newWorker: () => {
        const w = new FakeWorker();
        reg.installing = w;
        updateFound();
        return w;
      },
      takeOver: () => controllerChange(),
      reloads: () => reloads,
    };
  }

  test('the first install says the game now works offline', async () => {
    const s = setup(false);
    await s.updates.register('/b/dev/');
    s.newWorker().become('installed');
    expect(s.updates.getNotice()).toBe('offline-ready');
    s.takeOver(); // clients.claim() on the first install: no reload
    expect(s.reloads()).toBe(0);
  });

  test('a new build offers a restart, which hands over and reloads once', async () => {
    const s = setup(true);
    await s.updates.register('/b/dev/');
    const w = s.newWorker();
    expect(s.updates.getNotice()).toBe('none');
    w.become('installed');
    expect(s.updates.getNotice()).toBe('update-ready');
    s.updates.applyUpdate();
    expect(w.posted).toEqual([SKIP_WAITING_MESSAGE]);
    s.takeOver();
    s.takeOver();
    expect(s.reloads()).toBe(1);
  });

  test('a build already waiting from an earlier visit is offered at once', async () => {
    const s = setup(true, new FakeWorker());
    await s.updates.register('/');
    expect(s.updates.getNotice()).toBe('update-ready');
    s.updates.dismiss();
    expect(s.updates.getNotice()).toBe('none');
  });

  test('without service workers nothing happens', async () => {
    expect(await new ServiceWorkerUpdates(null, () => {}).register('/')).toBeNull();
  });
});

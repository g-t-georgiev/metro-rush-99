/**
 * Build step for the service worker (roadmap 6.2). `src/pwa/sw.ts` is its
 * own build input, written as `sw.js` (see `vite.config.ts`); this plugin
 * then lists every file of the build and of `public/` to precache, hashes
 * their contents into a version, and writes both into the worker in place of
 * `__PRECACHE_MANIFEST__`. Any change to the game makes a new version, which
 * the browser installs next to the running one.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

export const SW_ENTRY_NAME = 'sw';
export const SW_FILE = 'sw.js';
const PLACEHOLDER = '__PRECACHE_MANIFEST__';

/** Not worth a download on every install: source maps, notes, the server bundle. */
export function precacheable(file: string): boolean {
  return file !== SW_FILE && !/\.(map|md)$/i.test(file) && !file.startsWith('server.');
}

export interface PrecacheManifest {
  version: string;
  urls: string[];
}

/** Files are paths relative to the build root (`assets/main-1a2b.js`); they become URLs relative to the worker's scope. */
export function buildPrecacheManifest(files: ReadonlyMap<string, string | Uint8Array>): PrecacheManifest {
  const urls = [...files.keys()].filter(precacheable).sort();
  const hash = crypto.createHash('sha256');
  for (const url of urls) {
    hash.update(url);
    hash.update('\0');
    hash.update(files.get(url)!);
    hash.update('\0');
  }
  return { version: hash.digest('hex').slice(0, 16), urls };
}

function walk(dir: string, rel = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), relPath));
    else out.push(relPath);
  }
  return out;
}

export function pwaServiceWorker(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'metro-rush-service-worker',
    // After Vite has written the HTML pages into the bundle.
    enforce: 'post',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    generateBundle(_options, bundle) {
      const sw = Object.values(bundle).find((item) => item.type === 'chunk' && item.name === SW_ENTRY_NAME);
      if (!sw || sw.type !== 'chunk') {
        this.error(`no "${SW_ENTRY_NAME}" entry in the build: add src/pwa/sw.ts to the inputs`);
      }
      if (sw.fileName !== SW_FILE) this.error(`the service worker must be written as ${SW_FILE}, not ${sw.fileName}`);
      if (sw.imports.length > 0 || sw.dynamicImports.length > 0) {
        this.error(`${SW_FILE} imports ${sw.imports.join(', ')}: a module the page also uses was split out. Keep sw.ts self-contained.`);
      }
      if (!sw.code.includes(PLACEHOLDER)) this.error(`${SW_FILE} has no ${PLACEHOLDER} to fill`);

      const files = new Map<string, string | Uint8Array>();
      for (const item of Object.values(bundle)) {
        if (item === sw) continue;
        files.set(item.fileName, item.type === 'chunk' ? item.code : item.source);
      }
      if (config.publicDir) {
        for (const rel of walk(config.publicDir)) {
          if (!files.has(rel)) files.set(rel, fs.readFileSync(path.join(config.publicDir, rel)));
        }
      }
      const manifest = buildPrecacheManifest(files);
      sw.code = sw.code.split(PLACEHOLDER).join(JSON.stringify(manifest));
    },
  };
}

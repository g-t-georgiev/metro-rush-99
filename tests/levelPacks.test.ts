import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { buildCatalog, checkLevelPack, ContentCatalog, ContentFormat, Level, levelVersion } from '@metro/content';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { createLevelPackRouter, loadLevelPacks } from '../apps/server/src/content/levelPacks';
import { LevelPackService, PackStorage, StoredPack } from '../src/game/content/levelPacks';

const CONTENT_DIR = path.resolve(import.meta.dir, '../content');

/** A fresh copy of the bundled catalog, so tests never touch the game's own. */
function bundledCatalog(): ContentCatalog {
  return buildCatalog(CONTENT_FILES).catalog;
}

function memoryPacks(): PackStorage & { data: Map<string, StoredPack> } {
  const data = new Map<string, StoredPack>();
  return {
    data,
    all: async () => [...data.values()],
    put: async (p) => void data.set(p.id, structuredClone(p)),
    delete: async (id) => void data.delete(id),
  };
}

describe('level pack checks', () => {
  test('a pack brings only a level: everything it names must come with the app', () => {
    const base = bundledCatalog();
    const raw = JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, 'packs/old-midtown/level.json'), 'utf8'));
    const ok = checkLevelPack(raw, 'old-midtown', base);
    expect(ok.ok).toBe(true);
    const broken = structuredClone(raw);
    broken.population.traffic.pool[0].prefab = 'no_such_car';
    const bad = checkLevelPack(broken, 'old-midtown', base);
    expect(bad.ok).toBe(false);
    expect(bad.ok ? [] : bad.errors.join()).toContain('no vehicle "no_such_car"');
    expect(checkLevelPack({ ...raw, theme: 'nope' }, 'x', base).ok).toBe(false);
    expect(checkLevelPack({ format: 'metro-rush/level' }, 'x', base).ok).toBe(false);
  });

  test('the version tells layouts apart and is the same for the same level', () => {
    const level = bundledCatalog().get(ContentFormat.Level, 'midtown')!;
    expect(levelVersion(level)).toMatch(/^[0-9a-f]{16}$/);
    expect(levelVersion(structuredClone(level))).toBe(levelVersion(level));
    expect(levelVersion({ ...level, seed: level.seed + 1 })).not.toBe(levelVersion(level));
  });

  test('packs are not bundled with the app', () => {
    expect(CONTENT_FILES.some((f) => f.source.startsWith('packs/'))).toBe(false);
  });
});

describe('level pack server', () => {
  test('lists bundled levels and packs, hides hidden ones, and adds packs to its catalog', () => {
    const catalog = bundledCatalog();
    const lib = loadLevelPacks(CONTENT_DIR, catalog);
    expect(lib.errors).toEqual([]);
    const byId = new Map(lib.list().map((l) => [l.id, l]));
    expect(byId.get('midtown')).toMatchObject({ bundled: true });
    expect(byId.get('chicago')).toMatchObject({ bundled: true });
    expect(byId.get('old-midtown')).toMatchObject({ bundled: false, name: 'Old Midtown', revision: 1 });
    expect(byId.has('midtown-classic')).toBe(false);
    expect(byId.get('midtown')!.version).toBe(levelVersion(catalog.get(ContentFormat.Level, 'midtown')!));
    expect(catalog.get(ContentFormat.Level, 'old-midtown')).toBeDefined();
  });

  test('a broken pack is skipped with the reason', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'));
    fs.mkdirSync(path.join(dir, 'packs/broken'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'packs/broken/level.json'), '{"format":"metro-rush/level","id":"broken"}');
    const lib = loadLevelPacks(dir, bundledCatalog());
    expect(lib.list()).toEqual([]);
    expect(lib.errors.length).toBeGreaterThan(0);
  });
});

describe('level pack downloads', () => {
  let server: http.Server | null = null;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = null;
  });

  async function serve(contentDir = CONTENT_DIR): Promise<string> {
    const app = express();
    const lib = loadLevelPacks(contentDir, bundledCatalog());
    app.use('/api', createLevelPackRouter(() => lib));
    server = http.createServer(app);
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  test('the server answers a known version with 304', async () => {
    const url = await serve();
    const first = await fetch(`${url}/api/levels/old-midtown`);
    const etag = first.headers.get('etag')!;
    expect(((await first.json()) as { level: Level }).level.id).toBe('old-midtown');
    expect((await fetch(`${url}/api/levels/old-midtown`, { headers: { 'if-none-match': etag } })).status).toBe(304);
    expect((await fetch(`${url}/api/levels/nowhere`)).status).toBe(404);
    expect((await fetch(`${url}/api/levels/midtown-classic`)).status).toBe(404); // hidden
  });

  test('download a city, keep it across restarts, then remove it', async () => {
    const url = await serve();
    const http = (p: string, init?: RequestInit) => fetch(`${url}${p}`, init);
    const storage = memoryPacks();
    const catalog = bundledCatalog();
    const packs = new LevelPackService(storage, true, catalog, http);
    await packs.refresh();
    const entry = () => packs.entries().find((e) => e.id === 'old-midtown');
    expect(entry()).toMatchObject({ state: 'available', downloaded: false, bundled: false });
    expect(packs.entries().find((e) => e.id === 'midtown')?.state).toBe('current');

    expect(await packs.install('old-midtown')).toEqual({ ok: true });
    expect(catalog.get(ContentFormat.Level, 'old-midtown')?.name).toBe('Old Midtown');
    expect(entry()).toMatchObject({ state: 'current', downloaded: true });

    // Next start: a new catalog from the bundle, the kept pack added before any world.
    const nextCatalog = bundledCatalog();
    const next = new LevelPackService(storage, true, nextCatalog, http);
    await next.loadInstalled();
    expect(nextCatalog.get(ContentFormat.Level, 'old-midtown')).toBeDefined();

    await next.remove('old-midtown');
    expect(nextCatalog.get(ContentFormat.Level, 'old-midtown')).toBeUndefined();
    expect(storage.data.size).toBe(0);
  });

  test("a newer layout of a bundled city is offered as an update, and removing it brings the bundled one back", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'));
    const midtown = JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, 'levels/midtown/level.json'), 'utf8'));
    fs.mkdirSync(path.join(dir, 'levels/midtown'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'levels/midtown/level.json'), JSON.stringify({ ...midtown, revision: (midtown.revision ?? 1) + 1 }));
    const url = await serve(dir);
    const catalog = bundledCatalog();
    const bundled = catalog.get(ContentFormat.Level, 'midtown')!;
    const packs = new LevelPackService(memoryPacks(), true, catalog, (p, init) => fetch(`${url}${p}`, init));
    await packs.refresh();
    expect(packs.entries()).toEqual([expect.objectContaining({ id: 'midtown', state: 'update', bundled: true })]);
    await packs.install('midtown');
    expect(catalog.get(ContentFormat.Level, 'midtown')!.revision).toBe((bundled.revision ?? 1) + 1);
    expect(packs.entries()[0]).toMatchObject({ state: 'current', downloaded: true });
    await packs.remove('midtown');
    expect(catalog.get(ContentFormat.Level, 'midtown')).toBe(bundled);
  });

  test('a city the server cannot vouch for is not kept', async () => {
    const catalog = bundledCatalog();
    const storage = memoryPacks();
    const packs = new LevelPackService(storage, true, catalog, async () =>
      new Response(JSON.stringify({ level: { format: 'metro-rush/level', id: 'evil' } })),
    );
    const result = await packs.install('evil');
    expect(result.ok).toBe(false);
    expect(storage.data.size).toBe(0);
    expect(catalog.get(ContentFormat.Level, 'evil')).toBeUndefined();
  });

  test('ensureLevel downloads only what is missing; a static build downloads nothing', async () => {
    let calls = 0;
    const url = await serve();
    const catalog = bundledCatalog();
    const packs = new LevelPackService(null, true, catalog, (p, init) => {
      calls++;
      return fetch(`${url}${p}`, init);
    });
    expect(await packs.ensureLevel('midtown')).toBe(true);
    expect(calls).toBe(0);
    expect(await packs.ensureLevel('old-midtown')).toBe(true);
    expect(calls).toBe(1);
    const offline = new LevelPackService(null, false, bundledCatalog(), async () => new Response('{}'));
    expect(await offline.ensureLevel('old-midtown')).toBe(false);
  });
});

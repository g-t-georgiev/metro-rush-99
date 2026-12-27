import { describe, expect, mock, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCatalog, ContentFormat, formatContentJson } from '@metro/content';
import { listLevelIds, saveLevel } from '../scripts/devLevelApi';
import { probeDevSave, saveToRepo } from '../src/editor/devSave';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { applyPlaytest, isPlaytestUrl, PLAYTEST_STORAGE_KEY, readPlaytest, writePlaytest } from '../src/game/content/playtest';
import type { GameHost } from '../src/game/GameHost';
import { MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { PlaytestSession } from '../src/game/playtestSession';
import { CityPreference, CitySelection } from '../src/game/services/CityPreference';
import { MIDTOWN_LEVEL } from './midtown';

const ROOT = path.resolve(import.meta.dir, '..');
const midtownFile = CONTENT_FILES.find((f) => f.source.endsWith('midtown/level.json'))!;
const midtown = () => structuredClone(midtownFile.data) as Record<string, unknown> & { name: string; id: string };

function memoryStore() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

describe('formatContentJson', () => {
  test('writes every bundled level exactly as it is in the repository', () => {
    for (const id of listLevelIds(ROOT)) {
      const text = fs.readFileSync(path.join(ROOT, `content/levels/${id}/level.json`), 'utf8').replaceAll('\r\n', '\n');
      expect(formatContentJson(JSON.parse(text))).toBe(text);
    }
  });

  test('keeps short things on one line and opens lists of objects', () => {
    const out = formatContentJson({ a: { b: [1, 2], c: [{ x: 1 }] }, d: [] });
    expect(out).toBe('{\n  "a": {\n    "b": [1, 2],\n    "c": [\n      {"x": 1}\n    ]\n  },\n  "d": []\n}\n');
    expect(JSON.parse(out)).toEqual({ a: { b: [1, 2], c: [{ x: 1 }] }, d: [] });
  });
});

describe('dev level save', () => {
  const tempRepo = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'metro-save-'));
    fs.mkdirSync(path.join(root, 'content/levels/midtown'), { recursive: true });
    fs.mkdirSync(path.join(root, 'packages/sim/src/game/content'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'content/levels/midtown/level.json'), path.join(root, 'content/levels/midtown/level.json'));
    return root;
  };

  test('writes the level in the repo style and skips an unchanged file', () => {
    const root = tempRepo();
    const doc = midtown();
    doc.name = 'Midtown Edited';
    const r = saveLevel(root, 'midtown', doc);
    expect(r.status).toBe(200);
    expect(r.written).toEqual(['content/levels/midtown/level.json']);
    expect(fs.readFileSync(path.join(root, r.written[0]), 'utf8')).toBe(formatContentJson(doc));
    expect(saveLevel(root, 'midtown', doc).written).toEqual([]);
  });

  test('a new level gets its folder and the content index is regenerated', () => {
    const root = tempRepo();
    const doc = { ...midtown(), id: 'uptown', name: 'Uptown' };
    const r = saveLevel(root, 'uptown', doc);
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ ok: true, file: 'content/levels/uptown/level.json', created: true });
    const index = fs.readFileSync(path.join(root, 'packages/sim/src/game/content/contentFiles.generated.ts'), 'utf8');
    expect(index).toContain("'../../../../../content/levels/uptown/level.json'");
    expect(listLevelIds(root)).toEqual(['midtown', 'uptown']);
  });

  test('refuses bad ids, mismatched ids and invalid levels', () => {
    const root = tempRepo();
    expect(saveLevel(root, '../etc', midtown()).status).toBe(400);
    expect(saveLevel(root, 'Up Town', midtown()).status).toBe(400);
    expect(saveLevel(root, 'uptown', midtown()).status).toBe(400); // the file says "midtown"
    const r = saveLevel(root, 'midtown', { ...midtown(), name: '' });
    expect(r.status).toBe(422);
    expect(r.body.ok ? [] : r.body.errors[0]).toContain('content/levels/midtown/level.json: name');
    expect(fs.readFileSync(path.join(root, 'content/levels/midtown/level.json'), 'utf8')).toBe(
      fs.readFileSync(path.join(ROOT, 'content/levels/midtown/level.json'), 'utf8'),
    );
  });

  test('the editor client only offers saving when the endpoint answers with JSON', async () => {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    expect(await probeDevSave(async () => json({ ok: true, levels: [] }))).toBe(true);
    expect(await probeDevSave(async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }))).toBe(false);
    expect(await probeDevSave(async () => Promise.reject(new Error('offline')))).toBe(false);

    const seen: Array<[string, RequestInit | undefined]> = [];
    const result = await saveToRepo({ id: 'midtown' }, async (url, init) => {
      seen.push([url, init]);
      return json({ ok: false, errors: ['nope'] }, 422);
    });
    expect(result).toEqual({ ok: false, errors: ['nope'] });
    expect(seen[0][0]).toEndWith('api/dev/levels/midtown');
    expect(seen[0][1]?.method).toBe('PUT');
  });
});

describe('play-test', () => {
  test('the URL flag and the stored level round-trip', () => {
    expect(isPlaytestUrl('?playtest=1')).toBe(true);
    expect(isPlaytestUrl('?foo=1')).toBe(false);
    const store = memoryStore();
    expect(readPlaytest(store)).toBeNull();
    writePlaytest(store, 'levels/midtown/level.json', { a: 1 }, 42);
    expect(readPlaytest(store)).toEqual({ source: 'levels/midtown/level.json', data: { a: 1 }, savedAt: 42 });
    store.setItem(PLAYTEST_STORAGE_KEY, '{broken');
    expect(readPlaytest(store)).toBeNull();
  });

  test('a valid level replaces the bundled one; an invalid one leaves the catalog alone', () => {
    const { catalog } = buildCatalog(CONTENT_FILES);
    const doc = { ...midtown(), name: 'Midtown Test' };
    const ok = applyPlaytest({ source: 'midtown.json', data: doc, savedAt: 1 }, CONTENT_FILES, catalog);
    expect(ok.ok).toBe(true);
    expect(catalog.get(ContentFormat.Level, 'midtown')?.name).toBe('Midtown Test');

    const bad = applyPlaytest({ source: 'midtown.json', data: { ...doc, name: '' }, savedAt: 2 }, CONTENT_FILES, catalog);
    expect(bad.ok).toBe(false);
    expect(bad.ok ? [] : bad.errors.join()).toContain('midtown.json');
    expect(catalog.get(ContentFormat.Level, 'midtown')?.name).toBe('Midtown Test');
  });

  test('the session drives the editor level and reloads it on each newer write', () => {
    const store = memoryStore();
    const { catalog } = buildCatalog(CONTENT_FILES);
    writePlaytest(store, 'uptown.json', { ...midtown(), id: 'uptown', name: 'Uptown' }, 1);
    let city: CitySelection | null = null;
    const host = {
      getCity: () => city!,
      reloadLevel: mock(() => {}),
      selectCity: mock((c: CitySelection) => void (city = c)),
    };
    const session = new PlaytestSession(store, CONTENT_FILES, catalog, (pref: CityPreference) => {
      city = pref.load();
      return host as unknown as GameHost;
    });
    expect(city!).toEqual({ levelId: 'uptown', themeId: 'metro-1999' });
    expect(session.getStatus()).toEqual({ levelName: 'Uptown', errors: [], reloads: 0 });

    session.refresh(); // same write: nothing to do
    expect(host.reloadLevel).not.toHaveBeenCalled();

    writePlaytest(store, 'uptown.json', { ...midtown(), id: 'uptown', name: 'Uptown 2' }, 2);
    session.refresh();
    expect(host.reloadLevel).toHaveBeenCalledTimes(1);
    expect(catalog.get(ContentFormat.Level, 'uptown')?.name).toBe('Uptown 2');

    writePlaytest(store, 'uptown.json', { ...midtown(), id: 'uptown', name: 'Uptown 3', theme: 'harbor-dusk' }, 3);
    session.refresh();
    expect(host.selectCity).toHaveBeenCalledWith({ levelId: 'uptown', themeId: 'harbor-dusk' });

    writePlaytest(store, 'uptown.json', { ...midtown(), id: 'uptown', name: '' }, 4);
    session.refresh();
    expect(session.getStatus().errors.length).toBeGreaterThan(0);
    expect(session.getStatus().levelName).toBe('Uptown 3');
    expect(host.reloadLevel).toHaveBeenCalledTimes(1);
  });

  test('without a level from the editor the session says so and loads the default city', () => {
    let city: CitySelection | null = null;
    const session = new PlaytestSession(memoryStore(), CONTENT_FILES, buildCatalog(CONTENT_FILES).catalog, (pref) => {
      city = pref.load();
      return {} as GameHost;
    });
    expect(city!.levelId).toBe('midtown');
    expect(session.getStatus().errors[0]).toContain('Play-test');
  });

  test('a mission restored after an edit removed checkpoints stays in range', () => {
    const missions = missionsFromLevel(MIDTOWN_LEVEL);
    const withCheckpoints = missions.find((m) => m.checkpoints.length > 1)!;
    const before = new MissionManager(missions);
    before.startMissionById(withCheckpoints.id, 0);
    const snap = { ...before.snapshot(), checkpointIndex: withCheckpoints.checkpoints.length - 1 };
    const fewer = missions.map((m) => (m.id === withCheckpoints.id ? { ...m, checkpoints: m.checkpoints.slice(0, 1) } : m));
    const after = new MissionManager(fewer);
    after.restore(snap);
    expect(after.snapshot().checkpointIndex).toBe(1);
  });
});

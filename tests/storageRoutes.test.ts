import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Server } from 'node:http';
import express from 'express';
import { MemoryAdapter, StorageController } from '@metro/storage';
import { createStorageRouter } from '../apps/server/src/StorageRoutes';

async function startServer(options: Parameters<typeof createStorageRouter>[1]): Promise<{ url: string; server: Server }> {
  const storage = new StorageController().registerAdapter(new MemoryAdapter());
  await storage.connect('memory', []);
  const app = express();
  app.use(express.json());
  app.use('/api/storage', createStorageRouter(storage, options));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ url: `http://127.0.0.1:${port}/api/storage`, server });
    });
  });
}

const run = { id: 'run_1', playerName: 'p', roomId: 'r', topSpeedKmh: 1, propsSmashed: 0, durationSec: 1, createdAt: 1 };
const put = (url: string) =>
  fetch(`${url}/runs`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(run) });

describe('storage routes (bug 6)', () => {
  let locked: { url: string; server: Server };
  let open: { url: string; server: Server };

  beforeAll(async () => {
    locked = await startServer({ adminToken: '', writesPerMinute: 3 });
    open = await startServer({ adminToken: 's3cret-token' });
  });
  afterAll(() => {
    locked.server.close();
    open.server.close();
  });

  test('DELETE is disabled when no admin token is configured', async () => {
    expect((await fetch(`${locked.url}/runs`, { method: 'DELETE' })).status).toBe(403);
    expect((await fetch(`${locked.url}/runs/run_1`, { method: 'DELETE' })).status).toBe(403);
  });

  test('DELETE needs the right token', async () => {
    expect((await fetch(`${open.url}/runs`, { method: 'DELETE' })).status).toBe(401);
    const wrong = await fetch(`${open.url}/runs`, { method: 'DELETE', headers: { authorization: 'Bearer nope' } });
    expect(wrong.status).toBe(401);
    const right = await fetch(`${open.url}/runs`, { method: 'DELETE', headers: { authorization: 'Bearer s3cret-token' } });
    expect(right.status).toBe(200);
  });

  test('the game can still save runs, but writes are rate limited per IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await put(locked.url)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  test('race results are written by the server only, never over HTTP', async () => {
    const forged = { id: 'race_x', roomId: 'r', results: [{ name: 'me', place: 1 }] };
    const res = await fetch(`${open.url}/races`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(forged),
    });
    expect(res.status).toBe(403);
    expect((await fetch(`${open.url}/races`)).status).toBe(200);
  });
});

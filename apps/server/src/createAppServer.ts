import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { StorageController, MemoryAdapter } from '@metro/storage';
import { ServerSQLiteAdapter } from '@metro/storage/server';
import { RealtimeHub, RealtimeHubOptions } from './RealtimeHub';
import { createStorageRouter } from './StorageRoutes';
import { createTimeTrialRouter, TimeTrialRouterOptions } from './leaderboard/timeTrialRoutes';

export interface AppServerHandle {
  server: http.Server;
  hub: RealtimeHub;
  storage: StorageController;
}

export interface AppServerOptions {
  /** Realtime hub options, e.g. simulated network conditions for `bun run dev:mp`. */
  realtime?: RealtimeHubOptions;
  /** Time trial checking, e.g. a test's own levels. */
  timeTrials?: TimeTrialRouterOptions;
}

export async function startAppServer(port?: number, options: AppServerOptions = {}): Promise<AppServerHandle> {
  const isProd =
    process.env.NODE_ENV === 'production' || import.meta.url.endsWith('.mjs');
  const listenPort = port ?? (isProd ? Number(process.env.PORT ?? 3000) : 3000);

  const app = express();

  // Initialize OOP StorageController with SQLite primary + Memory fallback
  const storage = new StorageController();
  storage
    .registerAdapter(new ServerSQLiteAdapter(path.resolve(process.cwd(), 'data/metro_rush.sqlite')))
    .registerAdapter(new MemoryAdapter());

  await storage.connect('sqlite', ['memory']);

  // Before the JSON parser below: a time trial's recording is bigger than it allows.
  app.use('/api', createTimeTrialRouter(storage, options.timeTrials));
  app.use(express.json({ limit: '256kb' }));

  // Create HTTP server so WebSocket upgrade shares the listening port
  const server = http.createServer(app);
  const hub = new RealtimeHub(server, {
    ...options.realtime,
    onRaceFinished: (record) => {
      void storage.saveRaceRecord(record).catch((err) => console.error('Could not save race result:', err));
      options.realtime?.onRaceFinished?.(record);
    },
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      runtime: typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined' ? 'bun' : 'node',
      storage: storage.getHealth(),
      rooms: hub.getRoomSummaries(),
    });
  });

  app.get('/api/rooms', (_req, res) => {
    res.json({ rooms: hub.getRoomSummaries() });
  });

  app.get('/api/races', async (_req, res) => {
    try {
      res.json({ races: await storage.listRaces(20) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Could not list races' });
    }
  });

  app.use('/api/storage', createStorageRouter(storage));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: process.env.DISABLE_HMR !== 'true' },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    // Express 4 wildcard (the '/{*path}' form is Express 5 only and never matched).
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  await new Promise<void>((resolve) => {
    server.listen(listenPort, '0.0.0.0', () => {
      resolve();
    });
  });

  return { server, hub, storage };
}

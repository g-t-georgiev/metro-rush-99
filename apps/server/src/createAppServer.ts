import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { StorageController, MemoryAdapter } from '@metro/storage';
import { ServerSQLiteAdapter } from '@metro/storage/server';
import { RealtimeHub, RealtimeHubOptions } from './RealtimeHub';
import { createStorageRouter } from './StorageRoutes';
import { IceServerProvider } from './iceServers';
import { createTimeTrialRouter, TimeTrialRouterOptions } from './leaderboard/timeTrialRoutes';
import { bakeAhead } from './content/bakedLevels';
import { createLevelPackRouter, LevelPackLibrary, loadLevelPacks } from './content/levelPacks';

export interface AppServerHandle {
  server: http.Server;
  hub: RealtimeHub;
  storage: StorageController;
  /** Graceful shutdown: readiness fails, players are told to reconnect, then the port and database close. */
  close(): Promise<void>;
}

export interface AppServerOptions {
  /** Realtime hub options, e.g. simulated network conditions for `bun run dev:mp`. */
  realtime?: RealtimeHubOptions;
  /** Time trial checking, e.g. a test's own levels. */
  timeTrials?: TimeTrialRouterOptions;
  /** The SQLite file; `data/metro_rush.sqlite` under the working directory by default. */
  dbPath?: string;
  /** Behind a host's proxy: rate limits key on the forwarded client address. */
  trustProxy?: boolean;
  /** The address to listen on; every interface (`0.0.0.0`) by default. */
  host?: string;
  /** STUN/TURN for direct WebRTC links; the public STUN server only by default. */
  iceServers?: IceServerProvider;
  /** Where the level packs are read from; `content/` under the working directory by default. */
  contentDir?: string;
  /** Bake the levels it offers right after the start, in the background, so that nobody waits for the first race on one. */
  bakeAhead?: boolean;
}

export async function startAppServer(port?: number, options: AppServerOptions = {}): Promise<AppServerHandle> {
  const isProd =
    process.env.NODE_ENV === 'production' || import.meta.url.endsWith('.mjs');
  const listenPort = port ?? (isProd ? Number(process.env.PORT ?? 3000) : 3000);

  const app = express();
  if (options.trustProxy) app.set('trust proxy', true);

  // Initialize OOP StorageController with SQLite primary + Memory fallback
  const storage = new StorageController();
  storage
    .registerAdapter(new ServerSQLiteAdapter(options.dbPath ?? path.resolve(process.cwd(), 'data/metro_rush.sqlite')))
    .registerAdapter(new MemoryAdapter());

  await storage.connect('sqlite', ['memory']);

  // Level packs (roadmap 6.4). Read before anything plays, so rooms and time trials know the pack levels;
  // the dev server reads them again on each request, so a level saved from the editor is served at once.
  const contentDir = options.contentDir ?? path.resolve(process.cwd(), 'content');
  let levelPacks: LevelPackLibrary = loadLevelPacks(contentDir);
  for (const err of levelPacks.errors) console.warn(`[levels] skipped: ${err}`);
  app.use(
    '/api',
    createLevelPackRouter(() => {
      if (!isProd) levelPacks = loadLevelPacks(contentDir);
      return levelPacks;
    }),
  );

  // Before the JSON parser below: a time trial's recording or an OSM city level save is bigger than 256kb.
  app.use('/api', createTimeTrialRouter(storage, options.timeTrials));
  const json256k = express.json({ limit: '256kb' });
  app.use((req, res, next) => (req.path.startsWith('/api/dev/') ? next() : json256k(req, res, next)));

  // Create HTTP server so WebSocket upgrade shares the listening port
  const server = http.createServer(app);
  const hub = new RealtimeHub(server, {
    ...options.realtime,
    onRaceFinished: (record) => {
      void storage.saveRaceRecord(record).catch((err) => console.error('Could not save race result:', err));
      options.realtime?.onRaceFinished?.(record);
    },
  });

  const startedAt = Date.now();
  let closing = false;

  // STUN/TURN for players who turn on direct links. TURN credentials can be short-lived: never cache.
  const iceServers = options.iceServers ?? new IceServerProvider({ servers: null, cloudflare: null });
  app.get('/api/ice-servers', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ iceServers: await iceServers.get() });
  });

  // Liveness: the process answers. A host restarts the machine when this fails.
  app.get('/api/healthz', (_req, res) => {
    res.json({ status: 'ok', uptimeSec: Math.round((Date.now() - startedAt) / 1000) });
  });

  // Readiness: the database is up and the server is not shutting down. A host sends players elsewhere when this fails.
  app.get('/api/readyz', (_req, res) => {
    const db = storage.getHealth();
    const ready = !closing && db.state === 'connected';
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'unavailable',
      storage: db.driver,
      ...hub.stats,
      maxConnections: hub.limits.maxConnections,
    });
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
    server.listen(listenPort, options.host ?? '0.0.0.0', () => {
      resolve();
    });
  });

  const stopBaking = options.bakeAhead
    ? bakeAhead(levelPacks.list().flatMap(({ id }) => GAME_CONTENT.get(ContentFormat.Level, id) ?? []))
    : () => undefined;

  const close = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    stopBaking();
    hub.drain();
    hub.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await storage.disconnect().catch(() => undefined);
  };

  return { server, hub, storage, close };
}

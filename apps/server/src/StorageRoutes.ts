import { timingSafeEqual } from 'node:crypto';
import express, { NextFunction, Request, Response, Router } from 'express';
import {
  SERVER_ONLY_STORES,
  STORAGE_STORES,
  StorageController,
  StorageRecordBase,
  StorageStoreName,
} from '@metro/storage';

function parseStoreName(raw: string): StorageStoreName | null {
  return (STORAGE_STORES as readonly string[]).includes(raw) ? (raw as StorageStoreName) : null;
}

function isValidRecordId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 80 && /^[a-zA-Z0-9._-]+$/.test(id);
}

export interface StorageRouterOptions {
  /**
   * Token required for destructive routes (DELETE). When unset, those routes
   * are disabled entirely. Read from STORAGE_ADMIN_TOKEN by default.
   */
  adminToken?: string;
  /** Max PUTs per client IP per minute (the game saves runs and profiles this way). */
  writesPerMinute?: number;
}

function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readToken(req: Request): string {
  const auth = req.get('authorization') ?? '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return req.get('x-admin-token') ?? '';
}

export function requireAdminToken(adminToken: string | undefined) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!adminToken) {
      res.status(403).json({ error: 'Destructive storage routes are disabled (STORAGE_ADMIN_TOKEN is not set)' });
      return;
    }
    if (!tokensMatch(readToken(req), adminToken)) {
      res.status(401).json({ error: 'Admin token required' });
      return;
    }
    next();
  };
}

/** Fixed one-minute window per IP; enough to stop a script from flooding the leaderboard. */
export function rateLimitWrites(limitPerMinute: number, now: () => number = Date.now) {
  const windows = new Map<string, { start: number; count: number }>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip ?? 'unknown';
    const t = now();
    let w = windows.get(key);
    if (!w || t - w.start >= 60_000) {
      w = { start: t, count: 0 };
      windows.set(key, w);
    }
    w.count++;
    if (w.count > limitPerMinute) {
      res.status(429).json({ error: 'Too many writes, slow down' });
      return;
    }
    if (windows.size > 10_000) {
      for (const [k, v] of windows) if (t - v.start >= 60_000) windows.delete(k);
    }
    next();
  };
}

export function createStorageRouter(
  storageController: StorageController,
  options: StorageRouterOptions = {},
): Router {
  const router = express.Router();
  const adminOnly = requireAdminToken(options.adminToken ?? process.env.STORAGE_ADMIN_TOKEN);
  const limitWrites = rateLimitWrites(options.writesPerMinute ?? 30);

  router.get('/health', (_req: Request, res: Response) => {
    res.json({ health: storageController.getHealth() });
  });

  router.get('/:store/count', async (req: Request, res: Response) => {
    const store = parseStoreName(req.params.store);
    if (!store) {
      res.status(400).json({ error: 'Invalid store name' });
      return;
    }
    try {
      const records = await storageController.listRaw(store, 500);
      res.json({ count: records.length });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Count error' });
    }
  });

  router.get('/:store', async (req: Request, res: Response) => {
    const store = parseStoreName(req.params.store);
    if (!store) {
      res.status(400).json({ error: 'Invalid store name' });
      return;
    }
    const rawLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.floor(rawLimit))) : 100;
    try {
      const records = await storageController.listRaw(store, limit);
      res.json({ records });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'List error' });
    }
  });

  router.get('/:store/:id', async (req: Request, res: Response) => {
    const store = parseStoreName(req.params.store);
    const id = req.params.id;
    if (!store || !isValidRecordId(id)) {
      res.status(400).json({ error: 'Invalid store or record id' });
      return;
    }
    try {
      const record = await storageController.getRaw(store, id);
      if (!record) {
        res.status(404).json({ record: null });
        return;
      }
      res.json({ record });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Get error' });
    }
  });

  router.put('/:store', limitWrites, async (req: Request, res: Response) => {
    const store = parseStoreName(req.params.store);
    if (!store) {
      res.status(400).json({ error: 'Invalid store name' });
      return;
    }
    if (SERVER_ONLY_STORES.includes(store)) {
      res.status(403).json({ error: `Only the server writes to ${store}` });
      return;
    }
    const body = req.body as Partial<StorageRecordBase> | undefined;
    if (!body || typeof body !== 'object' || !isValidRecordId(body.id)) {
      res.status(400).json({ error: 'Record must include a valid alphanumeric id' });
      return;
    }
    try {
      const saved = await storageController.putRaw(store, body as StorageRecordBase);
      res.json({ record: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Put error' });
    }
  });

  router.delete('/:store/:id', adminOnly, async (req: Request, res: Response) => {
    const store = parseStoreName(req.params.store);
    const id = req.params.id;
    if (!store || !isValidRecordId(id)) {
      res.status(400).json({ error: 'Invalid store or record id' });
      return;
    }
    try {
      const deleted = await storageController.deleteRaw(store, id);
      res.json({ deleted });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Delete error' });
    }
  });

  router.delete('/:store', adminOnly, async (req: Request, res: Response) => {
    const store = parseStoreName(req.params.store);
    if (!store) {
      res.status(400).json({ error: 'Invalid store name' });
      return;
    }
    try {
      await storageController.clearStore(store);
      res.json({ cleared: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Clear error' });
    }
  });

  return router;
}

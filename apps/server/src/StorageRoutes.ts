import express, { Request, Response, Router } from 'express';
import {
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

export function createStorageRouter(storageController: StorageController): Router {
  const router = express.Router();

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

  router.put('/:store', async (req: Request, res: Response) => {
    const store = parseStoreName(req.params.store);
    if (!store) {
      res.status(400).json({ error: 'Invalid store name' });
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

  router.delete('/:store/:id', async (req: Request, res: Response) => {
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

  router.delete('/:store', async (req: Request, res: Response) => {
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

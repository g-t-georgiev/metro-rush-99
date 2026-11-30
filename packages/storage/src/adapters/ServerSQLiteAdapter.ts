import { IDatabaseAdapter, STORAGE_STORES, StorageDriverType, StorageRecordBase, StorageStoreName } from '../types';

interface SQLiteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

interface SQLiteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SQLiteStatement;
  close(): void;
}

function assertValidStore(store: StorageStoreName): void {
  if (!STORAGE_STORES.includes(store)) {
    throw new Error(`Invalid storage store: ${store}`);
  }
}

export class ServerSQLiteAdapter implements IDatabaseAdapter {
  public readonly driver: StorageDriverType = 'sqlite';
  public readonly label = 'SQLite Server DB';

  private readonly dbPath: string;
  private db: SQLiteDatabaseLike | null = null;
  private fallbackTables: Map<StorageStoreName, Map<string, string>> | null = null;

  constructor(dbPath = './data/metro_rush.sqlite') {
    this.dbPath = dbPath;
  }

  public isConnected(): boolean {
    return this.db !== null || this.fallbackTables !== null;
  }

  public async connect(): Promise<void> {
    if (this.isConnected()) return;

    let resolvedPath = this.dbPath;
    if (resolvedPath !== ':memory:') {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const os = await import('node:os');
      try {
        const dir = path.dirname(path.resolve(resolvedPath));
        fs.mkdirSync(dir, { recursive: true });
      } catch {
        resolvedPath = path.join(os.tmpdir(), 'metro_rush.sqlite');
      }
    }

    // 1. Try Bun native SQLite (`bun:sqlite`)
    if (typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined') {
      try {
        const bunSqliteMod = 'bun:sqlite';
        const { Database } = (await import(/* @vite-ignore */ bunSqliteMod)) as {
          Database: new (path: string) => SQLiteDatabaseLike;
        };
        const db = new Database(resolvedPath);
        this.initSchema(db);
        this.db = db;
        return;
      } catch {
        // Fall through to Node SQLite / fallback
      }
    }

    // 2. Try Node.js built-in SQLite (`node:sqlite` in Node 22.5+)
    try {
      const nodeSqliteMod = 'node:sqlite';
      const { DatabaseSync } = (await import(/* @vite-ignore */ nodeSqliteMod)) as {
        DatabaseSync: new (path: string) => SQLiteDatabaseLike;
      };
      const db = new DatabaseSync(resolvedPath);
      this.initSchema(db);
      this.db = db;
      return;
    } catch {
      // 3. Safe in-memory fallback
      this.fallbackTables = new Map();
      for (const s of STORAGE_STORES) {
        this.fallbackTables.set(s, new Map());
      }
    }
  }

  private initSchema(db: SQLiteDatabaseLike): void {
    db.exec('PRAGMA journal_mode = WAL;');
    for (const store of STORAGE_STORES) {
      db.exec(
        `CREATE TABLE IF NOT EXISTS ${store} (
          id TEXT PRIMARY KEY,
          updated_at INTEGER NOT NULL,
          payload TEXT NOT NULL
        );`,
      );
    }
  }

  public async disconnect(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.fallbackTables = null;
  }

  public async ping(): Promise<number> {
    const start = performance.now();
    await this.count('profiles');
    return Math.round((performance.now() - start) * 100) / 100;
  }

  public async get<T extends StorageRecordBase>(store: StorageStoreName, id: string): Promise<T | null> {
    assertValidStore(store);
    if (this.db) {
      const row = this.db
        .prepare(`SELECT payload FROM ${store} WHERE id = ?`)
        .get(id) as { payload: string } | undefined;
      return row ? (JSON.parse(row.payload) as T) : null;
    }
    if (this.fallbackTables) {
      const raw = this.fallbackTables.get(store)?.get(id);
      return raw ? (JSON.parse(raw) as T) : null;
    }
    throw new Error('ServerSQLiteAdapter is not connected');
  }

  public async put<T extends StorageRecordBase>(store: StorageStoreName, record: T): Promise<T> {
    assertValidStore(store);
    const updatedAt = record.updatedAt ?? record.createdAt ?? Date.now();
    const serialized = JSON.stringify(record);

    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO ${store} (id, updated_at, payload)
           VALUES (?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, payload = excluded.payload`,
        )
        .run(record.id, updatedAt, serialized);
      return record;
    }
    if (this.fallbackTables) {
      this.fallbackTables.get(store)?.set(record.id, serialized);
      return record;
    }
    throw new Error('ServerSQLiteAdapter is not connected');
  }

  public async delete(store: StorageStoreName, id: string): Promise<boolean> {
    assertValidStore(store);
    if (this.db) {
      const existing = await this.get(store, id);
      if (!existing) return false;
      this.db.prepare(`DELETE FROM ${store} WHERE id = ?`).run(id);
      return true;
    }
    if (this.fallbackTables) {
      return this.fallbackTables.get(store)?.delete(id) ?? false;
    }
    throw new Error('ServerSQLiteAdapter is not connected');
  }

  public async list<T extends StorageRecordBase>(store: StorageStoreName, limit = 100): Promise<T[]> {
    assertValidStore(store);
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    if (this.db) {
      const rows = this.db
        .prepare(`SELECT payload FROM ${store} ORDER BY updated_at DESC LIMIT ?`)
        .all(safeLimit) as Array<{ payload: string }>;
      return rows.map((r) => JSON.parse(r.payload) as T);
    }
    if (this.fallbackTables) {
      const all = Array.from(this.fallbackTables.get(store)?.values() ?? []);
      return all.slice(0, safeLimit).map((raw) => JSON.parse(raw) as T);
    }
    throw new Error('ServerSQLiteAdapter is not connected');
  }

  public async count(store: StorageStoreName): Promise<number> {
    assertValidStore(store);
    if (this.db) {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${store}`)
        .get() as { cnt: number };
      return Number(row.cnt ?? 0);
    }
    if (this.fallbackTables) {
      return this.fallbackTables.get(store)?.size ?? 0;
    }
    throw new Error('ServerSQLiteAdapter is not connected');
  }

  public async clear(store: StorageStoreName): Promise<void> {
    assertValidStore(store);
    if (this.db) {
      this.db.prepare(`DELETE FROM ${store}`).run();
      return;
    }
    if (this.fallbackTables) {
      this.fallbackTables.get(store)?.clear();
      return;
    }
    throw new Error('ServerSQLiteAdapter is not connected');
  }
}

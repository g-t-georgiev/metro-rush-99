import { IDatabaseAdapter, STORAGE_STORES, StorageDriverType, StorageRecordBase, StorageStoreName } from '../types';

export class IndexedDBAdapter implements IDatabaseAdapter {
  public readonly driver: StorageDriverType = 'indexeddb';
  public readonly label = 'Browser IndexedDB';

  private readonly dbName: string;
  private readonly dbVersion: number;
  private db: IDBDatabase | null = null;

  constructor(dbName = 'metro_rush_99_db', dbVersion = 1) {
    this.dbName = dbName;
    this.dbVersion = dbVersion;
  }

  public isConnected(): boolean {
    return this.db !== null;
  }

  public async connect(): Promise<void> {
    if (this.db) return;
    if (typeof indexedDB === 'undefined') {
      throw new Error('IndexedDB is unavailable in this environment');
    }

    this.db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.dbVersion);

      request.onupgradeneeded = () => {
        const db = request.result;
        for (const storeName of STORAGE_STORES) {
          if (!db.objectStoreNames.contains(storeName)) {
            const os = db.createObjectStore(storeName, { keyPath: 'id' });
            os.createIndex('updatedAt', 'updatedAt', { unique: false });
          }
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
    });
  }

  public async disconnect(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  public async ping(): Promise<number> {
    const start = performance.now();
    await this.count('profiles');
    return Math.round((performance.now() - start) * 100) / 100;
  }

  private getDb(): IDBDatabase {
    if (!this.db) throw new Error('IndexedDBAdapter is not connected');
    return this.db;
  }

  public async get<T extends StorageRecordBase>(store: StorageStoreName, id: string): Promise<T | null> {
    const db = this.getDb();
    return new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(id);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB get failed'));
    });
  }

  public async put<T extends StorageRecordBase>(store: StorageStoreName, record: T): Promise<T> {
    const db = this.getDb();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      const req = tx.objectStore(store).put(record);
      req.onsuccess = () => resolve(record);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB put failed'));
    });
  }

  public async delete(store: StorageStoreName, id: string): Promise<boolean> {
    const db = this.getDb();
    const existing = await this.get(store, id);
    if (!existing) return false;
    return new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      const req = tx.objectStore(store).delete(id);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB delete failed'));
    });
  }

  public async list<T extends StorageRecordBase>(store: StorageStoreName, limit = 100): Promise<T[]> {
    const db = this.getDb();
    return new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll(undefined, limit);
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB list failed'));
    });
  }

  public async count(store: StorageStoreName): Promise<number> {
    const db = this.getDb();
    return new Promise<number>((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB count failed'));
    });
  }

  public async clear(store: StorageStoreName): Promise<void> {
    const db = this.getDb();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      const req = tx.objectStore(store).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('IndexedDB clear failed'));
    });
  }
}

import { IDatabaseAdapter, STORAGE_STORES, StorageDriverType, StorageRecordBase, StorageStoreName } from '../types';

export class MemoryAdapter implements IDatabaseAdapter {
  public readonly driver: StorageDriverType = 'memory';
  public readonly label = 'In-Memory Store';

  private connected = false;
  private readonly tables = new Map<StorageStoreName, Map<string, StorageRecordBase>>();

  constructor() {
    for (const store of STORAGE_STORES) {
      this.tables.set(store, new Map());
    }
  }

  public async connect(): Promise<void> {
    this.connected = true;
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public async ping(): Promise<number> {
    if (!this.connected) throw new Error('MemoryAdapter is not connected');
    return 0;
  }

  private requireStore(store: StorageStoreName): Map<string, StorageRecordBase> {
    if (!this.connected) throw new Error('MemoryAdapter is not connected');
    const table = this.tables.get(store);
    if (!table) throw new Error(`Unknown store: ${store}`);
    return table;
  }

  public async get<T extends StorageRecordBase>(store: StorageStoreName, id: string): Promise<T | null> {
    const rec = this.requireStore(store).get(id);
    return rec ? (structuredClone(rec) as T) : null;
  }

  public async put<T extends StorageRecordBase>(store: StorageStoreName, record: T): Promise<T> {
    const copy = structuredClone(record);
    this.requireStore(store).set(record.id, copy);
    return structuredClone(copy) as T;
  }

  public async delete(store: StorageStoreName, id: string): Promise<boolean> {
    return this.requireStore(store).delete(id);
  }

  public async list<T extends StorageRecordBase>(store: StorageStoreName, limit = 100): Promise<T[]> {
    const rows = Array.from(this.requireStore(store).values());
    return rows.slice(0, limit).map((r) => structuredClone(r) as T);
  }

  public async count(store: StorageStoreName): Promise<number> {
    return this.requireStore(store).size;
  }

  public async clear(store: StorageStoreName): Promise<void> {
    this.requireStore(store).clear();
  }
}

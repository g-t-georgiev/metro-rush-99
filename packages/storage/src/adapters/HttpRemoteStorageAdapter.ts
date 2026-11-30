import { IDatabaseAdapter, StorageDriverType, StorageRecordBase, StorageStoreName } from '../types';

export class HttpRemoteStorageAdapter implements IDatabaseAdapter {
  public readonly driver: StorageDriverType = 'remote-http';
  public readonly label = 'Backend SQLite API';

  private readonly baseUrl: string;
  private connected = false;

  constructor(baseUrl = '/api/storage') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public async connect(): Promise<void> {
    const res = await fetch(`${this.baseUrl}/health`, { method: 'GET' });
    if (!res.ok) {
      throw new Error(`Remote storage health check failed (${res.status})`);
    }
    this.connected = true;
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
  }

  public async ping(): Promise<number> {
    const start = performance.now();
    const res = await fetch(`${this.baseUrl}/health`);
    if (!res.ok) throw new Error(`Remote storage ping failed (${res.status})`);
    return Math.round((performance.now() - start) * 100) / 100;
  }

  public async get<T extends StorageRecordBase>(store: StorageStoreName, id: string): Promise<T | null> {
    const res = await fetch(`${this.baseUrl}/${encodeURIComponent(store)}/${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Remote get failed (${res.status})`);
    const body = (await res.json()) as { record: T | null };
    return body.record;
  }

  public async put<T extends StorageRecordBase>(store: StorageStoreName, record: T): Promise<T> {
    const res = await fetch(`${this.baseUrl}/${encodeURIComponent(store)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
    });
    if (!res.ok) throw new Error(`Remote put failed (${res.status})`);
    const body = (await res.json()) as { record: T };
    return body.record;
  }

  public async delete(store: StorageStoreName, id: string): Promise<boolean> {
    const res = await fetch(`${this.baseUrl}/${encodeURIComponent(store)}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(`Remote delete failed (${res.status})`);
    const body = (await res.json()) as { deleted: boolean };
    return body.deleted;
  }

  public async list<T extends StorageRecordBase>(store: StorageStoreName, limit = 100): Promise<T[]> {
    const res = await fetch(`${this.baseUrl}/${encodeURIComponent(store)}?limit=${limit}`);
    if (!res.ok) throw new Error(`Remote list failed (${res.status})`);
    const body = (await res.json()) as { records: T[] };
    return body.records;
  }

  public async count(store: StorageStoreName): Promise<number> {
    const res = await fetch(`${this.baseUrl}/${encodeURIComponent(store)}/count`);
    if (!res.ok) throw new Error(`Remote count failed (${res.status})`);
    const body = (await res.json()) as { count: number };
    return body.count;
  }

  public async clear(store: StorageStoreName): Promise<void> {
    const res = await fetch(`${this.baseUrl}/${encodeURIComponent(store)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(`Remote clear failed (${res.status})`);
  }
}

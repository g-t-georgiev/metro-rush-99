export const STORAGE_STORES = ['profiles', 'runs', 'peers', 'replays'] as const;
export type StorageStoreName = (typeof STORAGE_STORES)[number];

export type StorageDriverType = 'indexeddb' | 'remote-http' | 'sqlite' | 'memory';
export type StorageConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface StorageRecordBase {
  id: string;
  updatedAt?: number;
  createdAt?: number;
}

export interface StorageHealthMetrics {
  driver: StorageDriverType;
  label: string;
  state: StorageConnectionState;
  latencyMs: number;
  recordCounts: Record<StorageStoreName, number>;
  lastOperationAt: number | null;
  errorMessage: string | null;
}

export interface IDatabaseAdapter {
  readonly driver: StorageDriverType;
  readonly label: string;

  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  ping(): Promise<number>;

  get<T extends StorageRecordBase>(store: StorageStoreName, id: string): Promise<T | null>;
  put<T extends StorageRecordBase>(store: StorageStoreName, record: T): Promise<T>;
  delete(store: StorageStoreName, id: string): Promise<boolean>;
  list<T extends StorageRecordBase>(store: StorageStoreName, limit?: number): Promise<T[]>;
  count(store: StorageStoreName): Promise<number>;
  clear(store: StorageStoreName): Promise<void>;
}

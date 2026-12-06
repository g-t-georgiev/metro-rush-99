import {
  GhostRecordDTO,
  LEADERBOARD_SIZE,
  LeaderboardEntryDTO,
  PlayerProfileDTO,
  RaceRecordDTO,
  RunRecordDTO,
} from '@metro/shared';
import {
  IDatabaseAdapter,
  STORAGE_STORES,
  StorageConnectionState,
  StorageDriverType,
  StorageHealthMetrics,
  StorageRecordBase,
  StorageStoreName,
} from './types';

export type StorageListener = (health: StorageHealthMetrics) => void;

/**
 * OOP StorageController managing database adapter connections, automatic failover,
 * health telemetry, and typed domain repositories.
 */
export class StorageController {
  private readonly adapters = new Map<StorageDriverType, IDatabaseAdapter>();
  private activeAdapter: IDatabaseAdapter | null = null;
  private state: StorageConnectionState = 'disconnected';
  private latencyMs = 0;
  private lastOperationAt: number | null = null;
  private errorMessage: string | null = null;
  private readonly listeners = new Set<StorageListener>();
  private recordCounts: Record<StorageStoreName, number> = {
    profiles: 0,
    runs: 0,
    peers: 0,
    replays: 0,
    races: 0,
    leaderboard: 0,
    ghosts: 0,
  };

  public registerAdapter(adapter: IDatabaseAdapter): this {
    this.adapters.set(adapter.driver, adapter);
    return this;
  }

  public getRegisteredDrivers(): Array<{ driver: StorageDriverType; label: string }> {
    return Array.from(this.adapters.values()).map((a) => ({
      driver: a.driver,
      label: a.label,
    }));
  }

  public subscribe(listener: StorageListener): () => void {
    this.listeners.add(listener);
    listener(this.getHealth());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getHealth(): StorageHealthMetrics {
    return {
      driver: this.activeAdapter?.driver ?? 'memory',
      label: this.activeAdapter?.label ?? 'Disconnected',
      state: this.state,
      latencyMs: this.latencyMs,
      recordCounts: { ...this.recordCounts },
      lastOperationAt: this.lastOperationAt,
      errorMessage: this.errorMessage,
    };
  }

  private emit(): void {
    const snapshot = this.getHealth();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  public async connect(
    preferredDriver: StorageDriverType,
    fallbackOrder: readonly StorageDriverType[] = ['indexeddb', 'memory'],
  ): Promise<StorageDriverType> {
    const candidates = [preferredDriver, ...fallbackOrder.filter((d) => d !== preferredDriver)];
    let lastErr: unknown = null;

    for (const driver of candidates) {
      const adapter = this.adapters.get(driver);
      if (!adapter) continue;

      try {
        if (this.activeAdapter && this.activeAdapter !== adapter && this.activeAdapter.isConnected()) {
          await this.activeAdapter.disconnect();
        }

        this.activeAdapter = adapter;
        this.state = 'connecting';
        this.errorMessage = null;
        this.emit();

        await adapter.connect();
        this.latencyMs = await adapter.ping();
        this.state = 'connected';
        this.lastOperationAt = Date.now();
        await this.refreshCounts();
        this.emit();
        return driver;
      } catch (err) {
        lastErr = err;
        this.errorMessage = err instanceof Error ? err.message : String(err);
      }
    }

    this.state = 'error';
    this.emit();
    throw lastErr instanceof Error ? lastErr : new Error('No storage adapter could connect');
  }

  public async switchAdapter(driver: StorageDriverType): Promise<StorageDriverType> {
    return this.connect(driver, ['memory']);
  }

  public async disconnect(): Promise<void> {
    if (this.activeAdapter && this.activeAdapter.isConnected()) {
      await this.activeAdapter.disconnect();
    }
    this.state = 'disconnected';
    this.emit();
  }

  public async refreshCounts(): Promise<Record<StorageStoreName, number>> {
    const adapter = this.requireConnectedAdapter();
    const counts: Record<StorageStoreName, number> = {
      profiles: 0,
      runs: 0,
      peers: 0,
      replays: 0,
      races: 0,
      leaderboard: 0,
      ghosts: 0,
    };
    for (const store of STORAGE_STORES) {
      counts[store] = await adapter.count(store);
    }
    this.recordCounts = counts;
    return counts;
  }

  private requireConnectedAdapter(): IDatabaseAdapter {
    if (!this.activeAdapter || !this.activeAdapter.isConnected()) {
      throw new Error('StorageController has no active connected adapter');
    }
    return this.activeAdapter;
  }

  private async runOp<T>(fn: (adapter: IDatabaseAdapter) => Promise<T>): Promise<T> {
    const adapter = this.requireConnectedAdapter();
    const t0 = performance.now();
    try {
      const result = await fn(adapter);
      this.latencyMs = Math.round((performance.now() - t0) * 100) / 100;
      this.lastOperationAt = Date.now();
      this.errorMessage = null;
      await this.refreshCounts();
      this.emit();
      return result;
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.emit();
      throw err;
    }
  }

  public getRaw<T extends StorageRecordBase>(store: StorageStoreName, id: string): Promise<T | null> {
    return this.runOp((a) => a.get<T>(store, id));
  }

  public putRaw<T extends StorageRecordBase>(store: StorageStoreName, record: T): Promise<T> {
    return this.runOp((a) => a.put<T>(store, record));
  }

  public deleteRaw(store: StorageStoreName, id: string): Promise<boolean> {
    return this.runOp((a) => a.delete(store, id));
  }

  public listRaw<T extends StorageRecordBase>(store: StorageStoreName, limit = 100): Promise<T[]> {
    return this.runOp((a) => a.list<T>(store, limit));
  }

  public clearStore(store: StorageStoreName): Promise<void> {
    return this.runOp((a) => a.clear(store));
  }

  // Domain Repository Methods
  public async saveProfile(profile: PlayerProfileDTO): Promise<PlayerProfileDTO> {
    return this.putRaw('profiles', { ...profile, updatedAt: Date.now() });
  }

  public async getProfile(id = 'local-driver'): Promise<PlayerProfileDTO | null> {
    return this.getRaw<PlayerProfileDTO>('profiles', id);
  }

  public async saveRunRecord(run: RunRecordDTO): Promise<RunRecordDTO> {
    return this.putRaw('runs', { ...run, updatedAt: run.createdAt });
  }

  /** A race the server refereed (`RealtimeHub` → `onRaceFinished`). */
  public async saveRaceRecord(race: RaceRecordDTO): Promise<RaceRecordDTO> {
    return this.putRaw('races', { ...race, updatedAt: race.finishedAt });
  }

  /** Most recent races first. */
  public async listRaces(limit = 20): Promise<RaceRecordDTO[]> {
    const races = await this.listRaw<RaceRecordDTO>('races', 200);
    return races.sort((a, b) => b.finishedAt - a.finishedAt).slice(0, limit);
  }

  /** A mission's fastest checked time trials, fastest first. */
  public async listLeaderboard(levelId: string, missionId: string, limit = LEADERBOARD_SIZE): Promise<LeaderboardEntryDTO[]> {
    const rows = await this.listRaw<LeaderboardEntryDTO>('leaderboard', 10_000);
    return rows
      .filter((r) => r.levelId === levelId && r.missionId === missionId)
      .sort((a, b) => a.timeMs - b.timeMs || a.createdAt - b.createdAt)
      .slice(0, limit);
  }

  public getLeaderboardEntry(id: string): Promise<LeaderboardEntryDTO | null> {
    return this.getRaw<LeaderboardEntryDTO>('leaderboard', id);
  }

  /** A driver's best time on a mission and its ghost, saved together. */
  public async saveTimeTrial(entry: LeaderboardEntryDTO, ghost: GhostRecordDTO): Promise<void> {
    await this.putRaw('ghosts', { ...ghost, updatedAt: ghost.createdAt });
    await this.putRaw('leaderboard', { ...entry, updatedAt: entry.createdAt });
  }

  public getGhost(id: string): Promise<GhostRecordDTO | null> {
    return this.getRaw<GhostRecordDTO>('ghosts', id);
  }

  public async listTopRuns(limit = 15): Promise<RunRecordDTO[]> {
    const runs = await this.listRaw<RunRecordDTO>('runs', 100);
    return runs
      .sort((a, b) => b.propsSmashed - a.propsSmashed || b.topSpeedKmh - a.topSpeedKmh)
      .slice(0, limit);
  }
}

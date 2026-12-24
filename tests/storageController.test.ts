import { describe, expect, test } from 'bun:test';
import { MemoryAdapter, StorageController, type StorageRecordBase, type StorageStoreName } from '@metro/storage';

const pause = () => new Promise<void>((r) => setTimeout(r, 1));

/** A store whose every step takes a moment, as a browser database's do, and which fails once closed. */
class SlowAdapter extends MemoryAdapter {
  public override async connect(): Promise<void> {
    await pause();
    await super.connect();
  }
  public override async count(store: StorageStoreName): Promise<number> {
    await pause();
    return super.count(store);
  }
  public override async put<T extends StorageRecordBase>(store: StorageStoreName, record: T): Promise<T> {
    await pause();
    return super.put(store, record);
  }
}

const profile = { id: 'p', callsign: 'Kestrel-01', preferredColor: [1, 0, 0] as [number, number, number], totalPropsSmashed: 0, bestSpeedKmh: 0, updatedAt: 0 };

describe('closing the storage', () => {
  test('a save under way is finished first, record counts included', async () => {
    const adapter = new SlowAdapter();
    const storage = new StorageController().registerAdapter(adapter);
    await storage.connect('memory', []);
    const save = storage.saveProfile(profile);
    const closed = storage.disconnect();
    await expect(storage.getProfile('p')).rejects.toThrow('no active connected adapter');
    expect((await save).id).toBe('p');
    await closed;
    expect(adapter.isConnected()).toBe(false);
    expect(storage.getHealth()).toMatchObject({ state: 'disconnected', errorMessage: null, recordCounts: { profiles: 1 } });
  });

  test('closing while it still connects leaves nothing open', async () => {
    const adapter = new SlowAdapter();
    const storage = new StorageController().registerAdapter(adapter);
    const connected = storage.connect('memory', []);
    await storage.disconnect();
    expect(await connected).toBe('memory');
    expect(adapter.isConnected()).toBe(false);
    expect(storage.getHealth().state).toBe('disconnected');
  });

  test('it can be opened again', async () => {
    const storage = new StorageController().registerAdapter(new SlowAdapter());
    await storage.connect('memory', []);
    await storage.disconnect();
    await storage.connect('memory', []);
    expect((await storage.saveProfile(profile)).callsign).toBe('Kestrel-01');
  });
});

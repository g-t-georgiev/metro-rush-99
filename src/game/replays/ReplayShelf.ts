import { REPLAY_RULES } from '@metro/sim/game/content/replayRules';
import { packReplay, type Replay, unpackReplay } from './replayFile';

/** What the list shows of a kept replay. */
export interface KeptReplay {
  id: string;
  title: string;
  levelId: string;
  /** ms since 1970. */
  drivenAt: number;
  keptAt: number;
  durationSec: number;
  bytes: number;
}

/** Where they are kept; IndexedDB in the browser, a map in tests. The files are only read when one is opened. */
export interface ReplayStorage {
  list(): Promise<KeptReplay[]>;
  file(id: string): Promise<Uint8Array | undefined>;
  /** Without a file, only what the list shows changes. */
  put(entry: KeptReplay, file?: Uint8Array): Promise<void>;
  delete(id: string): Promise<void>;
}

export type KeepResult = 'kept' | 'full' | 'failed';

/** A title as it is kept: one line, not too long, never empty. */
export function cleanTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim().slice(0, REPLAY_RULES.titleLength).trim() || 'Replay';
}

/** The replays kept on this device. */
export class ReplayShelf {
  private entries: KeptReplay[] | null = null;
  /** Which kept one a replay in memory is. */
  private readonly ids = new WeakMap<Replay, string>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;

  constructor(private readonly storage: ReplayStorage | null) {}

  /** Newest first; null until `load` has looked. */
  public list(): readonly KeptReplay[] | null {
    return this.entries;
  }

  public async load(): Promise<void> {
    try {
      this.set((await this.storage?.list()) ?? []);
    } catch {
      this.set([]);
    }
  }

  public isKept(replay: Replay): boolean {
    const id = this.ids.get(replay);
    return id !== undefined && (this.entries ?? []).some((e) => e.id === id);
  }

  public async keep(replay: Replay): Promise<KeepResult> {
    if (this.isKept(replay)) return 'kept';
    if (!this.storage) return 'failed';
    try {
      // Another tab may have kept some meanwhile.
      const entries = await this.storage.list();
      if (entries.length >= REPLAY_RULES.kept) {
        this.set(entries);
        return 'full';
      }
      const file = await packReplay(replay);
      const { title, levelId, drivenAt } = replay.info;
      const entry = { id: crypto.randomUUID(), title: cleanTitle(title), levelId, drivenAt, keptAt: Date.now(), durationSec: replay.recording.durationSec, bytes: file.length };
      await this.storage.put(entry, file);
      this.ids.set(replay, entry.id);
      this.set([...entries, entry]);
      return 'kept';
    } catch {
      return 'failed';
    }
  }

  /** Reads one from the device; null if it is gone or no longer readable. */
  public async open(id: string): Promise<Replay | null> {
    try {
      const file = await this.storage?.file(id);
      if (!file) return null;
      const replay = await unpackReplay(file);
      const entry = this.entries?.find((e) => e.id === id);
      const named = entry ? { ...replay, info: { ...replay.info, title: entry.title } } : replay;
      this.ids.set(named, id);
      return named;
    } catch {
      return null;
    }
  }

  public async rename(id: string, title: string): Promise<void> {
    const entry = this.entries?.find((e) => e.id === id);
    if (!entry) return;
    const next = { ...entry, title: cleanTitle(title) };
    this.set(this.entries!.map((e) => (e.id === id ? next : e)));
    await this.storage?.put(next).catch(() => undefined);
  }

  public async remove(id: string): Promise<void> {
    await this.storage?.delete(id).catch(() => undefined);
    this.set((this.entries ?? []).filter((e) => e.id !== id));
  }

  /** Changes with the list (for useSyncExternalStore). */
  public getRevision(): number {
    return this.revision;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private set(entries: readonly KeptReplay[]): void {
    this.entries = [...entries].sort((a, b) => b.keptAt - a.keptAt);
    this.revision++;
    for (const fn of this.listeners) fn();
  }
}

const DB_NAME = 'metro_rush_99_replays';
const ENTRIES = 'entries';
const FILES = 'files';

/** Kept replays in an IndexedDB database of their own: what the list shows apart from the files. */
export class IndexedDbReplayStorage implements ReplayStorage {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(ENTRIES, { keyPath: 'id' });
        req.result.createObjectStore(FILES);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
    }).catch((err: unknown) => {
      this.db = null;
      throw err;
    });
    return this.db;
  }

  /** Done only once the whole transaction is on the disk: a full one fails there. */
  private async run<T>(mode: IDBTransactionMode, fn: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([ENTRIES, FILES], mode);
      const req = fn(tx);
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('IndexedDB request failed'));
    });
  }

  public async list(): Promise<KeptReplay[]> {
    return (await this.run('readonly', (tx) => tx.objectStore(ENTRIES).getAll() as IDBRequest<KeptReplay[]>)) ?? [];
  }

  public file(id: string): Promise<Uint8Array | undefined> {
    return this.run('readonly', (tx) => tx.objectStore(FILES).get(id) as IDBRequest<Uint8Array | undefined>);
  }

  public async put(entry: KeptReplay, file?: Uint8Array): Promise<void> {
    await this.run('readwrite', (tx) => {
      tx.objectStore(ENTRIES).put(entry);
      if (file) tx.objectStore(FILES).put(file, entry.id);
    });
  }

  public async delete(id: string): Promise<void> {
    await this.run('readwrite', (tx) => {
      tx.objectStore(ENTRIES).delete(id);
      tx.objectStore(FILES).delete(id);
    });
  }
}

/** The game's one shelf. */
export const replayShelf = new ReplayShelf(typeof indexedDB === 'undefined' ? null : new IndexedDbReplayStorage());

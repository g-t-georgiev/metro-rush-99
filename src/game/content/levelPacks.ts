import { checkLevelPack, ContentCatalog, ContentFormat, Level, LevelPackInfo, levelVersion } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { BACKEND_ENABLED } from '../../config/runtime';

/**
 * Downloaded cities (roadmap 6.4). The game server lists every level it can
 * send (`GET /api/levels`); the player downloads one from the World tab, or
 * the game does so itself when a room plays a city this device lacks. A
 * downloaded level is checked like bundled content, kept in IndexedDB
 * (`metro_rush_99_packs`) and added to `GAME_CONTENT` at every start, before
 * the first world is built, so it plays offline like a bundled city. A
 * bundled city the server has a newer layout of can be updated the same
 * way, and removing the update brings the bundled one back.
 */

/** A level as kept on the device. */
export interface StoredPack {
  id: string;
  version: string;
  level: unknown;
  installedAt: number;
}

/** Where downloaded levels are kept; IndexedDB in the browser, a map in tests. */
export interface PackStorage {
  all(): Promise<StoredPack[]>;
  put(pack: StoredPack): Promise<void>;
  delete(id: string): Promise<void>;
}

export type PackState =
  /** On this device, same as the server's. */
  | 'current'
  /** The server has a newer layout than this device. */
  | 'update'
  /** Only on the server. */
  | 'available'
  /** Downloaded earlier; the server no longer lists it (or there is no server). */
  | 'kept';

export interface PackEntry {
  id: string;
  name: string;
  state: PackState;
  /** Downloaded (not only bundled): can be removed. */
  downloaded: boolean;
  bundled: boolean;
  bytes: number | null;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class LevelPackService {
  /** The levels the app shipped with, so a removed update can put them back. */
  private readonly bundled = new Map<string, Level>();
  private readonly downloaded = new Map<string, Level>();
  private server: LevelPackInfo[] | null = null;
  private serverError: string | null = null;
  private busy = new Set<string>();
  private revision = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly storage: PackStorage | null,
    private readonly backend: boolean,
    private readonly catalog: ContentCatalog = GAME_CONTENT,
    private readonly http: Fetch = (input, init) => fetch(input, init),
  ) {
    for (const level of catalog.all(ContentFormat.Level)) this.bundled.set(level.id, level);
  }

  /** Adds every kept level to the catalog. Call once at start-up, before the first world. */
  public async loadInstalled(): Promise<void> {
    if (!this.storage) return;
    let packs: StoredPack[];
    try {
      packs = await this.storage.all();
    } catch {
      return; // no IndexedDB (private mode): bundled cities only
    }
    for (const pack of packs) {
      const checked = checkLevelPack(pack.level, `pack:${pack.id}`, this.catalog);
      if (!checked.ok) {
        // Kept by an older app whose content it no longer fits: drop it rather than break the city list.
        console.warn(`[packs] dropped ${pack.id}: ${checked.errors.join('; ')}`);
        await this.storage.delete(pack.id).catch(() => undefined);
        continue;
      }
      this.downloaded.set(checked.level.id, checked.level);
      this.catalog.add(ContentFormat.Level, checked.level.id, checked.level, `pack:${checked.level.id}`);
    }
    this.emit();
  }

  /** Asks the server what it has. Without a backend (static builds) there is nothing to ask. */
  public async refresh(): Promise<void> {
    if (!this.backend) return;
    try {
      const res = await this.http('/api/levels');
      if (!res.ok) throw new Error(`Server said ${res.status}`);
      const body = (await res.json()) as { levels?: LevelPackInfo[] };
      this.server = Array.isArray(body.levels) ? body.levels : [];
      this.serverError = null;
    } catch (err) {
      this.serverError = navigator.onLine === false ? 'Offline' : err instanceof Error ? err.message : 'The server could not be reached';
    }
    this.emit();
  }

  /** Every city the server or this device has, with what can be done about it. */
  public entries(): PackEntry[] {
    const out = new Map<string, PackEntry>();
    for (const info of this.server ?? []) {
      const local = this.catalog.get(ContentFormat.Level, info.id);
      let state: PackState = 'available';
      if (local) state = levelVersion(local) === info.version || (local.revision ?? 1) > info.revision ? 'current' : 'update';
      out.set(info.id, { id: info.id, name: info.name, state, downloaded: this.downloaded.has(info.id), bundled: this.bundled.has(info.id), bytes: info.bytes });
    }
    for (const level of this.downloaded.values()) {
      if (!out.has(level.id)) out.set(level.id, { id: level.id, name: level.name, state: 'kept', downloaded: true, bundled: this.bundled.has(level.id), bytes: null });
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  public get error(): string | null {
    return this.serverError;
  }

  public isBusy(id: string): boolean {
    return this.busy.has(id);
  }

  /** Downloads a level (or its newer layout), checks it, keeps it and adds it to the catalog. */
  public async install(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.backend) return { ok: false, error: 'No game server to download from' };
    this.busy.add(id);
    this.emit();
    try {
      const res = await this.http(`/api/levels/${encodeURIComponent(id)}`);
      if (!res.ok) return { ok: false, error: `Server said ${res.status}` };
      const body = (await res.json()) as { level?: unknown };
      const checked = checkLevelPack(body.level, `pack:${id}`, this.catalog);
      if (!checked.ok) return { ok: false, error: checked.errors[0] ?? 'Invalid level' };
      if (checked.level.id !== id) return { ok: false, error: `Asked for ${id}, got ${checked.level.id}` };
      await this.storage?.put({ id, version: checked.version, level: checked.level, installedAt: Date.now() });
      this.downloaded.set(id, checked.level);
      this.catalog.add(ContentFormat.Level, id, checked.level, `pack:${id}`);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Download failed' };
    } finally {
      this.busy.delete(id);
      this.emit();
    }
  }

  /** Forgets a download: a bundled city goes back to its bundled layout, any other leaves the list. */
  public async remove(id: string): Promise<void> {
    if (!this.downloaded.has(id)) return;
    await this.storage?.delete(id);
    this.downloaded.delete(id);
    const original = this.bundled.get(id);
    if (original) this.catalog.add(ContentFormat.Level, id, original);
    else this.catalog.remove(ContentFormat.Level, id);
    this.emit();
  }

  /** The level is here, or could be downloaded now (a room plays a city this device lacks). */
  public async ensureLevel(id: string): Promise<boolean> {
    if (this.catalog.get(ContentFormat.Level, id)) return true;
    return (await this.install(id)).ok;
  }

  /** Changes whenever the list, a download or the catalog's levels change (for useSyncExternalStore). */
  public getRevision(): number {
    return this.revision;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    this.revision++;
    for (const fn of this.listeners) fn();
  }
}

const DB_NAME = 'metro_rush_99_packs';
const STORE = 'levels';

/** Downloaded levels in their own IndexedDB database. */
export class IndexedDbPackStorage implements PackStorage {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
    });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
    });
  }

  public all(): Promise<StoredPack[]> {
    return this.run('readonly', (s) => s.getAll() as IDBRequest<StoredPack[]>);
  }

  public async put(pack: StoredPack): Promise<void> {
    await this.run('readwrite', (s) => s.put(pack));
  }

  public async delete(id: string): Promise<void> {
    await this.run('readwrite', (s) => s.delete(id));
  }
}

function browserPackStorage(): PackStorage | null {
  return typeof indexedDB === 'undefined' ? null : new IndexedDbPackStorage();
}

/** The game's one pack service. */
export const levelPacks = new LevelPackService(browserPackStorage(), BACKEND_ENABLED);

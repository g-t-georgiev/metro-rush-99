import { ContentCatalog, ContentFile, ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { applyPlaytest, PLAYTEST_STORAGE_KEY, PlaytestLevel, readPlaytest } from './content/playtest';
import { GameHost } from './GameHost';
import { CitySelection, CityPreference, defaultCity } from './services/CityPreference';
import type { KeyValueStore } from './services/ProgressionService';

export interface PlaytestStatus {
  /** The level being play-tested; null when the editor's level could not be loaded. */
  levelName: string | null;
  errors: string[];
  /** How many times the editor's changes were loaded after the first. */
  reloads: number;
}

/** Keeps the chosen city in memory, so a play-test never changes the player's saved level. */
class MemoryStore implements KeyValueStore {
  private readonly values = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

/**
 * A game session opened from the level editor (`?playtest`): it drives the
 * editor's level and reloads it, keeping the run, each time the editor
 * writes a new version.
 */
export class PlaytestSession {
  public readonly host: GameHost;
  private status: PlaytestStatus = { levelName: null, errors: [], reloads: 0 };
  private readonly listeners = new Set<() => void>();
  private lastSavedAt = -1;

  constructor(
    private readonly store: KeyValueStore | null,
    private readonly files: readonly ContentFile[] = CONTENT_FILES,
    private readonly catalog: ContentCatalog = GAME_CONTENT,
    createHost: (preference: CityPreference) => GameHost = (preference) => new GameHost(undefined, preference),
  ) {
    const entry = readPlaytest(store);
    const city = entry ? this.load(entry) : null;
    if (!entry) this.status = { ...this.status, errors: ['No level from the editor. Press Play-test in the editor.'] };
    const preference = new CityPreference(new MemoryStore(), catalog);
    preference.save(city ?? defaultCity(catalog));
    this.host = createHost(preference);
  }

  public getStatus(): PlaytestStatus {
    return this.status;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Picks up a newer level from the editor; call on the window's `storage` event. */
  public refresh(): void {
    const entry = readPlaytest(this.store);
    if (!entry || entry.savedAt === this.lastSavedAt) return;
    const city = this.load(entry);
    if (!city) return;
    const current = this.host.getCity();
    if (city.levelId === current.levelId && city.themeId === current.themeId) this.host.reloadLevel();
    else this.host.selectCity(city);
    this.setStatus({ reloads: this.status.reloads + 1 });
  }

  /** Listens for the editor's writes in this window; returns the unsubscribe. */
  public listen(target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
    const onStorage = (e: StorageEvent) => {
      if (e.key === PLAYTEST_STORAGE_KEY) this.refresh();
    };
    target.addEventListener('storage', onStorage);
    return () => target.removeEventListener('storage', onStorage);
  }

  /** Adds the level to the catalog; the city to drive it in, or null when it is invalid. */
  private load(entry: PlaytestLevel): CitySelection | null {
    this.lastSavedAt = entry.savedAt;
    const result = applyPlaytest(entry, this.files, this.catalog);
    if (!result.ok) {
      this.setStatus({ errors: result.errors });
      return null;
    }
    const { level } = result;
    const themeId = this.catalog.get(ContentFormat.Theme, level.theme) ? level.theme : defaultCity(this.catalog).themeId;
    this.setStatus({ levelName: level.name, errors: [] });
    return { levelId: level.id, themeId };
  }

  private setStatus(patch: Partial<PlaytestStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const l of Array.from(this.listeners)) l();
  }
}

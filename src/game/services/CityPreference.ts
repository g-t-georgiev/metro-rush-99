import { ContentCatalog, ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DEFAULT_LEVEL_ID } from '@metro/sim/game/content/levels';
import type { KeyValueStore } from './ProgressionService';

export const CITY_STORAGE_KEY = 'metro_rush_99_city_v1';

/** Which level to drive and which theme to paint it with. */
export interface CitySelection {
  levelId: string;
  themeId: string;
}

/** A level with its own theme: what a fresh install loads. */
export function defaultCity(catalog: ContentCatalog = GAME_CONTENT): CitySelection {
  const level = catalog.get(ContentFormat.Level, DEFAULT_LEVEL_ID);
  return { levelId: DEFAULT_LEVEL_ID, themeId: level?.theme ?? 'metro-1999' };
}

/** Keeps a selection only if both ids are in the catalog; anything else falls back to the default city. */
export function validCity(value: unknown, catalog: ContentCatalog = GAME_CONTENT): CitySelection {
  const v = value as Partial<CitySelection> | null;
  if (
    v &&
    typeof v.levelId === 'string' &&
    typeof v.themeId === 'string' &&
    catalog.get(ContentFormat.Level, v.levelId) &&
    catalog.get(ContentFormat.Theme, v.themeId)
  ) {
    return { levelId: v.levelId, themeId: v.themeId };
  }
  return defaultCity(catalog);
}

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage disabled (private mode, sandboxed iframe)
  }
}

/** The player's chosen level and theme, remembered between sessions. */
export class CityPreference {
  constructor(
    private readonly store: KeyValueStore | null = browserStore(),
    private readonly catalog: ContentCatalog = GAME_CONTENT,
    /** Off, a city always comes in its own theme: a saved one could not be changed back in the menu. */
    private readonly keepTheme = true,
  ) {}

  public load(): CitySelection {
    try {
      const raw = this.store?.getItem(CITY_STORAGE_KEY);
      const city = validCity(raw ? JSON.parse(raw) : null, this.catalog);
      const own = this.catalog.get(ContentFormat.Level, city.levelId)?.theme;
      return this.keepTheme || !own ? city : { ...city, themeId: own };
    } catch {
      return defaultCity(this.catalog);
    }
  }

  public save(city: CitySelection): void {
    try {
      this.store?.setItem(CITY_STORAGE_KEY, JSON.stringify(validCity(city, this.catalog)));
    } catch {
      // Storage full or disabled: the choice lasts for this session only.
    }
  }
}

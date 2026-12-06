import { ContentCatalog, ContentFormat, StationDefinition } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

/** The radio switched off. */
export const RADIO_OFF = 'off';
/** What a fresh install tunes to. */
export const DEFAULT_STATION_ID = 'krsh-99-1';

/** The radio dial: every station in the catalog, in `order`, then id. */
export function radioStations(catalog: ContentCatalog = GAME_CONTENT): StationDefinition[] {
  return catalog.all(ContentFormat.Station).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/** A station by id; null for `off` or an unknown id. */
export function findStation(id: string, catalog: ContentCatalog = GAME_CONTENT): StationDefinition | null {
  return id === RADIO_OFF ? null : (catalog.get(ContentFormat.Station, id) ?? null);
}

/** The next stop on the dial after `id`: each station in turn, then off, then the first again. */
export function nextStationId(id: string, catalog: ContentCatalog = GAME_CONTENT): string {
  const dial = [...radioStations(catalog).map((s) => s.id), RADIO_OFF];
  const i = dial.indexOf(id);
  return dial[(i + 1) % dial.length];
}

/** "KRSH 99.1", or "Radio off". */
export function stationLabel(id: string, catalog: ContentCatalog = GAME_CONTENT): string {
  const s = findStation(id, catalog);
  return s ? `${s.name} ${s.frequency}` : 'Radio off';
}

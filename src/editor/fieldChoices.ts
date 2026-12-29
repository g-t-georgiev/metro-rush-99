import { ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';

/*
 * What a text field of the population and mission forms can name: a car, a
 * walker, a driver's character or a marker, by the field's dotted path.
 */

type Role = 'traffic' | 'police' | 'rival';

const carsFor = (role: Role): string[] =>
  GAME_CONTENT.all(ContentFormat.Vehicle)
    .filter((v) => v.roles.includes(role))
    .map((v) => v.id)
    .sort();
const ids = (format: typeof ContentFormat.Pedestrian | typeof ContentFormat.RacerCharacter): string[] =>
  GAME_CONTENT.all(format)
    .map((c) => c.id)
    .sort();

const CARS: Readonly<Record<string, string[]>> = { traffic: carsFor('traffic'), police: carsFor('police'), rivals: carsFor('rival'), pedestrians: ids(ContentFormat.Pedestrian) };
const CHARACTERS = ids(ContentFormat.RacerCharacter);

export function populationChoices(path: string): string[] | undefined {
  if (path === 'rivals.character') return CHARACTERS;
  return path.endsWith('.prefab') ? CARS[path.split('.')[0]] : undefined;
}

/** Fields of a mission, its goals included, that name markers. */
const MARKER_FIELDS = new Set(['start', 'checkpoints', 'near', 'stops', 'from', 'to', 'after', 'at', 'pits']);

export function missionChoices(path: string, markerIds: string[]): string[] | undefined {
  const key = path.slice(path.lastIndexOf('.') + 1);
  if (MARKER_FIELDS.has(key)) return markerIds;
  return key === 'prefab' ? CARS.traffic : undefined;
}

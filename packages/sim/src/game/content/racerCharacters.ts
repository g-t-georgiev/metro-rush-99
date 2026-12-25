import { ContentFormat, type DifficultyLevel, type RacerCharacter } from '@metro/content';
import { GAME_CONTENT } from './catalog';

type RacePace = DifficultyLevel['rivals'];

/** Who drives when a level does not say. */
const DEFAULT_CHARACTER = 'steady';

/** Every kind of racing driver (`content/catalog/characters/`). */
export const RACER_CHARACTERS: readonly RacerCharacter[] = GAME_CONTENT.all(ContentFormat.RacerCharacter);

export function racerCharacter(id: string = DEFAULT_CHARACTER): RacerCharacter {
  const character = GAME_CONTENT.get(ContentFormat.RacerCharacter, id);
  if (!character) throw new Error(`No racer character "${id}" in content/catalog/characters/`);
  return character;
}

const paces = new WeakMap<RacerCharacter, WeakMap<RacePace, RacePace>>();

/** How someone of this character races where `pace` is what the difficulty gives. */
export function racePaceOf(character: RacerCharacter, pace: RacePace): RacePace {
  let mine = paces.get(character);
  if (!mine) paces.set(character, (mine = new WeakMap()));
  let own = mine.get(pace);
  if (!own) {
    const { topSpeed, cornering, braking, aggression } = character.race;
    own = { ...pace, topSpeedFactor: pace.topSpeedFactor * topSpeed, cornering: pace.cornering * cornering, braking: pace.braking * braking, aggression: pace.aggression * aggression };
    mine.set(pace, own);
  }
  return own;
}

/** Times their top speed once they are this far through a race (0..1). */
export function paceAt({ race: { startPace, endPace } }: RacerCharacter, done: number): number {
  return startPace + (endPace - startPace) * Math.min(1, Math.max(0, done));
}

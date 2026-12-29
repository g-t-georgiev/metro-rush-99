import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, Positive, Unit } from './common';

const Times = Positive.min(0.7).max(1.4);

/**
 * A kind of racing driver (`content/catalog/characters/<id>.json`). Race rivals
 * name theirs in the level; street racers get one each in turn. The difficulty
 * says how good rivals are, the character how they differ: the first
 * six numbers under `race` are times what the difficulty gives, so keep them
 * balanced round 1; the last three are habits.
 */
export const RacerCharacter = z.strictObject({
  ...header(ContentFormat.RacerCharacter),
  name: z.string().min(1).max(20),
  description: z.string().min(1).max(160),
  race: z
    .strictObject({
      topSpeed: Times.describe('speed on the straights'),
      cornering: Times.describe('grip they trust in a bend; no driver goes over what the tires hold'),
      braking: Times.describe('above 1 they brake earlier for a bend, below 1 later'),
      aggression: Times.describe('how readily they pull out to overtake and close the door'),
      startPace: Times.describe('speed, corners too, at the start of a race'),
      endPace: Times.describe('and at its end; it goes from one to the other on the way'),
      room: Positive.min(0.5).max(1.6).describe('the room they leave another car, behind it and beside it: below 1 they sit on its bumper and squeeze past, above 1 they wait for a clean chance'),
      defends: Unit.describe('how far over they go to close the inside of a bend to someone behind them (0..1); 0 is not at all'),
      slips: Unit.describe('how many bends they get wrong: too late on the brakes, wide, and slow out of it (0..1); more with someone close behind'),
    })
    .describe('in a race, times what the difficulty gives'),
  street: z
    .strictObject({
      aggression: Unit.describe('eagerness to overtake and to take up a challenge'),
      cornering: Unit.describe('pace through corners'),
      topSpeed: Times.describe('times the pace of their car'),
    })
    .describe('as a street racer in free roam'),
});
export type RacerCharacter = z.infer<typeof RacerCharacter>;

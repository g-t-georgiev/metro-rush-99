import { z } from 'zod';
import { ContentFormat, WEATHERS } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

const choices = (most: number) =>
  z
    .array(z.number().int().min(1).max(most))
    .min(1)
    .refine((list) => list.every((n, i) => i === 0 || n > list[i - 1]), 'from the fewest to the most, each once');

/** What the player may choose for a race of their own. The game reads the one with id `default`. */
export const RaceChoices = z.strictObject({
  ...header(ContentFormat.RaceChoices),
  laps: choices(20).describe('laps offered on a circuit, besides its own number'),
  opponents: choices(7).describe('opponents offered, besides the usual number, as far as the city has drivers'),
  practice: z
    .strictObject({
      traffic: z.boolean().describe('true: the streets are as busy as in the race; false: empty'),
      police: z.boolean().describe('true: the police are as in the race, though an arrest ends nothing; false: they mind nothing'),
    })
    .describe('a race driven alone to learn the way'),
  own: z
    .strictObject({
      stops: z.number().int().min(2).max(30).describe('start, checkpoints and finish together, at most'),
      snapM: Positive.describe('a tap on the map means the nearest junction, no further off than this, m'),
      apartM: Positive.describe('from one stop to the next at least this, as the crow flies, m'),
      mostM: Positive.describe('no longer than this over all laps, m'),
      laps: z.number().int().min(1).max(20).describe('laps of a loop before the player chooses'),
      kept: z.number().int().min(1).max(200).describe('races kept for each city'),
      aroundBlock: z
        .strictObject({
          times: Positive.min(1).describe('at most this many times as long as the way back,'),
          moreM: NonNegative.describe('or this much longer, m'),
        })
        .describe('from a checkpoint the race goes on round the block, not back the way it came, if that is no longer than this'),
      grid: z
        .strictObject({
          behindM: Positive.describe('straight road behind the first car, for the others, m'),
          aheadM: Positive.describe('and ahead of it, m'),
          withinM: Positive.describe('all of it no further than this from the start, along the road, m'),
          roadM: Positive.describe('and the road at least this wide, m'),
        })
        .describe('where the cars line up'),
    })
    .describe('races the player draws on the map'),
  weatherGrip: z.record(z.enum(WEATHERS), Unit.min(0.35)).describe('how much of their grip tires keep in each weather'),
});
export type RaceChoices = z.infer<typeof RaceChoices>;

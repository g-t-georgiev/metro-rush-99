import { z } from 'zod';
import { ContentFormat, WEATHERS } from '../kinds';
import { header, Unit } from './common';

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
  weatherGrip: z.record(z.enum(WEATHERS), Unit.min(0.35)).describe('how much of their grip tires keep in each weather'),
});
export type RaceChoices = z.infer<typeof RaceChoices>;

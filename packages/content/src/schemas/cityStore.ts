import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header } from './common';

/** How much of a city is kept ready to use, and not packed. It changes the memory and the speed, never what happens. The game reads the one with id `default`. */
export const CityStore = z.strictObject({
  ...header(ContentFormat.CityStore),
  walls: z
    .strictObject({
      openSquares: z.int().min(2).describe('squares of 36 m of which the walls are open at once, at most; the ones nobody asked for of late are let go'),
    })
    .describe('what cars and people run into'),
  roads: z
    .strictObject({
      openSquares: z.int().min(2).describe('the same for the roads, sidewalks and raised roads of each list of them, in squares of 32 m'),
    })
    .describe('what is under the wheels'),
});
export type CityStore = z.infer<typeof CityStore>;

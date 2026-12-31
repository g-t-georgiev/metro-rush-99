import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive } from './common';

/** How far the city is drawn. The game reads the one with id `default`. */
export const DrawDistance = z.strictObject({
  ...header(ContentFormat.DrawDistance),
  cellM: Positive.min(20).describe('street objects (trees, lamps, signs, ...) are drawn or left out together by squares of this size, m'),
  pastHazeM: NonNegative.describe('things are left out this far past the end of the haze, where they have its color, m'),
  planEveryFrames: z.int().min(1).max(60).describe('which blocks to load and to let go is worked out once in so many pictures'),
  planEveryM: Positive.max(40).describe('and at once when the car has moved this far since, m: at top speed, after a rewind or a jump'),
  joinTriangles: NonNegative.describe('squares left out between two that are drawn are drawn as well when they have at most this many triangles, as another draw call costs more'),
  simpleFromM: Positive.describe('cars that have a simpler model for far away (plain wheels) are drawn with it from this far off, m, in the usual view; further off when the camera zooms in'),
  farM: z
    .strictObject({ low: Positive.min(320).optional(), medium: Positive.min(320).optional(), high: Positive.min(320).optional() })
    .describe('street objects are never drawn further off than this, m; matters only with the haze switched off. Left out: up to the haze'),
});
export type DrawDistance = z.infer<typeof DrawDistance>;

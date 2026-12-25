import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header } from './common';
import { Passing } from './passing';

/** How the street racers of free roam drive. The game reads the one with id `default`. */
export const RacerTuning = z.strictObject({
  ...header(ContentFormat.RacerTuning),
  pass: Passing.describe('cars in the way'),
});
export type RacerTuning = z.infer<typeof RacerTuning>;

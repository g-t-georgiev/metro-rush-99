import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, Positive } from './common';
import { Passing } from './passing';

/** How street racers and race rivals get past cars. The game reads the one with id `default`. */
export const RacerTuning = z.strictObject({
  ...header(ContentFormat.RacerTuning),
  pass: Passing.describe('cars in the way of a street racer'),
  standing: z
    .strictObject({
      belowMs: Positive.describe('a car slower than this stands in the way, m/s'),
      pass: Passing.describe('how they get past it'),
      noseM: Positive.describe('nose to nose with it is this near, m;'),
      backAfterSec: Positive.describe('after this long, s,'),
      backSec: Positive.describe('they back off for this long, s, stopping and changing gear included, and go round'),
    })
    .describe("race rivals and a car that stands on their line, the player's too"),
});
export type RacerTuning = z.infer<typeof RacerTuning>;

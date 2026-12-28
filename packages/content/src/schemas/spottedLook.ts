import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive } from './common';

/** A short look at another car while the player drives on: `default` at the police car that has just spotted them, `rival` at the street racer they have just picked to race. */
export const SpottedLook = z
  .strictObject({
    ...header(ContentFormat.SpottedLook),
    inSec: Positive.describe('the view takes this long to get there, s'),
    holdSec: NonNegative.describe('stays there, s'),
    outSec: Positive.describe('and this long to come back, s'),
    zoomDeg: NonNegative.max(30).describe('it zooms in by this much, degrees'),
    turnDeg: NonNegative.max(45).describe('and turns toward the car, but no further than this, so that the road stays in view, degrees'),
    besideDeg: Positive.max(180).describe('it does not turn at all toward one further round than this, degrees from straight ahead'),
  })
  .refine((l) => l.inSec + l.holdSec + l.outSec <= 1, 'the whole look must take no more than 1 s: the player is still driving');
export type SpottedLook = z.infer<typeof SpottedLook>;

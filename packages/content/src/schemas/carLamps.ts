import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive } from './common';

/** When cars signal a turn and how police roof bars flash. The game reads the one with id `default`. */
export const CarLamps = z.strictObject({
  ...header(ContentFormat.CarLamps),
  signals: z
    .strictObject({
      flashesPerSec: Positive.describe('how often they flash'),
      holdSec: NonNegative.describe('they go on for this long once the turn is taken, s'),
      aheadM: Positive.describe('drivers signal from this far before the junction, m'),
    })
    .describe('turn signals of every car'),
  player: z
    .strictObject({
      onDeg: Positive.describe('front wheels turned this far, degrees,'),
      afterSec: NonNegative.describe('for this long, s, switch the signal on'),
      offDeg: NonNegative.describe('and back within this they switch it off, degrees'),
      minKmh: NonNegative.describe('not when slower than this, km/h'),
      maxKmh: Positive.describe('nor when faster, km/h: that is a bend, not a corner'),
    })
    .refine((p) => p.offDeg < p.onDeg, 'offDeg must be below onDeg')
    .refine((p) => p.minKmh < p.maxKmh, 'minKmh must be below maxKmh')
    .describe("the player's own signals while they are automatic"),
  beacon: z
    .strictObject({
      flashesPerSec: Positive.describe('how often each half lights up'),
      heightM: Positive.describe('its light shines from this far above the middle of the car, m'),
      asideM: NonNegative.describe('and this far to the side of the half that is lit, m'),
      reachM: Positive.describe('it lights the street up to this far, m'),
      power: Positive.describe('how bright'),
    })
    .describe('police roof bars'),
});
export type CarLamps = z.infer<typeof CarLamps>;

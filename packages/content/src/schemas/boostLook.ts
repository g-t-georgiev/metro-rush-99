import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

/** What a boost looks like on screen. The game reads the one with id `default`. */
export const BoostLook = z.strictObject({
  ...header(ContentFormat.BoostLook),
  nitro: z
    .strictObject({
      wideDeg: NonNegative.describe('the view opens up by this much, degrees'),
      relightAt: Unit.describe('once out, it shows and sounds again only with this much in the tank, 0..1'),
      blur: z
        .strictObject({
          strength: Unit.max(0.5).describe('how far the picture is drawn out at its edge, as a share of the way to the center'),
          clear: Unit.max(0.95).describe('sharp up to here, 0 the center and 1 the edge of the screen'),
          centerY: Unit.describe('height of that center, 0 the bottom and 1 the top of the screen'),
          inSec: Positive.describe('takes this long to come, s'),
          outSec: Positive.describe('and this long to go, s'),
          samples: z
            .strictObject({
              medium: z.number().int().min(2).max(16),
              high: z.number().int().min(2).max(16),
            })
            .describe('looks at the picture per blurred pixel, by graphics quality: more is smoother and slower'),
        })
        .describe('the blur that grows toward the edges'),
    })
    .describe('while nitro burns'),
});
export type BoostLook = z.infer<typeof BoostLook>;

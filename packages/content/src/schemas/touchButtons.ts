import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative } from './common';

/**
 * What the player can change about the buttons on a touch screen. The game
 * reads the one with id `default`.
 */
export const TouchButtons = z.strictObject({
  ...header(ContentFormat.TouchButtons),
  opacities: z
    .array(z.number().min(0.15).max(1))
    .min(2)
    .max(6)
    .refine((all) => all[0] === 1, 'the first one is the usual look, 1')
    .describe('how solid the buttons can be made, 0..1, the usual look first; one that is pressed is always solid'),
  size: z
    .strictObject({
      least: z.number().min(0.5).max(1),
      most: z.number().min(1).max(3),
      step: z.number().min(0.05).max(0.5),
    })
    .describe('how small and how large a button can be made, times its usual size, and what one press changes; none gets smaller than a finger needs'),
  gapPx: NonNegative.max(30).describe('a button that was moved keeps so far from the others and from the read-outs, px'),
});
export type TouchButtons = z.infer<typeof TouchButtons>;

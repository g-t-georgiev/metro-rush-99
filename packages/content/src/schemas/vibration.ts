import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, Positive } from './common';

const Pulse = z.int().min(5).max(200);

/**
 * When the phone shakes while the player drives. A phone's motor is only on or
 * off, so the length of a pulse is all its strength. The game reads the one
 * with id `default`.
 */
export const Vibration = z.strictObject({
  ...header(ContentFormat.Vibration),
  crash: z
    .strictObject({
      fromMs: Positive.describe('a crash that changes the speed of the player\'s car by less is not felt, m/s'),
      fullMs: Positive.describe('and one of this much or more gets the longest pulse, m/s'),
      shortestMs: Pulse.describe('the pulse of the weakest crash, thousandths of a second'),
      longestMs: Pulse.describe('and of the hardest, thousandths of a second'),
    })
    .refine((c) => c.fullMs > c.fromMs, { path: ['fullMs'], error: 'must be more than fromMs' })
    .refine((c) => c.longestMs >= c.shortestMs, { path: ['longestMs'], error: 'must not be less than shortestMs' }),
  nitroMs: z.int().min(0).max(200).describe('the tick when nitro lights, thousandths of a second; 0 for none'),
  pauseSec: Positive.max(5).describe('after a pulse there is no other for so long, s, so that scraping along a wall does not buzz'),
  harder: z.number().min(1).max(10).describe('unless a crash is this many times as hard as the last one felt'),
});
export type Vibration = z.infer<typeof Vibration>;

import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

/** What damage does to how the player's car drives. The game reads the one with id `default`. */
export const DamageHandling = z.strictObject({
  ...header(ContentFormat.DamageHandling),
  pull: z
    .strictObject({
      fromDent: Unit.describe('one side has to be dented this much more than the other (0..1);'),
      fullDent: Unit.describe('all of the pull from this much more'),
      steer: NonNegative.max(0.2).describe('all of it is this share of full lock; the player holds against it'),
      fromMs: NonNegative.describe('none of it at this speed or slower, m/s,'),
      fullMs: Positive.describe('and all of it from this speed, m/s'),
    })
    .refine((p) => p.fromDent < p.fullDent && p.fromMs < p.fullMs, 'has to go from less to more')
    .describe('a car dented on one side pulls to that side'),
  lostWheel: z
    .strictObject({
      dropM: NonNegative.max(0.3).describe('the car leans this much onto the corner without a wheel, m'),
      keepShare: Unit.describe("the wheel goes on with this share of the car's speed,"),
      outMs: NonNegative.describe('this fast away from its side, m/s,'),
      upMs: NonNegative.describe('and this fast upward, m/s'),
      bounce: Unit.describe('off the ground and walls it comes back with this share of its speed'),
      slowMs2: Positive.describe('rolling, it slows down by this much, m/s²,'),
      fallMs: Positive.describe('and slower than this it falls over, m/s'),
      rollSec: Positive.max(15).describe('after this long at most it lies still, s'),
      staySec: Positive.describe('and after this long, counted from the wreck, it is gone, s'),
      most: z.number().int().min(1).max(12).describe('at most this many lie about; then the oldest goes'),
    })
    .describe('a wrecked car loses the wheel at its worst corner until it is repaired; only looks'),
});
export type DamageHandling = z.infer<typeof DamageHandling>;

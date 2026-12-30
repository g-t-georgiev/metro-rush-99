import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header } from './common';

/**
 * How a frame catches up with the clock after a slow moment. Past the limit
 * the game runs slower for a moment and does not freeze. The game reads the
 * one with id `default`.
 */
export const CatchUp = z.strictObject({
  ...header(ContentFormat.CatchUp),
  maxSteps: z.int().min(6).max(12).describe('at most so many steps of 1/60 s in one frame; 6 keep full speed down to 10 frames a second'),
  leastMs: z.number().min(20).max(200).describe('a frame may always step for this long, ms'),
  timesUsual: z.number().min(1.2).max(5).describe('and for as long as `maxSteps` usual steps take, times this: what a step usually takes is learned on each device'),
  learn: z.number().gt(0).max(0.5).describe('how much each step counts for what is usual, 0..1; slow ones count for little'),
});
export type CatchUp = z.infer<typeof CatchUp>;

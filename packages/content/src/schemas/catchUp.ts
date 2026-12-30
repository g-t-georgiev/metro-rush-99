import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header } from './common';

/**
 * What is done about slow moments: the first steps of a world are done while
 * it loads, and a frame catches up with the clock only so far, past which the
 * game runs slower for a moment and does not freeze. The game reads the one
 * with id `default`.
 */
export const CatchUp = z.strictObject({
  ...header(ContentFormat.CatchUp),
  firstSteps: z.int().min(1).max(120).describe('so many steps of a new world are done behind the loading screen, as the first ones are the slowest; more make loading longer'),
  maxSteps: z.int().min(6).max(12).describe('at most so many steps of 1/60 s in one frame; 6 keep full speed down to 10 frames a second'),
  leastMs: z.number().min(20).max(200).describe('a frame may always step for this long, ms'),
  timesUsual: z.number().min(1.2).max(5).describe('and for as long as `maxSteps` usual steps take, times this: what a step usually takes is learned on each device'),
  learn: z.number().gt(0).max(0.5).describe('how much each step counts for what is usual, 0..1; slow ones count for little'),
});
export type CatchUp = z.infer<typeof CatchUp>;

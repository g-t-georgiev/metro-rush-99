import { z } from 'zod';
import { NonNegative, Positive, Unit } from './common';

/** How a driver in a hurry gets past the cars ahead. */
export const Passing = z.strictObject({
  lookSec: Positive.describe('minds the cars it would reach within this long, s,'),
  lookMinM: Positive.describe('and all this near ahead, m'),
  roomM: NonNegative.describe('leaves this much room to them, m'),
  maxSideM: Positive.describe('and moves over by this much at most to get past, m; with no gap it brakes'),
  brakeMs2: Positive.describe('this hard, m/s²'),
  overBy: Unit.optional().describe('wants to be over once it has done this part of the way to the car; without it, just as it gets there'),
  sideMs: Positive.optional().describe('counts on moving over this fast, m/s, and slows down where that would be too late'),
  lagSec: Positive.optional().describe('and on this long until the car is where the wheel points it, s'),
  keepM: Positive.optional().describe('nearer than this behind a car, m, they drop back instead of pushing it along (left out: they push)'),
});
export type Passing = z.infer<typeof Passing>;

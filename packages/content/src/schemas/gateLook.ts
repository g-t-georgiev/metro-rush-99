import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, Positive, Unit } from './common';

const Look = z.strictObject({
  color: z.tuple([Unit, Unit, Unit]).describe('red, green and blue, 0..1'),
  opacity: Unit.min(0.05).describe('under 1 it is see-through'),
});

/** One lower than those over the checkpoints. */
const LowLook = Look.extend({ clearM: Positive.min(3).describe('height of its bar over the road, m') });

/** The gates that stand over a race's checkpoints. The game reads the one with id `default`. */
export const GateLook = z.strictObject({
  ...header(ContentFormat.GateLook),
  clearM: Positive.min(4.5).describe('height of the bar over the road, m; trucks pass under it'),
  barM: Positive.describe('height of the bar itself, m'),
  postM: Positive.max(2).describe('thickness of the posts and the bar, m'),
  widestCorner: z.number().min(1).max(2).describe('at a turn a gate stands across the corner and is wider, by this many times at most'),
  glow: Unit.describe('how much of its color it keeps in the dark, 0..1'),
  next: Look.describe('the checkpoint to pass now'),
  after: Look.describe('the one after it, so that the way on shows'),
  finish: Look.describe('the last one, over the checkered bar; also the end of a street race'),
  bonus: Look.describe('the checkpoint to pass now, when it gives time'),
  pit: LowLook.describe('a gate that repairs the car'),
  slalom: LowLook.describe('the slalom gate to drive through now'),
  slalomAfter: LowLook.describe('the one after it'),
});
export type GateLook = z.infer<typeof GateLook>;

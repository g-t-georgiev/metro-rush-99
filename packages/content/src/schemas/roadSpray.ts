import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

/** The mist cars throw up behind them on a wet road and in water. The game reads the one with id `default`. */
export const RoadSpray = z.strictObject({
  ...header(ContentFormat.RoadSpray),
  fromMs: NonNegative.describe('a car slower than this throws up none, m/s'),
  fullMs: Positive.describe('and one this fast the most, m/s'),
  perSec: Positive.describe('puffs a second behind a car at full'),
  rangeM: Positive.describe('cars further from the camera than this have none, m'),
  most: z.number().int().min(16).max(1024).describe('puffs there can be at once'),
  lifeSec: Positive.describe('how long a puff lasts, s'),
  sizeM: z.tuple([Positive, Positive]).describe('how wide one starts and ends, m'),
  opacity: Unit.describe('how much of what is behind it one hides at its thickest, 0..1'),
  drawnAlong: Unit.describe('how much of the car\'s speed it keeps, 0..1'),
  riseMs: NonNegative.describe('how fast it goes up, m/s'),
  spreadMs: NonNegative.describe('how fast at most it drifts to either side, m/s'),
});
export type RoadSpray = z.infer<typeof RoadSpray>;

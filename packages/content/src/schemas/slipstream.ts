import { z } from 'zod';
import { ContentFormat, DifficultyTier } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

const Shares = z.strictObject({
  player: Unit.describe('the player'),
  racers: Unit.describe('race rivals and street racers'),
  police: Unit.describe('cops'),
});

/** The pull behind a car ahead: one rule for the player, racers and cops. The game reads the one with id `default`. */
export const Slipstream = z.strictObject({
  ...header(ContentFormat.Slipstream),
  pocket: z
    .strictObject({
      fromMs: Positive.describe('there is none behind a car slower than this, m/s'),
      fullMs: Positive.describe('and all of it from this speed up, m/s'),
      fullM: Positive.describe('all of it up to this far behind, bumper to bumper, m'),
      reachM: Positive.describe('and none from here on, m'),
      sideM: Positive.describe('past the sides of the car ahead it fades out over this much, m'),
    })
    .describe('where it is'),
  fillSec: Positive.describe('a car in it takes this long to get all of the pull, s'),
  fadeSec: Positive.describe('and keeps some of it for this long after pulling out, to get past, s'),
  topSpeed: NonNegative.max(0.3).describe('all of it raises the top speed by this share'),
  engine: NonNegative.max(1).describe('and the push of the engine by this share'),
  tiers: z
    .strictObject({ [DifficultyTier.Easy]: Shares, [DifficultyTier.Normal]: Shares, [DifficultyTier.Hard]: Shares })
    .describe('how much of the pull each kind of driver gets, per difficulty'),
});
export type Slipstream = z.infer<typeof Slipstream>;

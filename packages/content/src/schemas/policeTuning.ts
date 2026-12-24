import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive } from './common';

/** One number per difficulty. */
const PerTier = z.strictObject({ amateur: Positive, professional: Positive });
/** One number for each heat step of a chase, 1 to 3. */
const PerHeat = z.tuple([Positive, Positive, Positive]);

/** How the police notice, chase, lose and look for the player. The game reads the one with id `default`. */
export const PoliceTuning = z.strictObject({
  ...header(ContentFormat.PoliceTuning),
  notice: z.strictObject({
    rangeM: Positive.describe('a cop on patrol minds how the player drives this near, if it can see them'),
    speedMs: PerTier.describe('driving faster than this starts a chase, m/s'),
    bumpMs: Positive.describe('so does hitting something this hard, m/s'),
  }),
  sight: z.strictObject({
    rangeM: Positive.describe('how far a chasing cop sees the player, m; walls block it nearer too'),
    checkSec: Positive.describe('how often it looks'),
    dropOutM: Positive.describe('a cop this far behind leaves the chase to those who still see the player, m'),
  }),
  lose: z.strictObject({
    hiddenSec: PerHeat.describe('out of every cop\'s sight for this long and the chase is over, by heat'),
    lingerSec: NonNegative.describe('lights off, a cop still drives on to where it was looking for this long'),
  }),
  search: z.strictObject({
    speedMs: Positive.describe('how fast they look, m/s'),
    startM: Positive.describe('they look this far round where the player was last seen at first, m'),
    growMs: NonNegative.describe('and that much further each second, m/s'),
    maxM: Positive.describe('but no further than this, m'),
  }),
  heat: z.strictObject({
    twoSec: Positive.describe('a chase this long is at heat 2'),
    threeSec: Positive.describe('and at heat 3 after this long'),
    hitThreeSec: Positive.describe('or this long, if they were just rammed'),
    fastMs: Positive.describe('fleeing at least this fast is heat 2, m/s'),
    twoCops: z.number().int().min(2).describe('this many cops after the player are heat 2 at once'),
    threeCops: z.number().int().min(2).describe('and this many heat 3'),
  }),
  chase: z.strictObject({
    speedMs: PerTier.describe('how fast a cop chases, m/s'),
    lungeFactor: PerTier.describe('times as fast when it goes for a ram'),
    heatFactor: PerHeat.describe('times as fast by heat'),
    ramRangeM: Positive.describe('this close, a cop goes straight for the player, m'),
    ramRecoverSec: NonNegative.describe('after a ram it backs off this long'),
  }),
  roadblock: z.strictObject({
    minHeat: z.number().int().min(1).max(3).describe('none before this heat'),
    callInM: Positive.describe('only cops this far from the player, and out of sight, are called in, m'),
    clearPastM: Positive.describe('lifted once the player is this far past it, m'),
    maxSec: Positive.describe('or after this long'),
    minAheadM: Positive.describe('it goes up at least this far down the road ahead of the player, m'),
    maxAheadM: Positive.describe('and no further than this, m'),
    gapM: Positive.min(2.6).describe('there is always a gap this wide to slip through, m; a car is about 1.9 wide'),
    maxCars: z.number().int().min(1).max(4).describe('at most this many cars'),
    againSec: PerTier.describe('seconds until the next one, at heat 2'),
    againTopSec: PerTier.describe('and at heat 3'),
    noPinSec: NonNegative.describe('after the player breaks through, no cop rams them for this long'),
  }),
  bust: z
    .strictObject({
      rangeM: Positive.describe('a chasing cop this near can catch the player, m'),
      speedMs: Positive.describe('if they go no faster than this, m/s'),
      pullUpM: Positive.describe('it stops beside them from this near, m; less than rangeM'),
      brakeFromM: Positive.describe('and slows down for them from this far, m'),
      holdSec: Positive.describe('for this long in all; the time runs back when they get clear'),
      showSec: Positive.describe('then everyone stands still for this long'),
      minAwayM: Positive.describe('and the player starts again on a street at least this far off, m'),
      maxAwayM: Positive.describe('and no further than this, m'),
      clearM: Positive.describe('with no car nearer than this, m'),
      calmSec: NonNegative.describe('the police leave them alone for this long after'),
    })
    .describe('getting caught in free roam; missions and races have their own rules'),
  escape: z.strictObject({
    sightM: Positive.describe('escape missions: how far a cop sees the player, m'),
    hiddenSec: Positive.describe('and how long out of sight loses it'),
  }),
});
export type PoliceTuning = z.infer<typeof PoliceTuning>;

import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

/** How the people on the sidewalks keep company, take fright and shout. The game reads the one with id `default`. */
export const PeopleTuning = z.strictObject({
  ...header(ContentFormat.PeopleTuning),
  groups: z
    .strictObject({
      share: Unit.describe('of the walkers, how many go with someone'),
      largest: z.number().int().min(2).max(4).describe('people in the largest group'),
      besideM: Positive.describe('the second one walks this far beside the first'),
      behindM: Positive.describe('the others, and anyone where there is no room beside, this far behind'),
      hurryBy: NonNegative.describe('someone left behind walks up to this much faster'),
      waitM: Positive.describe('the first one slows down for whoever is further behind than this'),
      waitPace: Unit.describe('to this share of the usual pace'),
    })
    .describe('friends who walk together'),
  fear: z
    .strictObject({
      dive: Unit.describe('fear of someone who had to leap clear of a car'),
      startle: Unit.describe('of someone a car or a horn startled'),
      crash: Unit.describe('of someone near a crash'),
      crashRangeM: NonNegative,
      crashMs: Positive.describe('a crash is one at this speed or more'),
      spreadM: NonNegative.describe('fear jumps over to people this near'),
      spreadFrom: Unit.describe('only from someone at least this afraid'),
      spreadShare: Unit.describe('and arrives as this share of it'),
      fadeSec: Positive.describe('from full fear to none'),
      hurryBy: NonNegative.describe('at full fear people walk this much faster'),
      turnBackAbove: Unit.describe('from this much on they turn round and walk away from what scared them'),
    })
    .describe('fear, 0 to 1'),
  shout: z
    .strictObject({
      startledShare: Unit.describe('how many of the startled shout; everyone who leaps does'),
      restSec: NonNegative.describe('nobody shouts twice within this'),
      apartSec: NonNegative.describe('and two people not closer together than this'),
      rangeM: Positive.describe('heard this far off'),
    })
    .describe('shouts, with the sound the pedestrian names as `voice`'),
});
export type PeopleTuning = z.infer<typeof PeopleTuning>;

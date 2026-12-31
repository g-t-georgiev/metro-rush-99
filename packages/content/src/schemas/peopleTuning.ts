import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { byTime, header, NonNegative, Positive, ThinkRate, Unit } from './common';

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
  around: z
    .strictObject({
      cityHalfM: Positive.describe('cities smaller than this from the middle to the edge keep everyone where they are, m'),
      beyondM: Positive.describe('walkers further from the player than this are put down nearer, m,'),
      ringM: z.tuple([Positive.min(45), Positive]).describe('no nearer than the first, and looked for up to the second round a point ahead of the player, m'),
      marginM: NonNegative.describe('and at least this much inside `beyondM`, so that they do not have to go again at once, m'),
      aheadM: NonNegative.describe('that point is up to this far ahead on the way the player goes, m,'),
      fullSpeedMs: Positive.describe('at this speed or more, m/s'),
      everySteps: z.number().int().min(1).describe('each walker is looked at once in so many steps'),
      perStep: z.number().int().min(1).describe('and no more than so many are moved in one step'),
      tries: z.number().int().min(1).describe('places looked at for each of them; with none out of view they stay until the next time'),
      out: byTime(Unit).describe('how many of the walkers are out by time of day: 1 is all the level has. Each difficulty has a factor of its own on top (`people`)'),
    })
    .refine((a) => a.ringM[0] < a.ringM[1] && a.ringM[0] < a.beyondM - a.marginM, { path: ['ringM'], error: 'the ring has to begin inside `beyondM` less the margin' })
    .describe('walkers live round the player: they come and go only out of view, mirror included. Crowds and whoever is on a crossing stay where they are'),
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
  dive: z
    .strictObject({
      aheadSec: Positive.describe('they leap from a vehicle that will reach them within this, s,'),
      missM: Positive.describe('its side passing this close, m'),
      rangeM: Positive.describe('but never from one further off than this, m'),
      lastMomentSec: Positive.describe('this close to being hit they leap whether it is turning away or not, s'),
      speedMs: Positive.describe('how fast they leap, m/s'),
      sec: Positive.describe('for how long, s'),
      heightM: NonNegative.describe('and how high, m'),
      clearM: Positive.describe('a leap that leaves this much room to the vehicle is a good one, m'),
    })
    .describe('leaping out of the way'),
  startle: z
    .strictObject({
      minSpeedMs: Positive.describe('nobody minds a vehicle slower than this, m/s; nor do they leap from it'),
      aheadSec: Positive.describe('one that will reach them within this makes them jump, s,'),
      missM: Positive.describe('its side passing this close, m'),
      rangeM: Positive.describe('and no further off than this, m'),
      sec: Positive.describe('the jump takes this long, s'),
      heightM: NonNegative.describe('and is this high, m'),
      restSec: NonNegative.describe('the next one no sooner than this after, s'),
      hornM: NonNegative.describe('a horn makes them jump this far off, m'),
      hornCos: z.number().min(-1).max(1).describe('if the car faces them: the cosine of the angle either side of its nose'),
      hornRestSec: NonNegative.describe('and the next one no sooner than this after a horn, s'),
    })
    .describe('starting at a vehicle or a horn'),
  think: ThinkRate.describe('how often people walk on and look round them; one in the middle of a leap does so every step, and nobody is ever run over in between'),
  crossing: z.strictObject({
    speedMs: Positive.describe('how fast people cross the road, m/s'),
  }),
  crowd: z
    .strictObject({
      stepM: NonNegative.describe('everyone shuffles a step this long now and then, m'),
      speedMs: Positive.describe('this fast, m/s'),
      pauseMaxSec: Positive.describe('and stands for up to this long in between, s'),
    })
    .describe('people who stand together'),
  shout: z
    .strictObject({
      startledShare: Unit.describe('how many of the startled shout; everyone who leaps does'),
      restSec: NonNegative.describe('nobody shouts twice within this'),
      apartSec: NonNegative.describe('and two people not closer together than this'),
      rangeM: Positive.describe('heard this far off'),
      nearM: Positive.describe('full volume up to this far from the camera, which is itself some meters behind the car'),
      leapVolume: Positive.max(4).describe('of someone who leaps: 1 is the sound as it is, and an engine drowns that'),
      startledVolume: Positive.max(4).describe('of someone only startled'),
    })
    .describe('shouts, with the sound the pedestrian names as `voice`'),
});
export type PeopleTuning = z.infer<typeof PeopleTuning>;

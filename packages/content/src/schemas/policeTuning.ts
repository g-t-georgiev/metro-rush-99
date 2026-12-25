import { z } from 'zod';
import { ContentFormat, DIFFICULTY_TIERS } from '../kinds';
import { header, NonNegative, Positive } from './common';

/** One number for each heat step of a chase, 1 to 3. */
const PerHeat = z.tuple([Positive, Positive, Positive]);

/** From the least to the most. */
const Span = z.tuple([Positive, Positive]).refine(([lo, hi]) => lo <= hi, 'from the least to the most');

const Count = z.number().int().min(1).max(6);

const sections = {
  notice: z.strictObject({
    rangeM: Positive.describe('a cop on patrol minds how the player drives this near, if it can see them'),
    overLimitMs: NonNegative.describe('driving this much faster than the road allows starts a chase, m/s'),
    offRoadMs: Positive.describe('off the road, going faster than this does, m/s'),
    bumpMs: Positive.describe('so does hitting anything this hard, m/s'),
    carBumpMs: Positive.describe('or somebody\'s car this hard, m/s'),
  }),
  sight: z.strictObject({
    rangeM: Positive.describe('how far a chasing cop sees the player, m; walls block it nearer too'),
    checkSec: Positive.describe('how often it looks'),
    dropOutM: Positive.describe('a cop this far behind leaves the chase to those who still see the player, m'),
  }),
  standby: z
    .strictObject({
      share: NonNegative.max(1).describe('at most this share of all cops wait at the kerb at a time (0..1)'),
      cruiseSec: Span.describe('a cop drives round for this long, s, from the least to the most, then pulls over where there is room'),
      staySec: Span.describe('and waits there with the engine running for this long, s'),
    })
    .describe('free cops who wait at the kerb instead of driving round'),
  dispatch: z
    .strictObject({
      cars: z.tuple([Count, Count, Count]).describe('with fewer cars than this on the chase, by heat, the nearest free one is called'),
      aloneSec: Positive.describe('each time nobody has been near the player for this long, it takes one more, s'),
      extraCars: z.number().int().min(0).max(6).describe('but no more than this many on top'),
      startM: Positive.describe('at first only cars this near the player are called, m'),
      growMs: NonNegative.describe('and from this much further for each second of the chase, m/s'),
      maxM: Positive.describe('but none further than this, m; when there is none, one is brought near out of sight, see catchUp'),
      againSec: NonNegative.describe('seconds between two calls'),
    })
    .describe('how many cars a chase takes and where they come from; not in escape missions'),
  lose: z.strictObject({
    hiddenSec: PerHeat.describe('out of every cop\'s sight for this long and the chase is over, by heat'),
    lingerSec: NonNegative.describe('lights off, a cop still drives on to where it was looking for this long'),
  }),
  radio: z
    .strictObject({
      lostSec: NonNegative.describe('they say they lost the player after this long out of sight, s'),
      againSec: NonNegative.describe('at least this long between two lines about cars being sent, s'),
    })
    .describe('what the player hears of the police radio'),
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
    speedMs: Positive.describe('how fast a cop chases, m/s'),
    lungeFactor: Positive.describe('times as fast when it goes for a ram'),
    heatFactor: PerHeat.describe('times as fast by heat'),
    turnRoundM: NonNegative.describe('turning round counts as this much more road when it picks its way, m: too little, and it keeps changing its mind'),
    turnAfterSec: NonNegative.describe('one that does not see the player turns round only when its way has led back for this long'),
    ramRangeM: Positive.describe('this close, a cop goes straight for the player, m'),
    ramRecoverSec: NonNegative.describe('after a ram it backs off this long'),
    ramMs: Positive.describe('a touch at least this hard counts as a ram, m/s'),
  }),
  corner: z
    .strictObject({
      gripShare: PerHeat.describe('how much of its tyres\' grip a cop uses in a bend, by heat; 1 is all they surely hold, more and it slides wide now and then'),
      brakeMs2: Positive.describe('how hard it brakes ahead of one, m/s²'),
      lookM: Positive.describe('how far down its way it looks for them, m'),
      misjudgeShare: z.tuple([NonNegative.max(1), NonNegative.max(1), NonNegative.max(1)]).describe('how many bends it takes too fast, by heat (0..1)'),
      misjudgeBy: Positive.min(1).describe('those it takes this many times too fast'),
    })
    .describe('bends in a chase'),
  pass: z
    .strictObject({
      lookSec: Positive.describe('a cop minds the cars it would reach within this long, s,'),
      lookMinM: Positive.describe('and all this near ahead, m'),
      roomM: NonNegative.describe('it leaves this much room to them, m'),
      maxSideM: Positive.describe('and moves over by this much at most to get past, m; with no gap it brakes'),
      brakeMs2: Positive.describe('this hard, m/s²'),
    })
    .describe('other cars in the way in a chase'),
  team: z
    .strictObject({
      minHeat: z.number().int().min(1).max(3).describe('they work together from this heat on; before that they just ram'),
      rangeM: Positive.describe('a cop this near the player takes its place in the team, m'),
      minSpeedMs: Positive.describe('only round a player going at least this fast, m/s'),
      closePerSec: Positive.describe('how eagerly they close up: m/s faster than the player for each metre still missing'),
      followM: Positive.describe('one follows this far behind, m, middle to middle'),
      reserveM: Positive.describe('any more of them wait their turn this far behind, m'),
      sideM: Positive.describe('two drive this far to the left and right, m, middle to middle; a car is about 1.9 wide'),
      aheadM: NonNegative.describe('with their noses this far ahead of the player\'s, m'),
      squeezeSideM: Positive.describe('boxing in, they come this close, m'),
      squeezeAheadM: NonNegative.describe('this far ahead of the player, so their tails close in on the front wheels, m'),
      squeezeSec: Positive.describe('for this long at most'),
      squeezeAgainSec: Positive.describe('then drop back for this long'),
      restBehindM: Positive.describe('to this far behind the player, m'),
    })
    .describe('one cop behind, two boxing the player in'),
  nudge: z
    .strictObject({
      againSec: Positive.describe('seconds between two tries'),
      behindM: Positive.describe('it comes up beside the rear wheel: this far behind the player, m, middle to middle'),
      sideM: Positive.describe('and this far to the side, m'),
      turnInMs: NonNegative.describe('then turns in, this much faster than the player, m/s'),
      turnInSec: Positive.describe('for this long at most'),
      maxSec: Positive.describe('one that takes longer than this in all is called off'),
    })
    .describe('the cop behind pushes the player\'s rear wheel to turn the car round'),
  catchUp: z
    .strictObject({
      fromM: Positive.describe('a cop this far behind, m,'),
      afterSec: NonNegative.describe('for this long'),
      minM: Positive.describe('joins the chase again, if fewer than dispatch wants are nearer, at least this far from the player, m, never where they can see it'),
      maxM: Positive.describe('and no further than this, m'),
      speedMs: NonNegative.describe('already going this fast, m/s'),
      againSec: NonNegative.describe('and the next one not for this long'),
      clearM: Positive.describe('with no other car this near, m'),
    })
    .describe('cops left behind, out of the player\'s sight; not in escape missions'),
  wreck: z
    .strictObject({
      hitFactor: NonNegative.describe('how much a cop car suffers from hitting the player, times the speed of the hit'),
      staySec: Positive.describe('a wrecked one stays where it is at least this long, and until nobody sees it'),
      minM: Positive.describe('then it is back on patrol at least this far from the player, m'),
      maxM: Positive.describe('and no further than this, m'),
    })
    .describe('wrecked police cars'),
  roadblock: z.strictObject({
    minHeat: z.number().int().min(1).max(3).describe('none before this heat'),
    callInM: Positive.describe('only cops this far from the player, and out of sight, are called in, m'),
    clearPastM: Positive.describe('taken away, if its cops saw nothing, once the player is this far past it, m'),
    maxSec: Positive.describe('or after this long'),
    minAheadM: Positive.describe('it goes up at least this far down the road ahead of the player, m'),
    maxAheadM: Positive.describe('and no further than this, m'),
    openMarginM: z.tuple([Positive, Positive]).refine(([lo, hi]) => lo <= hi, 'from the least to the most').describe('there is one way through, this much wider than the player\'s car, m, from the least to the most'),
    kerbShare: NonNegative.max(1).describe('how often that way is at the kerb (0..1), where the pavement makes it easier; a car alone always leaves it there'),
    maxGapM: Positive.max(1.5).describe('no other gap between the cars, or a car and the kerb, is wider than this, m; the narrowest car is 1.52 wide'),
    closeBesideM: NonNegative.max(8).describe('barriers close this much of the ground beside the road too, either side, m; 0 leaves it open'),
    maxCars: z.number().int().min(1).max(6).describe('a road that needs more cars than this is not blocked'),
    maxTurnDeg: NonNegative.max(40).describe('its cars stand turned up to this far off straight across'),
    maxStaggerM: NonNegative.max(4).describe('and up to this far ahead of each other, m'),
    shapes: z
      .strictObject({ vee: NonNegative, slant: NonNegative, stagger: NonNegative })
      .refine((w) => w.vee + w.slant + w.stagger > 0, 'at least one shape needs a weight')
      .describe('how often two or more cars stand in a V, all turned one way, or one ahead of the next'),
    joinPastM: NonNegative.describe('its cops join the chase once they see the player this far past it, m,'),
    joinStopM: Positive.describe('or stopped this near it, m,'),
    joinTurnM: Positive.describe('or turned round and driving away this near it, m'),
    againSec: Positive.describe('seconds until the next one, at heat 2'),
    againTopSec: Positive.describe('and at heat 3'),
    noPinSec: NonNegative.describe('after the player breaks through, no cop rams them for this long'),
  }),
  bust: z
    .strictObject({
      inFreeRoam: z.boolean().describe('whether the police arrest the player in free roam; if not, a chase goes on until they are lost'),
      rangeM: Positive.describe('a chasing cop this near can catch the player, m'),
      speedMs: Positive.describe('if they go no faster than this, m/s'),
      pullUpM: Positive.describe('it stops beside them from this near, m; less than rangeM'),
      backOffM: NonNegative.describe('nearer than this with its nose to them, it backs off, m; less than pullUpM'),
      brakeFromM: Positive.describe('and slows down for them from this far, m'),
      brakeMs2: Positive.describe('this hard, m/s²'),
      creepMs: Positive.describe('but never slower than this until it is there, m/s'),
      holdSec: Positive.describe('for this long in all; the time runs back when they get clear'),
      showSec: Positive.describe('then everyone stands still for this long'),
      minAwayM: Positive.describe('and the player starts again on a street at least this far off, m'),
      maxAwayM: Positive.describe('and no further than this, m'),
      clearM: Positive.describe('with no car nearer than this, m'),
      calmSec: NonNegative.describe('the police leave them alone for this long after'),
    })
    .describe('how cops deal with a player who hardly moves, and getting caught where that rule is on; events have their own rules'),
  escape: z.strictObject({
    sightM: Positive.describe('escape missions: how far a cop sees the player, m'),
    hiddenSec: Positive.describe('and how long out of sight loses it'),
  }),
};

/** Any of the numbers above, section by section. */
const TierNumbers = z.strictObject({
  notice: sections.notice.partial().optional(),
  sight: sections.sight.partial().optional(),
  standby: sections.standby.partial().optional(),
  dispatch: sections.dispatch.partial().optional(),
  lose: sections.lose.partial().optional(),
  radio: sections.radio.partial().optional(),
  search: sections.search.partial().optional(),
  heat: sections.heat.partial().optional(),
  chase: sections.chase.partial().optional(),
  corner: sections.corner.partial().optional(),
  pass: sections.pass.partial().optional(),
  team: sections.team.partial().optional(),
  nudge: sections.nudge.partial().optional(),
  catchUp: sections.catchUp.partial().optional(),
  wreck: sections.wreck.partial().optional(),
  roadblock: sections.roadblock.partial().optional(),
  bust: sections.bust.partial().optional(),
  escape: sections.escape.partial().optional(),
});

/** How the police notice, chase, lose and look for the player. The game reads the one with id `default`. */
export const PoliceTuning = z.strictObject({
  ...header(ContentFormat.PoliceTuning),
  ...sections,
  tiers: z.partialRecord(z.enum(DIFFICULTY_TIERS), TierNumbers).describe('by difficulty: numbers that take the place of those above; a difficulty that is not here plays by those above'),
});
export type PoliceTuning = z.infer<typeof PoliceTuning>;

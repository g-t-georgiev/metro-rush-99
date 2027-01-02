import { z } from 'zod';
import { ContentFormat, DIFFICULTY_TIERS } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';
import { WayRules } from './ways';

/** One entry for each heat of a chase, from heat 1 up; the last one also counts for every heat above it. */
const perHeat = <T extends z.ZodType>(entry: T) => z.array(entry).min(1);
const PerHeat = perHeat(Positive);

/** How many operators, from the least to the most. */
const Operators = z.tuple([z.number().int().min(1).max(12), z.number().int().min(1).max(12)]).refine(([lo, hi]) => lo <= hi, 'from the least to the most');

/** From the least to the most. */
const Span = z.tuple([Positive, Positive]).refine(([lo, hi]) => lo <= hi, 'from the least to the most');

const Count = z.number().int().min(1).max(6);
const Heat = z.number().int().min(1);

const Roadblock = z.strictObject({
  minHeat: Heat.describe('none before this heat'),
  minSpeedMs: NonNegative.describe('nor for a player slower than this, m/s'),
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
  againSec: Positive.describe('seconds until the next one'),
  noPinSec: NonNegative.describe('after the player breaks through, no cop rams them for this long'),
});

const sections = {
  notice: z.strictObject({
    rangeM: Positive.describe('a cop on patrol minds how the player drives this near, if it can see them'),
    overLimitMs: NonNegative.describe('driving this much faster than the road allows starts a chase, m/s'),
    offRoadMs: Positive.describe('off the road, going faster than this does, m/s'),
    bumpMs: Positive.describe('so does hitting anything this hard, m/s'),
    carBumpMs: Positive.describe('or somebody\'s car this hard, m/s'),
    afterEventSec: NonNegative.describe('for this long after an event is over they mind none of that, s: the player is still fast from the finish'),
  }),
  sight: z.strictObject({
    rangeM: Positive.describe('how far a chasing cop sees the player, m; walls block it nearer too'),
    checkSec: Positive.describe('how often it looks'),
    dropOutM: Positive.describe('a cop this far behind leaves the chase to those who still see the player, m'),
  }),
  patrol: z
    .strictObject({
      speedMs: Positive.describe('they cruise at this speed, m/s'),
      cornerMs2: Positive.describe('and corner this hard, m/s²'),
      maxM: Positive.describe('one this far from the player is put on a street nearer by, out of sight, m'),
      backM: Span.describe('at this distance, m, from the least to the most'),
      apartM: NonNegative.describe('and this far from the other free ones, m'),
      backOut: z
        .strictObject({
          afterSec: Positive.describe('after getting nowhere for this long, s'),
          speedMs: Positive.describe('it backs out at this speed, m/s'),
          stuckSec: Positive.describe('and, up against something for this long, tries forward again for as long, s'),
        })
        .describe('one left off the road after a chase, in a yard or a gap too narrow to turn in, backs out'),
    })
    .describe('cops who are after nobody'),
  standby: z
    .strictObject({
      share: NonNegative.max(1).describe('at most this share of all cops wait at the kerb at a time (0..1)'),
      cruiseSec: Span.describe('a cop drives round for this long, s, from the least to the most, then pulls over where there is room'),
      staySec: Span.describe('and waits there with the engine running for this long, s'),
    })
    .describe('free cops who wait at the kerb instead of driving round'),
  dispatch: z
    .strictObject({
      cars: perHeat(Count).describe('with fewer cars than this on the chase, by heat, the nearest free one is called'),
      aloneSec: Positive.describe('each time nobody has been near the player for this long, it takes one more, s'),
      extraCars: z.number().int().min(0).max(6).describe('but no more than this many on top'),
      startM: Positive.describe('at first only cars this near the player are called, m'),
      growMs: NonNegative.describe('and from this much further for each second of the chase, m/s'),
      maxM: Positive.describe('but none further than this, m; when there is none, one is brought near out of sight, see catchUp'),
      againSec: NonNegative.describe('seconds between two calls'),
    })
    .describe('how many cars a chase takes and where they come from; not in escape missions'),
  operators: z
    .strictObject({
      start: perHeat(Operators).describe('so many are there as a chase begins, from the least to the most, by heat'),
      most: perHeat(Operators).describe('and never more than this in one chase, by heat; where in the two spans is drawn once for each chase'),
      moreEverySec: NonNegative.describe('while a call waits, one more comes each time this has passed, s'),
      unitsEach: z.number().int().min(1).max(12).describe('one leads this many cars, those in a roadblock and special ones too; with as many out as all of them can lead, a new one is sent only once another is wrecked or has given up'),
      callSec: NonNegative.describe('one is busy with a call for this long, s'),
    })
    .describe('who sees to the calls for more cars, special ones and roadblocks, and leads those who go; the helicopter has its own, and in an escape the mission says how many cars there are'),
  lose: z.strictObject({
    hiddenSec: PerHeat.describe('out of every cop\'s sight for this long and the chase is over, by heat'),
    lingerSec: NonNegative.describe('lights off, a cop still drives on to where it was looking for this long'),
  }),
  radio: z
    .strictObject({
      lostSec: NonNegative.describe('they say they lost the player after this long out of sight, s'),
      againSec: NonNegative.describe('at least this long between two calls that can wait, like one more car being sent, s'),
      answerSec: NonNegative.describe('a call is answered after this long, s'),
      lostAgainSec: NonNegative.describe('once they said that they see the player again, no word of having lost them for this long, s'),
      sameCarSec: NonNegative.describe('the call for the same special car is not heard again for this long, s'),
      linesPerMin: z.number().int().min(2).describe('never more lines than this in a minute, answers included'),
      spottedAgainSec: NonNegative.describe('a chase that begins this soon after the last one is no news: no sign that they spotted the player, s'),
    })
    .describe('what the player hears of the police radio'),
  gap: z
    .strictObject({
      fromM: Positive.describe('for cops within this far of the player, m'),
      most: z.number().int().min(1).max(4).describe('so many ways in are looked for'),
      apartM: Positive.describe('which begin at least this far from each other on the street, m'),
      cells: z.number().int().min(50).max(3000).describe('looking at this many bits of ground at most, each 2 by 2 m'),
      looksPerStep: z.number().int().min(1).max(30).describe('and at this many a step'),
      speedMs: Positive.describe('one drives in at this speed, m/s'),
      waitM: Positive.describe('the others wait this far from a mouth, m'),
      backM: Positive.describe('one that was pushed this much nearer to it than its place backs off again, m'),
      backMs: Positive.describe('at this speed, m/s'),
      wayRoundM: Positive.describe('nobody is sent to an end further off by road than this, m'),
      queueM: Positive.describe('each one more behind it this much further, m'),
    })
    .describe('round a player who stands off the street with no straight way to them: one goes in, the others wait at the ends'),
  search: z.strictObject({
    speedMs: Positive.describe('how fast they look, m/s'),
    startM: Positive.describe('they look this far round where the player was last seen at first, m'),
    growMs: NonNegative.describe('and that much further each second, m/s'),
    maxM: Positive.describe('but no further than this, m'),
    guessSec: NonNegative.describe('first they look where the player would be if they had driven on for this long, s'),
    sidesSec: NonNegative.describe('after this long unseen the second nearest goes round to come to that place from its other side, s'),
    sideM: Positive.describe('by a junction about this far past it, m'),
    reachedM: Positive.describe('this near a place they have looked there, m'),
    legSec: Positive.describe('and after this long they go on to the next one anyway, s'),
  }),
  heat: z.strictObject({
    afterSec: z.array(Positive).min(1).describe('a chase this long is at heat 2, at heat 3 and so on; one entry more in each of these three lists makes one heat more, s'),
    hitAfterSec: z.array(NonNegative).min(1).describe('or this long, if they were just rammed, s'),
    cops: z.array(z.number().int().min(2)).min(1).describe('or at once with this many cops after the player'),
    fastMs: Positive.describe('fleeing at least this fast is heat 2, m/s'),
  }),
  chase: z.strictObject({
    speedMs: Positive.describe('how fast a cop chases, m/s'),
    lungeFactor: Positive.describe('times as fast when it goes for a ram'),
    heatFactor: PerHeat.describe('times as fast by heat'),
    flank: z
      .strictObject({
        minHeat: Heat.describe('from this heat on'),
        leadSec: PerHeat.describe('they make for where the player will be in this long, s, by heat'),
        sideM: PerHeat.describe('and this far to the side of it, m, by heat'),
      })
      .describe('the next ones after the first drive past the player on either side'),
    turnRoundM: NonNegative.describe('turning round counts as this much more road when it picks its way, m: too little, and it keeps changing its mind'),
    turnAfterSec: NonNegative.describe('one that does not see the player turns round only when its way has led back for this long'),
    ramRangeM: Positive.describe('this close, a cop goes straight for the player, m'),
    ramRecoverSec: NonNegative.describe('after a ram it backs off this long'),
    ramRestFactor: Unit.describe('at this share of its speed'),
    ramMs: Positive.describe('a touch at least this hard counts as a ram, m/s'),
  }),
  corner: z
    .strictObject({
      gripShare: PerHeat.describe('how much of its tyres\' grip a cop uses in a bend, by heat; 1 is all they surely hold, more and it slides wide now and then'),
      brakeMs2: Positive.describe('how hard it brakes ahead of one, m/s²'),
      lookM: Positive.describe('how far down its way it looks for them, m'),
      misjudgeShare: perHeat(Unit).describe('how many bends it takes too fast, by heat (0..1)'),
      misjudgeBy: Positive.min(1).describe('those it takes this many times too fast'),
    })
    .describe('bends in a chase'),
  ways: WayRules.extend({
    nearM: NonNegative.describe('this near the player, m, a cop goes for them and minds posts less:'),
    nearPostShare: Unit.describe('a post counts for this share of what it costs, and nobody brakes for one'),
    gentleMs: NonNegative.describe('while the player is slower than this, m/s, a cop who does not mean to hit them goes round their car, so that they are not shoved about and shut in'),
    missShare: perHeat(Unit).describe('how many cops do not look out for other cars, by heat (0..1)'),
    missSec: Positive.describe('each time for this long, s'),
  }).describe('how a chasing cop chooses its way'),
  team: z
    .strictObject({
      minHeat: Heat.describe('they work together from this heat on; before that they just ram'),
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
  front: z
    .strictObject({
      minHeat: Heat.describe('from this heat on; before that a cop who comes toward the player just goes for them'),
      minPlayerMs: Positive.describe('only for a player going at least this fast, m/s'),
      leastMs: NonNegative.describe('and a cop coming at them at least this fast, m/s'),
      fromM: Positive.describe('they think about it from this far away on, m'),
      sideM: Positive.describe('a cop this far beside the player\'s line still counts as in front, m'),
      sidePerM: NonNegative.describe('and so much further for each meter between them'),
      swingShare: perHeat(Unit).describe('how often it stands across the street, if there is time, by heat (0..1)'),
      brakeMs2: Positive.describe('it counts on braking this hard for that, m/s²'),
      swingMs: Positive.describe('down to this speed to swing round, m/s'),
      turnSec: Positive.describe('and on this long for the turn, s'),
      readySec: NonNegative.describe('it only does so if the player has this long left once it stands there, s'),
      earlySec: Positive.describe('and at most this much longer, or it would show too early what it is up to, s'),
      fastMs: Positive.describe('for a player faster than this it starts earlier, as they need longer to stop, m/s'),
      fastSecPerMs: NonNegative.describe('by so much for each m/s over that, s'),
      staySec: Positive.describe('it stands there or waits in its lane no longer than this, s'),
      meetsM: NonNegative.describe('unless the player is this near by then, m'),
      decideSec: Positive.describe('without the time to swing it decides this long before they meet, s,'),
      ramShare: perHeat(Unit).describe('how often it goes straight for the player, by heat (0..1); else it brakes and keeps to its lane'),
      ramMs: Positive.describe('how fast it goes for them, m/s'),
      holdMs: NonNegative.describe('how fast it still is after braking in its lane, m/s'),
    })
    .describe('a cop who comes at the player from the front'),
  intercept: z
    .strictObject({
      cars: perHeat(z.number().int().min(0).max(4)).describe('at most this many at a time, by heat; 0: none'),
      fromM: Positive.describe('only cops at least this far from the player, and never the nearest one, m'),
      aheadM: Span.describe('to a junction at this distance down the street the player drives along, m, from the least to the most'),
      minPlayerMs: Positive.describe('of a player at least this fast, m/s'),
      expectMs: Positive.describe('they count on the player going at least this fast on the way there, as one who slows for a corner soon speeds up, m/s'),
      everySec: Positive.describe('they look for such a place this often, s'),
      tries: z.number().int().min(1).max(6).describe('and work out the way for this many cops and places each time'),
      paceShare: Unit.describe('they count on getting there at this share of their speed in a chase (0..1)'),
      readySec: NonNegative.describe('and go only if they are there this long before the player, s'),
      trustSec: NonNegative.describe('with nobody seeing the player they still go by the last sighting for this long, s'),
      doubt: NonNegative.describe('for each second since then they have to be there that many seconds earlier'),
      sideM: Positive.describe('a car brought back to the chase out of sight may come from a side street of such a junction, this far down it, m'),
      clearM: NonNegative.describe('never this near to a roadblock or to where another one goes, m'),
      reachedM: Positive.describe('it stops this near the middle of the junction, m'),
      graceSec: NonNegative.describe('once the player has passed it or turned off for this long, it goes after them again, s'),
      staySec: Positive.describe('it stands there no longer than this, s'),
      againSec: NonNegative.describe('seconds until the next one is sent'),
    })
    .describe('a cop far from the player drives round by other streets to a junction ahead of them, and stands in their way'),
  jams: z
    .strictObject({
      everySec: Positive.describe('the roads round the chase are looked over this often, s'),
      rangeM: Positive.describe('within this far of the player, m'),
      fromCars: z.number().int().min(1).describe('so many standing cars on one road are a queue'),
      carM: NonNegative.describe('each of them makes it count as this much longer, m'),
      wreckM: NonNegative.describe('a wreck or a cop who is stuck there, m'),
      blockM: NonNegative.describe('a roadblock there, m'),
      mostM: NonNegative.describe('and no road by more than this, m'),
    })
    .describe('roads that are hard to get through count as longer for cops on a chase, who then go round them if that is not much further'),
  stuck: z
    .strictObject({
      afterSec: Positive.describe('a cop who wants to drive and gets no further for this long is stuck, s'),
      movedM: Positive.describe('no further than this, m'),
      restSec: NonNegative.describe('its part goes to another, and it gets none for this long, s; 0: nobody hands over'),
    })
    .describe('a cop on the chase who is stuck'),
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
  reserve: z
    .strictObject({
      againSec: NonNegative.describe('seconds from one of them to the next'),
      fromM: Span.describe('they come from streets this far from the player, where they cannot be seen, m'),
      startShare: NonNegative.describe('already going this many times as fast as the player, so they are not left behind at once; never slower than in catchUp'),
      units: z
        .array(
          z.strictObject({
            prefab: z.string().min(1).describe('a vehicle with the police role'),
            cars: perHeat(z.number().int().min(0).max(4)).describe('at most this many of them are out at a time, by heat'),
            speedFactor: Positive.describe('they chase this many times as fast as the other cops'),
            offWayDeg: NonNegative.max(180).describe('it starts at least this many degrees off the way the player is going; 180 is right behind them'),
            place: z.enum(['behind', 'beside']).describe('near the player they take this place in the team, from a usual car if need be'),
          }),
        )
        .describe('the cars, each kind once'),
    })
    .describe('special police cars that only a hot chase brings out; not in escape missions'),
  helicopter: z
    .strictObject({
      minHeat: Heat.describe('it comes from this heat on'),
      fromM: Positive.describe('from this far behind the player, and it is gone once this far away again, m'),
      approachM: Positive.describe('flying this high on the way, m'),
      descendM: Positive.describe('it comes down this near its place, m'),
      heightM: Positive.describe('to this far above the street, m'),
      behindM: NonNegative.describe('its place is this far back on the way the player took, m'),
      front: z
        .strictObject({
          aheadM: Positive.describe('this far ahead, m'),
          heightM: Positive.describe('this far above the street, m'),
          minMs: NonNegative.describe('of a player at least this fast, m/s'),
        })
        .describe('along a straight street it flies in front instead, where they see it'),
      speedMs: Positive.describe('how fast it flies, m/s'),
      accelMs2: Positive.describe('how quickly it gets there and slows down, m/s²'),
      climbMs: Positive.describe('how fast it climbs and sinks, m/s'),
      sightM: Positive.describe('it sees the player from this near, m, unless a raised road or a building is in the way'),
      checkSec: Positive.describe('how often it looks'),
      loseSec: Positive.describe('out of its view for this long and it has lost them'),
      searchSec: Positive.describe('then it searches round the last place for this long and flies home'),
      circleM: NonNegative.describe('its light goes round that place this far out, m'),
      spotM: Positive.describe('and finds the player this near the light, m'),
      staySec: Positive.describe('it flies home after this long anyway'),
      restSec: NonNegative.describe('and does not come back for this long'),
      light: z
        .strictObject({
          reachM: Positive.describe('how far it reaches, m'),
          cone: Unit.describe('how narrow it is: the cosine of half its angle'),
          power: NonNegative.describe('how bright it is'),
        })
        .describe('its searchlight, when cars have their lights on'),
    })
    .describe('the police helicopter, which tells all cops where the player is; not in escape and hiding missions'),
  wreck: z
    .strictObject({
      hitFactor: NonNegative.describe('how much a cop car suffers from hitting the player, times the speed of the hit'),
      staySec: Positive.describe('a wrecked one stays where it is at least this long, and until nobody sees it'),
      minM: Positive.describe('then it is back on patrol at least this far from the player, m'),
      maxM: Positive.describe('and no further than this, m'),
    })
    .describe('wrecked police cars'),
  roadblock: Roadblock.extend({
    tighter: z
      .array(Roadblock.pick({ minAheadM: true, maxAheadM: true, openMarginM: true, kerbShare: true, maxGapM: true, closeBesideM: true, maxCars: true, maxTurnDeg: true, maxStaggerM: true, shapes: true, againSec: true }).partial().extend({ heat: Heat }))
      .describe('from this heat on, these numbers take the place of those above; from the lowest heat to the highest'),
  }),
  learn: z
    .strictObject({
      streets: z.number().int().min(0).max(100).describe('they remember so many ways out of a junction by which the player got away, until the game is closed or the city changes; 0: they learn nothing'),
      beforeSec: NonNegative.describe('those taken this long before the last cop lost sight of the player, s,'),
      afterSec: NonNegative.describe('and this long after, s'),
      fade: Unit.describe('with every new escape the older ones count this many times as much (0..1)'),
      trustPerTime: Unit.describe('how likely they count on one, for each time it was used (0..1): a roadblock stands further down that street'),
      maxAheadM: Positive.describe('no further than this down the road from the player, m, where they cannot see it yet'),
      searchM: Positive.describe('and cops who look for the player drive there first, if it is this near to where they were last seen, m'),
    })
    .describe('learning how the player gets away'),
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
  hunt: z
    .strictObject({
      headStartSec: NonNegative.describe('it begins this long after the start, s'),
      cars: Count.describe('this many cars look at a time'),
      tipSec: Positive.describe('somebody reports the player this often, s,'),
      tipOffM: NonNegative.describe('up to this far from where they really are, m'),
      areaM: Positive.describe('the cars search the streets this far round that place, m'),
      legSec: Positive.describe('and take no longer than this from one junction to the next, s'),
      speedMs: Positive.describe('at this speed, m/s'),
      sightM: Positive.describe('they see the player from this near, if nothing is in the way, m'),
      startM: z.tuple([Positive, Positive]).describe('it begins with that many cars on streets out of sight, no nearer than the first and no further than the second, m'),
      bringSec: Positive.describe('they are put there this long before it begins, s'),
      deadEndShare: Unit.describe('so much of the time they look into a dead end or yard next, not at a junction, 0..1'),
      deadEnd: z
        .strictObject({
          offRoadM: NonNegative.describe('at least this far from any street, m'),
          wallM: Positive.describe('walls count up to this far away, m'),
          walls: z.number().int().min(1).max(8).describe('with walls in so many of the eight directions'),
          speedMs: Positive.describe('they drive in at this speed, m/s'),
          mostSec: Positive.describe('and give up after this long, s'),
        })
        .describe('what counts as one'),
    })
    .describe('missions to stay hidden: how eagerly the police look for a player nobody sees'),
  escape: z.strictObject({
    sightM: Positive.describe('escape missions: how far a cop sees the player, m'),
    hiddenSec: Positive.describe('and how long out of sight loses it'),
    onRoad: z
      .strictObject({
        minM: Positive.describe('cops turn up on a street out of sight, no nearer than this'),
        maxM: Positive.describe('and no further'),
        speedMs: Positive.describe('already driving this fast, m/s'),
        nextSec: Positive.describe('one this long after the other'),
        toldSec: Positive.describe('and are told where the player is for at most this long, until one of them sees the car'),
      })
      .describe('an escape that begins as the player drives on from the step before it'),
  }),
};

/** Any of the numbers above, section by section. */
const TierNumbers = z.strictObject({
  ways: sections.ways.partial().optional(),
  notice: sections.notice.partial().optional(),
  sight: sections.sight.partial().optional(),
  patrol: sections.patrol.partial().optional(),
  standby: sections.standby.partial().optional(),
  dispatch: sections.dispatch.partial().optional(),
  operators: sections.operators.partial().optional(),
  lose: sections.lose.partial().optional(),
  radio: sections.radio.partial().optional(),
  search: sections.search.partial().optional(),
  heat: sections.heat.partial().optional(),
  chase: sections.chase.partial().optional(),
  corner: sections.corner.partial().optional(),
  team: sections.team.partial().optional(),
  front: sections.front.partial().optional(),
  intercept: sections.intercept.partial().optional(),
  jams: sections.jams.partial().optional(),
  stuck: sections.stuck.partial().optional(),
  nudge: sections.nudge.partial().optional(),
  catchUp: sections.catchUp.partial().optional(),
  reserve: sections.reserve.partial().optional(),
  helicopter: sections.helicopter.partial().optional(),
  wreck: sections.wreck.partial().optional(),
  roadblock: sections.roadblock.partial().optional(),
  learn: sections.learn.partial().optional(),
  bust: sections.bust.partial().optional(),
  hunt: sections.hunt.partial().optional(),
  escape: sections.escape.partial().optional(),
});

type Numbers = { [K in keyof typeof sections]: z.infer<(typeof sections)[K]> };

/** How many heats a chase can reach. */
export function heatLevels(tuning: Pick<Numbers, 'heat'>): number {
  return tuning.heat.afterSec.length + 1;
}

/** The entry for `heat` in a list by heat; the last one also counts for the heats above it. Before a chase is hot it is at heat 1. */
export function atHeat<T>(list: readonly T[], heat: number): T {
  return list[Math.min(Math.max(1, heat), list.length) - 1];
}

/** One difficulty's numbers: the file's own, with those its `tiers` entry gives in their place. */
export function policeTierNumbers<T extends Numbers & { tiers: Record<string, object | undefined> }>(tuning: T, tier: string): T {
  const out: Record<string, unknown> = { ...tuning };
  for (const [section, numbers] of Object.entries(tuning.tiers[tier] ?? {})) out[section] = { ...(out[section] as object), ...numbers };
  return out as T;
}

/** How many of each special car a game can ever need out at once, whatever the difficulty and the heat. */
export function reservePool<T extends Numbers & { tiers: Record<string, object | undefined> }>(tuning: T): Map<string, number> {
  const pool = new Map<string, number>();
  for (const numbers of [tuning, ...Object.keys(tuning.tiers).map((tier) => policeTierNumbers(tuning, tier))])
    for (const { prefab, cars } of numbers.reserve.units) pool.set(prefab, Math.max(pool.get(prefab) ?? 0, ...cars));
  return pool;
}

/** What is wrong with one difficulty's numbers by heat. */
function heatFaults(n: Numbers): { path: (string | number)[]; message: string }[] {
  const levels = heatLevels(n);
  const faults: { path: (string | number)[]; message: string }[] = [];
  const { afterSec, hitAfterSec, cops } = n.heat;
  for (const [key, list] of Object.entries({ afterSec, hitAfterSec, cops })) {
    if (list.length !== levels - 1) faults.push({ path: ['heat', key], message: 'afterSec, hitAfterSec and cops need the same number of entries' });
    if (list.some((v, i) => i > 0 && v < list[i - 1])) faults.push({ path: ['heat', key], message: 'each heat takes at least as much as the one before' });
  }
  const lists: [string[], readonly unknown[]][] = [
    [['dispatch', 'cars'], n.dispatch.cars],
    [['lose', 'hiddenSec'], n.lose.hiddenSec],
    [['chase', 'heatFactor'], n.chase.heatFactor],
    [['chase', 'flank', 'leadSec'], n.chase.flank.leadSec],
    [['chase', 'flank', 'sideM'], n.chase.flank.sideM],
    [['front', 'swingShare'], n.front.swingShare],
    [['front', 'ramShare'], n.front.ramShare],
    [['intercept', 'cars'], n.intercept.cars],
    [['corner', 'gripShare'], n.corner.gripShare],
    [['corner', 'misjudgeShare'], n.corner.misjudgeShare],
    ...n.reserve.units.map((u, i): [string[], readonly unknown[]] => [['reserve', 'units', String(i), 'cars'], u.cars]),
  ];
  for (const [path, list] of lists) if (list.length > levels) faults.push({ path, message: `there are only ${levels} heats` });
  const heats: [(string | number)[], number][] = [
    [['team', 'minHeat'], n.team.minHeat],
    [['front', 'minHeat'], n.front.minHeat],
    [['chase', 'flank', 'minHeat'], n.chase.flank.minHeat],
    [['helicopter', 'minHeat'], n.helicopter.minHeat],
    [['roadblock', 'minHeat'], n.roadblock.minHeat],
    ...n.roadblock.tighter.map((t, i): [(string | number)[], number] => [['roadblock', 'tighter', i, 'heat'], t.heat]),
  ];
  for (const [path, heat] of heats) if (heat > levels) faults.push({ path, message: `there are only ${levels} heats` });
  if (n.roadblock.tighter.some((t, i, all) => i > 0 && t.heat <= all[i - 1].heat)) faults.push({ path: ['roadblock', 'tighter'], message: 'from the lowest heat to the highest' });
  return faults;
}

/** How the police notice, chase, lose and look for the player. The game reads the one with id `default`. */
export const PoliceTuning = z
  .strictObject({
    ...header(ContentFormat.PoliceTuning),
    ...sections,
    tiers: z.partialRecord(z.enum(DIFFICULTY_TIERS), TierNumbers).describe('by difficulty: numbers that take the place of those above; a difficulty that is not here plays by those above'),
  })
  .superRefine((tuning, ctx) => {
    for (const fault of heatFaults(tuning)) ctx.addIssue({ code: 'custom', ...fault });
    for (const tier of DIFFICULTY_TIERS) {
      if (!tuning.tiers[tier]) continue;
      for (const { path, message } of heatFaults(policeTierNumbers(tuning, tier))) ctx.addIssue({ code: 'custom', path: ['tiers', tier, ...path], message });
    }
  });
export type PoliceTuning = z.infer<typeof PoliceTuning>;

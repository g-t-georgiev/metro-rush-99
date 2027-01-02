import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';
import { Passing } from './passing';
import { WayRules } from './ways';

/** From the least to the most. */
const Between = z.tuple([Positive, Positive]).refine(([lo, hi]) => lo <= hi, 'from the least to the most');

/** How street racers and race rivals drive and get past cars. The game reads the one with id `default`. */
export const RacerTuning = z.strictObject({
  ...header(ContentFormat.RacerTuning),
  pass: Passing.describe('cars in the way of a street racer'),
  ways: WayRules.extend({
    sideMs: Positive.describe('they move over this fast, m/s, and count on it'),
    tight: z.object({
      ms: Positive.describe('this slowly, m/s'),
      roomM: Positive.describe('with this much room, m'),
      lookSec: Positive.describe('looking this far ahead, s'),
      stepSec: Positive.describe('in steps of this, s'),
    }).describe('hardly moving and with no way free, they also take a gap that is only just wide enough'),
    roomSec: z.number().min(0).describe('they leave others so much more room, m, for each m/s they are fast'),
  }).describe('how racers and rivals choose their place beside the racing line'),
  route: z
    .strictObject({
      reachM: Positive.describe('a junction this near is reached, m'),
      reachSec: NonNegative.describe('or as near as they get in this long, s'),
      turnRoundM: NonNegative.describe('turning round costs them as much as this many metres of road'),
      turnRoundRaisedM: NonNegative.describe('and on a raised road, between its rails, as this many,'),
      missedM: Positive.describe('further than this from their way, m,'),
      levelM: Positive.describe('or this far above or below it, m,'),
      besideM: Positive.describe('or beside a ramp, this far from the middle of it, m,'),
      missedSec: NonNegative.describe('for this long, s, and not coming back, they plan another from where they are'),
      sameSpotM: Positive.describe('wedged again no further than this from the last time, m,'),
      otherWayM: NonNegative.describe('they leave by another road, unless that is this much longer, m'),
    })
    .describe('keeping to the way they planned'),
  line: z
    .strictObject({
      pointsPerStep: z.number().int().min(1).max(100).describe('a street racer\'s next stretch of line (some 65 points) is worked out this many points a step, so that no single step takes long'),
      swingM: Positive.describe('it swings out for a bend over about this many metres, and is in the middle of the road else'),
      walkerM: NonNegative.describe('the strip beside the road that a racing line may use (`besideM` in the driving rules) is left alone with anyone on foot this near to it, m'),
      aimSec: Positive.describe('they steer for the place on it they reach in this long, s,'),
      aimMinM: Positive.describe('at least this far ahead, m,'),
      aimPerMissM: NonNegative.describe('and this much further for each metre they are off it'),
      oncoming: z
        .strictObject({
          lookSec: Positive.describe('this long before they would meet, s'),
          roomM: NonNegative.describe('leaving this much between them, m'),
        })
        .describe('they keep to the right for a car that comes the other way'),
      reactSec: NonNegative.describe('they slow down and speed up for what is this far ahead, s'),
    })
    .describe('following a racing line; rivals and street racers alike'),
  standoff: z
    .strictObject({
      longerBy: Positive.min(1).describe('two cars that run into each other again back off and wait this many times as long,'),
      longest: z.number().int().min(0).max(5).describe('and again, up to so many times'),
      goneM: Positive.describe('nobody waits for a car this far off, m'),
      patience: z.number().int().min(0).describe('behind one there is no way past they wait so many times before they back off'),
      behindM: NonNegative.describe('and not at all with a car this near behind them, m'),
    })
    .describe('two cars nose to nose; the first time goes by `standing`'),
  standing: z
    .strictObject({
      belowMs: Positive.describe('a car slower than this stands in the way, m/s'),
      pass: Passing.describe('how they get past it'),
      noseM: Positive.describe('nose to nose with it is this near, m;'),
      backAfterSec: Positive.describe('after this long, s,'),
      backSec: Positive.describe('they back off for this long, s, stopping and changing gear included, and go round'),
      ahead: z
        .strictObject({
          everyM: Positive.min(0.2).describe('they try a place on the road every so many metres'),
          mostM: Positive.max(12).describe('up to so far on either side of the one they want, m;'),
          roomM: NonNegative.describe('and so much more room than they have to keep, m, makes a place a good one;'),
          lookM: NonNegative.describe('they look at least this far, m, however slow they are,'),
          everySteps: Positive.int().max(12).describe('once every so many steps,'),
          drives: Positive.int().max(12).describe('driving at most so many ways past everybody each time,'),
          tightMs: Positive.describe('they drive this slowly, m/s, through a gap that is only just wide enough,'),
          nearM: Positive.describe('and only this near to the player, m, where it can be seen'),
        })
        .describe('how racers look for another way when a car stands on theirs, driving each in their head'),
      player: z
        .strictObject({
          belowMs: Positive.describe("the player's car stands when slower than this, m/s,"),
          stillSec: NonNegative.describe('and for this long after, s, so that one that gets pushed still counts'),
          brakeMs2: Positive.describe('they brake for it this hard, m/s²,'),
          reactSec: NonNegative.describe('allowing for this much time to react, s'),
          steerSec: NonNegative.describe('and this long, s, for the car to follow the wheel'),
          roomM: NonNegative.describe('their way has to stay this clear of it, m,'),
          roomSec: NonNegative.describe('and this much more for each m/s they do, s,'),
          gapM: NonNegative.describe('or they stop this much short of that, m'),
          backAfterSec: Positive.describe('held in front of it for this long, s, they back off for room to swing out,'),
          behindM: Positive.describe('with this much free behind them, m'),
        })
        .describe("how street racers keep from pushing the player's standing car"),
    })
    .describe("race rivals and a car that stands on their line, the player's too"),
  race: z
    .strictObject({
      grip: Positive.describe('they plan their bends for this much grip; 1 is dry asphalt'),
      brakeMs2: Positive.describe('and to brake this hard, m/s²'),
      cornerMs2: Positive.describe('they corner this hard, m/s², times what the difficulty and their character say'),
      mostCornering: Positive.describe('which together never come to more than this'),
      packM: Positive.describe('within this of another car they keep to lanes of their own, m'),
      packShare: Unit.describe('and this much of the way over to it when side by side'),
      slip: z
        .strictObject({
          fromMs: Positive.describe('a bend counts if they have to slow down by this much for it, m/s,'),
          apartM: Positive.describe('and the last one that did was this far back, m'),
          pressedM: Positive.describe('someone this near behind them, m,'),
          pressedTimes: Positive.min(1).describe('makes it this many times as likely'),
          lateBy: Positive.min(1).max(1.5).describe('they come in this many times too fast,'),
          lateSec: Positive.describe('for this long, s,'),
          wideM: NonNegative.describe('this far to the outside, m,'),
          lostBy: Positive.max(1).describe('and then do only this much of the speed the bend allows, and no more than they got down to,'),
          leastMs: Positive.describe('but not under this, m/s,'),
          lostSec: Positive.describe('for this long once they stop slowing down, s'),
        })
        .describe('getting a bend wrong; how often is up to the character'),
      turnQueue: z
        .strictObject({
          fromM: Positive.describe('this far before a turn back at a checkpoint, m, they fall in one after another'),
          gapM: NonNegative.describe('with this much air between them, m'),
        })
        .describe('where the course goes back the way it came'),
      oncoming: z
        .strictObject({
          lookSec: Positive.describe('they brake for a car they would meet within this long, s,'),
          roomM: NonNegative.describe('or pass with less air than this, m,'),
          leastMs: Positive.describe('but never slow down to less than this for it, m/s'),
        })
        .describe('cars that come at them or drive across their way'),
      detour: z
        .strictObject({
          afterSec: Positive.describe('one that has got no further for this long, s, drives to its next checkpoint by road,'),
          awayM: Positive.describe('until it is this far from there, m,'),
          onLineM: Positive.describe('and this near to the race line again, m,'),
          mostSec: Positive.describe('but if it takes longer than this, s, it counts as lost'),
        })
        .describe('pushed off the line, or below it'),
      squeeze: z
        .strictObject({
          nearM: Positive.describe("this near to the player's standing car, m,"),
          awayM: Positive.describe('and no further off than this since, m,'),
          afterSec: Positive.describe('for this long, s, they squeeze past it, even if that takes a push'),
        })
        .describe('one that finds no way round the player, so that none is ever stuck'),
      lost: z
        .strictObject({
          gainM: Positive.describe('a rival that gets no more than this further along the course, m,'),
          afterSec: Positive.describe('for this long, s, is put back on the line where nobody sees it,'),
          againSec: Positive.describe('or tries again after this long, s,'),
          clearM: Positive.describe('this far from any other car, m,'),
          speedMs: NonNegative.describe('and goes on at this speed, m/s'),
        })
        .refine((l) => l.againSec <= l.afterSec, 'againSec is longer than afterSec')
        .describe('getting stuck, as beside a ramp'),
    })
    .describe('rivals in a race; how good they are is up to the difficulty'),
  rollOut: z
    .strictObject({
      firstM: Positive.describe('the first one drives this far on, m'),
      gapM: Positive.describe('each one after it stops this much sooner, m'),
      endM: NonNegative.describe('and none nearer to the end of the road than this, m'),
      speedMs: Positive.describe('no faster than this, m/s'),
      brakeMs2: Positive.describe('stopping this gently, m/s²'),
    })
    .describe('rivals past the finish'),
  street: z
    .strictObject({
      fewest: z.number().int().min(1).describe('at least this many drive round,'),
      most: z.number().int().min(1).describe('and at most this many'),
      topShare: Positive.describe("this share of their car's top speed, times their character's, is as fast as they go,"),
      topMs: Between.describe('but in this range, m/s'),
      grip: Positive.describe('they plan their bends for this much grip; 1 is dry asphalt,'),
      brakeMs2: Positive.describe('and to brake this hard, m/s²'),
      confidence: Positive.describe('they use this share of that grip'),
      confidenceSkill: NonNegative.describe('and this much more for each point of cornering their character has'),
      aggression: NonNegative.describe('how readily they pull out to pass, 1 is as a rival on normal'),
      aggressionSkill: NonNegative.describe('and this much more for each point of aggression'),
      nextM: Positive.describe('this near to where they are going, m, they pick the next place, so as to know the bends to come'),
      cornerMs2: Positive.describe('off their line they corner this hard, m/s²,'),
      cornerSkillMs2: NonNegative.describe('and this much harder for each point of cornering'),
      onLineM: NonNegative.describe('further than this from the middle of the road after a bend, m,'),
      backAimM: Positive.describe('they steer for a point on it at least this far ahead, m,'),
      backAimSec: NonNegative.describe('and as far as they get in this long, s'),
      offRoadM: NonNegative.describe('further than this beside the road, m,'),
      offRoadMs: Positive.describe('they go no faster than this until they are back on it, m/s'),
    })
    .refine((s) => s.fewest <= s.most, 'fewest is more than most')
    .describe('street racers out in the city'),
  duel: z
    .strictObject({
      offerM: Positive.describe('one this near can be challenged, m'),
      nearShare: Positive.describe("the finish is at least this share of half the city's width away,"),
      nearM: Between.describe('but in this range, m'),
      farShare: Positive.describe('and at most this share'),
      farM: Between.describe('but in this range, m'),
      finishM: Positive.describe('whoever is first this near it wins, m'),
      giveUpSec: Positive.describe('after this long the player has lost, s'),
      resultSec: Positive.describe('the result shows for this long, s'),
      pace: Positive.describe('times its usual speed on ordinary roads'),
      topSpeed: Positive.describe('and at most, on the line it plans'),
      grip: Positive.describe('it plans its bends for this much grip; 1 is dry asphalt,'),
      brakeMs2: Positive.describe('and to brake this hard, m/s²'),
      confidence: Positive.describe('it uses this share of that grip'),
      confidenceSkill: NonNegative.describe('and this much more for each point of cornering'),
      cornerMs2: Positive.describe('it corners this hard, m/s²,'),
      cornerSkillMs2: NonNegative.describe('and this much harder for each point of cornering'),
      aggression: NonNegative.describe('how hard it fights for its place, 1 is as a rival on normal'),
      aggressionSkill: NonNegative.describe('and this much more for each point of aggression'),
      online: z
        .strictObject({
          inviteM: Positive.describe('another player this near can be asked, m'),
          lagM: NonNegative.describe('the server allows this much more, as cars move on while a message travels, m'),
          answerSec: Positive.describe('they have this long to answer, s'),
          againSec: NonNegative.describe('after a no, or no answer, the same player cannot be asked by the same one for this long, s'),
          countSec: Positive.describe('the count before the race, while both drive on, s'),
          jumpM: Positive.describe('a car put this much nearer to the finish other than by driving has lost, m'),
        })
        .describe('a race between two players who met on the road; its finish and its longest time are those above'),
    })
    .describe('a race against a street racer or another player'),
  among: z
    .strictObject({
      everySec: Between.describe('from one race to the next, s'),
      tryAgainSec: Positive.describe('with nobody fit for one, they look again after this long, s'),
      seenM: Positive.describe('they start no further than this from the player, m,'),
      nearM: Positive.describe('and this near to each other, m'),
      thirdShare: Unit.describe('so many of the races are between three, if there is a third; the others between two'),
      leaveFree: z.number().int().min(1).describe('at least this many street racers are left for the player to challenge'),
      wayM: Between.describe('the finish is this far off, as the crow flies, m'),
      gather: z
        .strictObject({
          joinM: Positive.describe('their ways have to become one within this much road, m'),
          waitPace: Positive.max(1).describe('whoever is ahead drives at this share of its pace'),
          togetherM: Positive.describe('until they are all this near to each other, m; then they race'),
          mostSec: Positive.describe('if that takes longer than this, s, nothing comes of it'),
        })
        .describe('closing up on the way'),
      mostSec: Positive.describe('a race is over after this long, s'),
      afterFirstSec: NonNegative.describe('and this long after the first one is there, s'),
    })
    .describe('races that street racers have among themselves; they drive as in a duel, and the finish is as near as there'),
});
export type RacerTuning = z.infer<typeof RacerTuning>;

import { z } from 'zod';
import { NonNegative, Positive, Unit } from './common';

/** How a driver chooses between the ways open to it: how far it looks, which it tries, and what each thing on one costs. The cheapest way is taken. */
export const WayRules = z.strictObject({
  lookSec: Positive.max(4).describe('it drives each way this far ahead in its head, s,'),
  stepSec: Positive.max(0.12).describe('in steps of this, s'),
  everySteps: z.number().int().min(1).max(6).describe('looks once in so many steps of the game'),
  calmSteps: z.number().int().min(1).max(12).describe('and once in so many while nothing is on its way'),
  jumpM: Positive.describe('but at once when where it is going has moved further than this since, m'),
  sidesM: z.array(Positive).min(1).max(6).describe('tries these places beside its way, m, either side'),
  aimM: Positive.describe('and is over there this far on, m,'),
  aimSec: Positive.describe('or after this long, s, whichever is further'),
  slower: z.array(Unit).max(3).describe('with no way free it tries the best ones at these shares of its speed'),
  holdSec: NonNegative.describe('stays with a way beside its own for this long while that is free, s'),
  roomM: NonNegative.describe('leaves this much room to other cars, m'),
  postRoomM: NonNegative.describe('and this much to lamp posts and signals, m'),
  gapM: NonNegative.describe('stops this far short of what it cannot get round, m'),
  brakeMs2: Positive.describe('brakes this hard for what is on the way it takes, m/s²'),
  eyesSec: NonNegative.describe('on a way found free its eyes still see what is nearer than this, s, and brake and steer for it'),
  sideCost: NonNegative.describe('what it costs to go beside its way, per metre'),
  changeCost: NonNegative.describe('to go elsewhere than until now, per metre'),
  slowerCost: NonNegative.describe('to go slower, per m/s'),
  carCost: NonNegative.describe('to hit a car at 10 m/s; twice as fast is four times that'),
  wallCost: NonNegative.describe('a wall'),
  postCost: NonNegative.describe('a lamp post or signal'),
  personCost: NonNegative.describe('to pass close by somebody on foot'),
  offRoadCost: NonNegative.describe('to leave the road'),
  contactGain: NonNegative.describe('what hitting the player is worth to one who means to'),
});
export type WayRules = z.infer<typeof WayRules>;

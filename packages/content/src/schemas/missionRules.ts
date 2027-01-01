import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

/** What every mission of a kind goes by, unless the mission in the level says otherwise. The game reads the one with id `default`. */
export const MissionRules = z.strictObject({
  ...header(ContentFormat.MissionRules),
  checkpointRadiusM: Positive.describe('a checkpoint without a radius of its own is this wide, m from its middle'),
  anyOrder: z
    .strictObject({ switchShare: Unit.describe('the arrow changes to another checkpoint once that is this share of the way to the one it points at') })
    .describe('events whose checkpoints may be taken in any order'),
  slalom: z
    .strictObject({
      missedSec: Positive.describe('a gate missed adds this much to the clock, s'),
      sideM: NonNegative.describe('each gate stands this far off the middle line, in turn right and left, m; a row can give its own'),
      openM: Positive.describe('from cone to cone, m; a row can give its own'),
      streetM: Positive.describe('a car that comes past a gate within this counts as having missed it; further off it is in another street, m'),
    })
    .describe('rows of narrow gates between cones'),
  pit: z
    .strictObject({ radiusM: Positive.describe('a pit gate without a radius of its own is this wide, m from its middle') })
    .describe('gates that repair the car and fill its nitro'),
  resultNote: z
    .strictObject({
      minSec: NonNegative.describe('it stays at least this long, s'),
      driveOffM: NonNegative.describe('and until the player is this far on, m'),
    })
    .describe('the result of an event on the screen'),
  delivery: z.strictObject({
    fragility: Positive.describe('damage to the car, times this, is damage to the cargo; a mission can give its own'),
  }),
  escape: z.strictObject({
    cops: z.number().int().min(1).describe('how many are after the player; a mission can give its own'),
    clearSec: Positive.describe('with nobody after them for this long they got away, s; a mission can give its own'),
    graceSec: NonNegative.describe('which counts from this long after the start, s'),
  }),
  arrest: z
    .strictObject({
      rangeM: Positive.describe('a cop who chases and sees the player from this near, m,'),
      speedMs: Positive.describe('while they are slower than this, m/s,'),
      holdSec: Positive.describe('for this long makes the arrest, s'),
    })
    .describe('being caught in a mission that this ends; the police file has the numbers for a restart nearby'),
  tail: z.strictObject({
    lostSec: Positive.describe('too far behind for this long and the car is lost, s'),
    spottedSec: Positive.describe('too close for this long and the player is spotted, s'),
    stopSec: NonNegative.describe('the car waits at each of its stops this long, s'),
    waitPace: Unit.describe('and drives at this share of its speed while the player is far behind'),
    cornerMs2: Positive.describe('it corners this hard, m/s²'),
  }),
  stunt: z
    .strictObject({
      airPointsPerSec: NonNegative.describe('points a second in the air'),
      airMinSec: NonNegative.describe('after this long; less is a bump in the road, s'),
      landingPointsPerSec: NonNegative.describe('for landing a jump over a second long, points for each second of it'),
      driftPointsPerSec: NonNegative.describe('points a second of drifting at 20 m/s; more when faster'),
      chainPerSec: NonNegative.describe('all points are multiplied by the chain, which grows by this much each second of stunting'),
      chainMax: Positive.min(1).describe('up to this'),
      chainGapSec: Positive.describe('without a stunt for this long it ends, s'),
      crashMs: Positive.describe('and so it does on a hit this hard, m/s'),
    })
    .describe('points for jumps and drifts'),
});
export type MissionRules = z.infer<typeof MissionRules>;

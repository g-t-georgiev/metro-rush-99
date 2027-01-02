import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

/** No difficulty asks for longer hiding than this, so that a mission's time limit can be checked without knowing them. */
export const MAX_HIDE_SEC = 120;

const CatchUpHelp = z
  .strictObject({
    fromM: Positive.describe('from this far behind the player on, m,'),
    fullM: Positive.describe('and all of it from here on, m'),
    engine: NonNegative.max(0.35).describe('engine power goes up by up to this share,'),
    grip: NonNegative.max(0.25).describe('grip by this,'),
    topSpeed: NonNegative.max(0.25).describe('and top speed by this'),
  })
  .refine((h) => h.fullM > h.fromM, { message: 'has to be further than fromM', path: ['fullM'] });
export type CatchUpHelp = z.infer<typeof CatchUpHelp>;

/**
 * One difficulty level (`content/catalog/difficulty/<level>.json`): how much
 * time events give, what a crash costs and how the race rivals drive. What the
 * police do on it is under `tiers` in `content/catalog/police/default.json`.
 */
export const DifficultyLevel = z.strictObject({
  ...header(ContentFormat.Difficulty),
  name: z.string().min(1).max(20),
  description: z.string().min(1).max(160),
  timeFactor: Positive.describe('times the base time limit of an event that gives one number for every level'),
  damageFactor: Positive.min(0.65).max(1.35).describe("times the damage a hit does to the player's car; the server takes no more or less than this range"),
  hideSec: Positive.max(MAX_HIDE_SEC).describe('in a mission to stay hidden, this long out of the police\'s sight wins it, s'),
  makeWay: z
    .strictObject({
      honkM: Positive.describe('drivers right ahead who hear the player honk this near pull over, m'),
      aheadSec: Positive.describe('or see the player come up on them, this long before they would meet, s'),
      signalSec: NonNegative.describe('they signal for this long before they move, s'),
    })
    .describe('how readily drivers make way for the player'),
  cars: z
    .strictObject({
      parked: NonNegative.describe('times how full the curbs are at that time of day (street rules, `parked.share` and `parked.cars`)'),
      moving: NonNegative.describe('times the number of moving cars at that time of day (street rules, `moving`)'),
    })
    .describe('how full the streets are; 1 is as the street rules say'),
  people: NonNegative.describe('times how many of the walkers are out at that time of day (people tuning, `around.out`)'),
  street: z
    .strictObject({
      topSpeed: Positive.describe('times their own speed'),
      cornering: Positive.max(1.35).describe('times the grip they trust in a bend'),
    })
    .describe('street racers, on their own and against the player'),
  rivals: z.strictObject({
    topSpeedFactor: Positive.describe("times the rival car's own race speed"),
    steadied: z.boolean().describe('their cars are held a little against sliding'),
    levelM: Positive.describe('within this far of the player they simply race, m'),
    behindFullM: Positive.describe('this far behind the player they try their hardest, m'),
    aheadFullM: Positive.describe('this far ahead of the player they ease off the most, m'),
    aggression: Positive.describe('how readily they pull out to overtake; 1 is plain racing'),
    cornering: Positive.max(1.35).describe('times the grip in the racer tuning they trust in a bend; tires hold more than that'),
    corneringSpread: Unit.describe('and how much that goes up behind the player and down ahead of them'),
    braking: Positive.describe('how early they brake for a bend: above 1 earlier, below 1 later'),
    throttle: Unit.describe('share of full throttle they use level with the player'),
    throttleEase: Unit.describe('and how much less well ahead of them'),
    slowDown: Unit.describe('far ahead and away from the player, top speed goes down by up to this share'),
  }),
  help: z
    .strictObject({
      rivals: CatchUpHelp.describe('rivals of a race, by how far they are behind along the course'),
      racers: CatchUpHelp.describe('a street racer who races the player, by how much further they have to the finish'),
      police: CatchUpHelp.describe('cops who follow the player, as long as any of them sees the player'),
    })
    .describe('what a car gets that is far behind, and only while the player cannot see it'),
});
export type DifficultyLevel = z.infer<typeof DifficultyLevel>;

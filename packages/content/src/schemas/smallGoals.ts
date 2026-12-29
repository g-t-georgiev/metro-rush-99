import { z } from 'zod';
import { Id, Positive } from './common';

const Count = z.number().int().min(1);

/**
 * Something more to try in an event, never needed to win it. Won along with
 * it, it is ticked off for good. An event has at most one of each type: the
 * type is what a finished one is saved under.
 */
export const SmallGoal = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('clean'), maxDamage: Positive.max(99).describe('the car may take this much damage, % of a sound car') }),
  z.strictObject({ type: z.literal('speed'), kmh: Count.describe('the speed to reach, km/h') }),
  z.strictObject({ type: z.literal('stunts'), points: Count.describe('points for jumps and drifts, as in a stunt show') }),
  z.strictObject({ type: z.literal('smash'), count: Count.describe('things to smash on the way') }),
  z.strictObject({ type: z.literal('no-nitro') }),
  z.strictObject({ type: z.literal('lead'), at: Id.describe('the checkpoint to pass first of all, the first time round; not the finish') }),
]);
export type SmallGoal = z.infer<typeof SmallGoal>;
export type SmallGoalType = SmallGoal['type'];

/** More of them would not fit beside the result. */
export const MAX_SMALL_GOALS = 3;

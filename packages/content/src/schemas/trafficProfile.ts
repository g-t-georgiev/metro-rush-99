import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, prefabBase, Unit } from './common';

/**
 * How one type of traffic drives. The traffic controller is the same for every
 * car; what a bus does differently from a hatchback is in here. A vehicle names
 * its profile in `ai.trafficProfile`, and the others drive by `default`.
 */
export const TrafficProfile = z.strictObject({
  ...header(ContentFormat.TrafficProfile),
  ...prefabBase,
  speed: z.strictObject({
    cruiseMs: Positive.describe('m/s on an open road, for a vehicle whose own file gives none'),
    fastRoadFactor: Positive.min(1).describe('how far above its cruise it goes where the speed limit allows'),
  }),
  turning: z.strictObject({
    gripAccel: Positive.describe('sideways grip it has: how tightly it can steer at speed, m/s²'),
    cornerAccel: Positive.describe('sideways push it plans its corner speed for, m/s²'),
    brakeAccel: Positive.describe('how hard it brakes for a corner, m/s²'),
    tightRightMs: Positive.describe('fastest it takes a sharp right turn, m/s'),
    swingM: NonNegative.max(4).describe('how far wide of its lane it comes out of a right turn, m, as a long vehicle has to; it never swings out before one. One that does also turns in early enough for its tightest circle'),
  }),
  lane: z.strictObject({
    returnMs: Positive.describe('fastest it drives while it is on the wrong side of a two-way road, m/s'),
    returnAimM: Positive.min(4).describe('how far ahead in its own lane it steers for then, m: nearer is a sharper way back'),
    noseM: Positive.describe('a car that faces it this near its nose there, m, and it backs off to swing round'),
  }),
  gap: z.strictObject({
    lookAheadM: Positive.describe('how far ahead it looks for other vehicles, m'),
    queueM: Positive.describe('kept to the car in front, middle to middle, m'),
    tailM: NonNegative.describe('left to the tail of a car standing across the lane, m'),
    playerM: Positive.describe('left to the tail of the player\'s car waiting at a light, m: enough to steer out from behind it later'),
  }),
  swerve: z.strictObject({
    afterPlayerSec: Positive.describe('waits this long behind the parked player before pulling out, away from junctions'),
    afterGreenSec: Positive.describe('and this long near a junction, once the light is green'),
    afterTrafficSec: Positive.describe('waits this long behind a stuck car before pulling out'),
    durationSec: Positive.describe('how long a pull-out lasts'),
    speedFactor: Unit.describe('part of its cruise it passes at'),
    offsetM: Positive.describe('how far left of its lane it pulls out, m; on a narrower street only to the middle of the other half'),
    sideM: Positive.describe('room it keeps to the side of the player\'s standing car, m'),
    curbM: NonNegative.describe('and to the edge of the road, m'),
    backM: Positive.describe('too near to swing out, it backs up this far at the most, m'),
    backMs: Positive.describe('how fast it backs then, m/s'),
    fedUpSec: Positive.describe('it goes round only where it is back in its lane before the stop line; after this long, s, behind the player standing at a light it may end in the junction. Of the time at red only so much counts that afterGreenSec of green are still needed'),
    aheadSec: Positive.describe("the player's car having stood for this long, s, it goes round it without stopping behind it first,"),
    aheadM: Positive.describe('from this far on, m, where the way is free'),
  }),
  honk: z.strictObject({
    pitch: Positive.max(3).describe('horn pitch; 1 is a car, lower is deeper'),
    patience: Positive.max(5).describe('times as long as a car driver before honking at a hold-up'),
  }),
  /** What counts against a way on at a junction. A way with cost c is taken 1 / (1 + c) as often as a free one: never ruled out. */
  routing: z.strictObject({
    overKerbCost: NonNegative.describe('for each metre its body would cut over the kerb in the turn'),
    railCost: NonNegative.describe('for a turn on a raised road in which its body would touch a rail'),
    turnBackCost: NonNegative.describe('for a short link that leads straight back the way it came'),
  }),
});
export type TrafficProfile = z.infer<typeof TrafficProfile>;

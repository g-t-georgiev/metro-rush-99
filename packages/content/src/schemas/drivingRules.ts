import { z } from 'zod';
import { ContentFormat, DRIVER_KINDS, type DriverKind } from '../kinds';
import { header, NonNegative, prefabBase } from './common';

const Minds = z.boolean();

/** Who follows a way by road as they see fit: none of this is made for them. */
const NO_LANE = { brakesForPeople: false, keepsLane: false, givesWay: false, keepsJunctionsClear: false } as const;
const NO_MANNERS = { ...NO_LANE, stopsAtRed: false, stopsForDrawbridge: false } as const;
/** Who steers by the middle of the road, or by a lane. */
const ON_THE_ROAD = { besideM: 0 } as const;

/** What is so for a kind of driver whatever its file says, as its driving is made that way, and why. */
const SETTLED: Record<DriverKind, { readonly is: Readonly<Record<string, unknown>>; readonly why: string }> = {
  traffic: { is: { ...ON_THE_ROAD, oneWay: 'never', shortcuts: 'never' }, why: 'traffic goes from junction to junction by the ways that are allowed' },
  patrol: { is: { ...ON_THE_ROAD, oneWay: 'never', shortcuts: 'never' }, why: 'a patrol goes from junction to junction by the ways that are allowed' },
  'off-duty': {
    is: { ...NO_LANE, ...ON_THE_ROAD },
    why: 'a cop who gave up a chase follows no lane until back on patrol',
  },
  chase: { is: { ...NO_MANNERS, ...ON_THE_ROAD }, why: 'a cop in a chase only looks for a way through' },
  hunt: { is: { ...NO_MANNERS, ...ON_THE_ROAD }, why: 'a cop on a hunt only looks for a way through' },
  racer: { is: NO_MANNERS, why: 'a street racer follows a racing line along its way by road' },
  rival: { is: NO_MANNERS, why: 'a rival follows a racing line' },
  tail: { is: { ...NO_MANNERS, ...ON_THE_ROAD, shortcuts: 'never' }, why: 'the car to follow goes by road from stop to stop' },
};

/**
 * What one kind of driver minds on the road (`content/catalog/driving/<id>.json`).
 * How it drives there (its speeds, gaps and patience) is in the traffic
 * profiles and in the police and racer tuning. A car goes by the rules of what
 * it is doing now: a cop on patrol stops at red, the same cop in a chase does not.
 */
export const DrivingRules = z
  .strictObject({
    ...header(ContentFormat.DrivingRules),
    id: z.enum(DRIVER_KINDS),
    ...prefabBase,
    description: z.string().min(1).max(200),
    stopsAtRed: Minds.describe('stops at red and amber lights; who does not drives as if all of them were green'),
    stopsForDrawbridge: Minds.describe('stops short of the drawbridge while it is up or about to go up'),
    brakesForPeople: Minds.describe('stops short of people who cross the road'),
    oneWay: z.union([z.literal('never'), z.number().min(1)]).describe('"never" drives against a one-way road, or counts each meter of one as so many: 1 minds them no more than any other'),
    keepsLane: Minds.describe('gets into the lane its next turn is made from, and back to its own side of the road when it came off it'),
    givesWay: Minds.describe('lets others go first at junctions without lights and where it joins a bigger road'),
    keepsJunctionsClear: Minds.describe('waits until nobody is in its way on a junction, and behind it there is room, before it drives onto it'),
    besideM: NonNegative.describe('its racing line may use this much of the curb, sidewalk or grass beside the road, m, where it is dry, level and clear'),
    shortcuts: z.union([z.literal('never'), NonNegative]).describe('takes a shortcut drawn on the map (`roads.shortcuts` of the level) that saves at least so many meters, or "never" one'),
  })
  .superRefine((rules, ctx) => {
    const { is, why } = SETTLED[rules.id];
    for (const [key, value] of Object.entries(is)) {
      if (rules[key as keyof typeof rules] !== value) ctx.addIssue({ code: 'custom', path: [key], message: `has to be ${JSON.stringify(value)} for "${rules.id}": ${why}` });
    }
  });
export type DrivingRules = z.infer<typeof DrivingRules>;

import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

/** What all drivers and walkers in the streets go by, whatever they drive. The game reads the one with id `default`. */
export const StreetRules = z.strictObject({
  ...header(ContentFormat.StreetRules),
  signals: z
    .strictObject({
      greenSec: Positive.describe('green for this long, s'),
      amberSec: Positive.describe('then amber, s'),
      allRedSec: NonNegative.describe('then red both ways, s, before the other way gets its green'),
    })
    .describe('traffic lights'),
  makeWay: z
    .strictObject({
      minSpeedMs: Positive.describe('without a honk only for a player at least this fast, m/s'),
      closingMs: Positive.describe('and faster than them by this, m/s'),
      overlapM: NonNegative.describe('in the way are only cars the player would touch or miss by less than this, m'),
      centerM: NonNegative.describe('a player no further to one side than this is straight behind: they go right, else left, m'),
      forSec: Positive.describe('aside for this long, s, and until the player is past'),
      pace: Unit.describe('once aside, at this share of their usual pace'),
      backMs: Positive.describe('back to their lane at up to this, m/s'),
      againSec: NonNegative.describe('and not again for this long, s'),
      curbM: NonNegative.describe('up to this far over the curb, m'),
      maxShiftM: Positive.describe('but never further aside than this, m'),
      peopleM: NonNegative.describe('nor within this of somebody on foot, m'),
    })
    .describe('pulling over for the player; how soon is under `makeWay` of the difficulty'),
  jam: z
    .strictObject({
      afterSec: Positive.describe('a driver who has stood at a green light for this long, s,'),
      clearSec: Positive.describe('drives on without minding the junction for this long, s'),
    })
    .describe('cars that block each other'),
  horn: z
    .strictObject({
      oncomingSec: NonNegative.describe('someone coming at them on their side, for this long, s'),
      playerSec: NonNegative.describe('the player in their way, s'),
      queueSec: NonNegative.describe('a queue that does not move, s'),
      restSec: NonNegative.describe('and then not again for about this long, s'),
      heardM: Positive.describe('heard this far off, m'),
    })
    .describe('when drivers honk'),
});
export type StreetRules = z.infer<typeof StreetRules>;

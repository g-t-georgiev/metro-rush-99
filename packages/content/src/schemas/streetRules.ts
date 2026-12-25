import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive } from './common';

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
      honkM: Positive.describe('drivers this near who hear the player honk pull over, m'),
      forSec: Positive.describe('for this long, s'),
      againSec: NonNegative.describe('and not again for this long, s'),
      curbM: NonNegative.describe('up to this far over the curb, m'),
      maxShiftM: Positive.describe('but never further aside than this, m'),
      peopleM: NonNegative.describe('nor within this of somebody on foot, m'),
    })
    .describe('pulling over for the player'),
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

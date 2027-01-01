import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header } from './common';

const Start = z.strictObject({
  graphicsQuality: z.enum(['low', 'medium', 'high']),
  sharpness: z.enum(['auto', 'full']).describe('`auto`: the picture is drawn smaller while the graphics chip is what holds the game up; `full`: never'),
});

/**
 * How sharp the picture is drawn, and with what a new player starts. The
 * numbers, text and map over it always stay sharp. The game reads the one with
 * id `default`.
 */
export const Sharpness = z
  .strictObject({
    ...header(ContentFormat.Sharpness),
    newPlayers: z
      .strictObject({ phone: Start.describe('a touch screen of a phone\'s size'), others: Start.describe('computers and tablets') })
      .describe('what holds until the player chooses something else; a saved choice always stays'),
    shares: z.array(z.number().min(0.4).max(1)).min(2).max(8).describe('the steps: the share of the full width and height, from 1 down to the least'),
    lookSec: z.number().min(1).max(20).describe('it judges by the average of so many seconds'),
    startSec: z.number().min(0).max(20).describe('it leaves out the first seconds of driving, while the city still fills'),
    settleSec: z.number().min(0).max(5).describe('after a change it leaves out so many seconds'),
    slowMs: z.number().min(10).max(60).describe('a picture that takes longer than this is slow, ms'),
    fastMs: z.number().min(8).max(60).describe('at this or less there is room for a sharper one, ms'),
    waitShare: z.number().min(0.1).max(0.9).describe('slow pictures are drawn smaller only if at least this share of their time is spent waiting and not on the game\'s own calculations'),
    roomShare: z.number().min(0).max(0.5).describe('with this share of waiting or less the chip holds nothing up, so there is room as well'),
    gain: z.number().min(0.02).max(0.5).describe('a smaller picture has to cut the waiting by this share, or the sharper one comes back'),
    calmSec: z.number().min(3).max(120).describe('there has to be room for so long before it gets sharper'),
    againSec: z.number().min(3).max(600).describe('a smaller picture that did not help is tried again after so long,'),
    againTimes: z.number().min(1).max(10).describe('and so many times as long after each further time'),
    sharperAgainSec: z.number().min(10).max(600).describe('a sharper picture that was too slow is tried again after so long; twice as long after each further time'),
    againMostSec: z.number().min(10).max(3600).describe('but neither ever waits longer than this'),
  })
  .refine((s) => s.shares[0] === 1 && s.shares.every((v, i) => i === 0 || v < s.shares[i - 1]), { path: ['shares'], message: 'has to start at 1 and go down' })
  .refine((s) => s.fastMs < s.slowMs && s.roomShare < s.waitShare && Math.max(s.againSec, s.sharperAgainSec) <= s.againMostSec, { message: 'fastMs has to be under slowMs, roomShare under waitShare, and againSec and sharperAgainSec no more than againMostSec' });
export type Sharpness = z.infer<typeof Sharpness>;

import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header } from './common';

/** When the driving screen speaks up. The game reads the one with id `default`. */
export const HudTuning = z.strictObject({
  ...header(ContentFormat.HudTuning),
  shiftFromRpm: z.number().min(0.3).max(0.83).describe('manual gears: the sign to change up shows from here, a share of the rev line; the redline is at 0.83'),
});
export type HudTuning = z.infer<typeof HudTuning>;

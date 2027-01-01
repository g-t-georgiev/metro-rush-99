import { z } from 'zod';
import { ANNOUNCER_MOMENTS, ContentFormat } from '../kinds';
import { header, NonNegative, Positive, Unit } from './common';

const Moment = z.strictObject({
  priority: z.number().int().min(1).max(5).describe('what matters more cuts in on what matters less, and does not wait for the pause after it'),
  chance: Unit.default(1).describe('how often something is said at all'),
  againSec: NonNegative.default(0).describe('and then not again for this long, s'),
  lines: z.array(z.string().trim().min(1).max(90)).min(2).describe('one of these, each once before any comes again'),
});

/** What the announcer says and when. The game reads the one with id `default`. */
export const Announcer = z.strictObject({
  ...header(ContentFormat.Announcer),
  voice: z
    .strictObject({
      language: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/).describe('the voice of the device it would like best; any of the same language does'),
      rate: Positive.max(2).describe('how fast it speaks: 1 is the usual pace'),
      pitch: NonNegative.max(2).describe('how high: 1 is usual'),
    })
    .describe('the device speaks the lines with its own voice'),
  pauseSec: NonNegative.describe('quiet after a line, s'),
  musicShare: Unit.describe('the radio is this loud while it speaks, of what it was'),
  watch: z
    .strictObject({
      openingSec: NonNegative.describe('no word on who leads this soon after the start, s'),
      leadSec: NonNegative.describe('nor before a car has kept the lead this long, s'),
      shortSec: Positive.describe('time is short with this much left, s'),
      crashMs: Positive.describe('a crash that takes this much speed at once is a hard one, m/s'),
      jumpSec: Positive.describe('a jump this long is a big one, s'),
    })
    .describe('what counts as a moment'),
  moments: z.record(z.enum(ANNOUNCER_MOMENTS), Moment),
});
export type Announcer = z.infer<typeof Announcer>;
export type AnnouncerMomentRules = z.infer<typeof Moment>;

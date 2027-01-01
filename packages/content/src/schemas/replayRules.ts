import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header } from './common';

/** How much of a drive a replay holds, and what a player can keep and share. The game reads the one with id `default`. */
export const ReplayRules = z.strictObject({
  ...header(ContentFormat.ReplayRules),
  lastMin: z.number().positive().max(30).describe('a replay holds the last this many minutes of a drive'),
  kept: z.number().int().min(1).max(500).describe('replays kept on a device; more have to make room first'),
  titleLength: z.number().int().min(10).max(100).describe('characters in a title'),
  fileMb: z.number().positive().max(100).describe('the largest replay file opened, MB; ten minutes with 20 cars take about 2'),
  people: z
    .strictObject({
      withinM: z.number().positive().max(400).describe('people this near to the player are in the replay, m'),
      atOnce: z.number().int().min(0).max(400).describe('no more of them than this at any moment; 0 leaves the replay without people'),
      everySec: z.number().min(0.05).max(2).describe('how often it is noted where they are, s'),
      strayM: z.number().positive().max(2).describe('who walks straight on needs no note until they are this far off that line, m'),
      longestSec: z.number().positive().max(60).describe('but there is one at least this often, s'),
    })
    .describe('the people on foot in a replay'),
  unpackedMb: z.number().positive().max(500).describe('the most a file may unpack to, MB, so that a made-up one cannot fill the memory'),
});
export type ReplayRules = z.infer<typeof ReplayRules>;

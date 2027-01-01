import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, Positive } from './common';

/** How long each kind of short message stays on screen, s, and how many lines of police radio there are at once. The game reads the one with id `default`. */
export const MessageTimes = z.strictObject({
  ...header(ContentFormat.MessageTimes),
  repairedSec: Positive.describe('the car was repaired after a wreck'),
  classRaceSec: Positive.describe('a class race put the player in another car'),
  spottedSec: Positive.describe('the police have just spotted the player'),
  raceOnSec: Positive.describe('a race with a street racer has just begun'),
  courseNewsSec: Positive.describe('a checkpoint gave time, a slalom gate was missed or a pit gate repaired the car'),
  smallGoalSec: Positive.describe('a small goal of an event was reached, or can no longer be'),
  policeRadioSec: Positive.describe('a line of police radio'),
  policeRadioLines: z.number().int().min(1).max(5).describe('at most so many of them at once: a new one takes the place of the oldest'),
  radioMarkSec: Positive.describe('the mark on the small map where the police radio said something is'),
  stationSec: Positive.describe('the radio station just picked'),
  stepDoneSec: Positive.describe('a step of a mission is saved, with a button to stop there'),
  runsSentSec: Positive.describe('what the server made of runs won offline'),
  offlineReadySec: Positive.describe('the game now works offline'),
});
export type MessageTimes = z.infer<typeof MessageTimes>;

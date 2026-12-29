import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, NonNegative, Positive } from './common';

const Times = Positive.min(0.5).max(1.6);

/**
 * How a driver in ordinary traffic feels today (`content/catalog/moods/<id>.json`).
 * The traffic profile says how a type of vehicle drives, the mood how this
 * driver differs from it. Taken by their `share`, all moods together come out
 * at 1 (and `roomM` at 0), so that the streets stay as quick and as full as
 * the profiles make them.
 */
export const DriverMood = z.strictObject({
  ...header(ContentFormat.DriverMood),
  name: z.string().min(1).max(20),
  description: z.string().min(1).max(160),
  share: Positive.describe('how many drivers feel like this, against the shares of the other moods'),
  pace: Times.describe('times the cruise speed of their vehicle'),
  braking: Times.describe('times how hard they brake for a corner: below 1 they slow down sooner'),
  roomM: z.number().min(-1).max(4).describe('more (or less) room than usual to the car in front, m'),
  patience: Times.describe('times as long before they honk at a hold-up or pull out round it'),
  notices: Times.describe('times as far off that they notice a player who wants past'),
  startsLateSec: NonNegative.max(2).describe('stands this long at a light that has turned green, s'),
});
export type DriverMood = z.infer<typeof DriverMood>;

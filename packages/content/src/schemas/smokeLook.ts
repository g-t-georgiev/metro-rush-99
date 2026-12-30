import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { header, Positive, NonNegative, Unit } from './common';

const Smoke = z.strictObject({
  lifeSec: Positive.describe('how long a puff lasts, s'),
  sizeM: z.tuple([Positive, Positive]).describe('how wide one starts and ends, m'),
  opacity: Unit.describe('how much of what is behind it a fresh one hides, 0..1; it thins out over its life'),
  riseMs: z.tuple([NonNegative, NonNegative]).describe('how fast they go up, from the slowest to the fastest, m/s'),
  spreadMs: NonNegative.describe('how fast at most one drifts to any side, m/s'),
  drawnAlong: Unit.describe('how much of the car\'s speed it keeps, 0..1'),
});

/** Smoke from sliding tires and from damaged and wrecked cars. The game reads the one with id `default`. */
export const SmokeLook = z
  .strictObject({
    ...header(ContentFormat.SmokeLook),
    most: z.number().int().min(16).max(1024).describe('puffs there can be at once'),
    goneAtM: NonNegative.describe('nearer to the camera than this a puff is not seen, so that none fills the picture, m'),
    fullAtM: Positive.describe('and from here on it is seen in full, m'),
    softness: Positive.describe('how gently a puff ends at its edge: 1 is a clear ball, 2 and more a blur'),
    shadedSide: Unit.describe('how much darker its side away from the sun is, 0..1'),
    churn: NonNegative.describe('how far the pattern in it moves over its life, in widths of the pattern'),
    roadFadeM: Positive.describe('it fades out over this much above the road, so that the road does not cut it off, m'),
    tires: Smoke,
    damage: Smoke,
  })
  .refine((s) => s.fullAtM > s.goneAtM, { path: ['fullAtM'], message: 'has to be further off than goneAtM' });
export type SmokeLook = z.infer<typeof SmokeLook>;
export type SmokeKind = z.infer<typeof Smoke>;

import { z } from 'zod';
import { ContentFormat, PEDESTRIAN_BEHAVIORS, PEDESTRIAN_BUILDS } from '../kinds';
import { header, HexColor, Id, NumberRange, prefabBase } from './common';

/** A colour, or `palette:<name>` resolved through the active theme. */
export const ColorRef = z.union([HexColor, z.string().regex(/^palette:[a-z0-9_-]+$/, 'palette refs are "palette:<name>"')]);

export const PedestrianPrefab = z.strictObject({
  ...header(ContentFormat.Pedestrian),
  ...prefabBase,
  body: z.strictObject({
    heightM: NumberRange,
    build: z.array(z.enum(PEDESTRIAN_BUILDS)).min(1),
    skin: z.array(ColorRef).min(1).optional(),
  }),
  outfit: z.strictObject({
    shirt: z.union([ColorRef, z.array(ColorRef).min(1)]),
    pants: z.union([ColorRef, z.array(ColorRef).min(1)]).optional(),
  }),
  behavior: z.enum(PEDESTRIAN_BEHAVIORS),
  speedMs: NumberRange,
  diveAgility: NumberRange.optional(),
  voice: Id.optional().describe('sound id for a startled shout'),
});
export type PedestrianPrefab = z.infer<typeof PedestrianPrefab>;

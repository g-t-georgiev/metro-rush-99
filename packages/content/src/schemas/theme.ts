import { z } from 'zod';
import { ContentFormat, MATERIALS } from '../kinds';
import { header, HexColor, Id, Unit } from './common';

const MaterialLook = z.strictObject({
  base: HexColor,
  accent: HexColor.optional(),
  texture: Id.optional().describe('procedural texture generator'),
});

/**
 * A swappable skin: palettes, material looks, sky and fog, and which sound
 * plays for each game cue. Any theme can be applied to any level.
 */
export const Theme = z.strictObject({
  ...header(ContentFormat.Theme),
  name: z.string().min(1).max(60),
  palettes: z.record(Id, z.array(HexColor).min(1)),
  materials: z.partialRecord(z.enum(MATERIALS), MaterialLook),
  sky: z.strictObject({ zenith: HexColor, horizon: HexColor }),
  fog: z.strictObject({ color: HexColor, density: Unit }).optional(),
  /** Game cue name → sound id, e.g. `"impact": "impact.metal"`. */
  sounds: z.record(Id, Id).default({}),
});
export type Theme = z.infer<typeof Theme>;

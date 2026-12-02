import { z } from 'zod';
import { ContentFormat, MATERIALS, TEXTURE_GENERATORS } from '../kinds';
import { header, HexColor, Id, Unit } from './common';

/** How one material looks: the colours its texture generator paints with, and its minimap colour. */
export const MaterialLook = z.strictObject({
  base: HexColor,
  accent: HexColor.optional(),
  detail: HexColor.optional(),
  highlight: HexColor.optional(),
  /** Which generator paints the texture; each material has a default. */
  texture: z.enum(TEXTURE_GENERATORS).optional(),
  /** Varies the generator's pattern (which windows are lit). */
  seed: z.number().int().nonnegative().optional(),
  /** Colour on the minimap; defaults to `base`. */
  map: HexColor.optional(),
});
export type MaterialLook = z.infer<typeof MaterialLook>;

/**
 * A swappable skin: material looks, colour palettes, sound cues, and (with
 * later roadmap PRs) sky and fog. Any theme can be applied to any level; a
 * material or cue it leaves out keeps the default theme's.
 */
export const Theme = z.strictObject({
  ...header(ContentFormat.Theme),
  name: z.string().min(1).max(60),
  description: z.string().max(160).optional(),
  /** Named colour lists that content refers to as `palette:<name>` (pedestrian shirts, for example). */
  palettes: z.record(Id, z.array(HexColor).min(1)).default({}),
  materials: z.partialRecord(z.enum(MATERIALS), MaterialLook).default({}),
  /** Not applied yet: lighting is time-of-day driven until the graphics phase. */
  sky: z.strictObject({ zenith: HexColor, horizon: HexColor }).optional(),
  /** Not applied yet: lighting is time-of-day driven until the graphics phase. */
  fog: z.strictObject({ color: HexColor, density: Unit }).optional(),
  /** Game cue name → sound id, e.g. `"horn": "horn.harbor"`. */
  sounds: z.record(Id, Id).default({}),
});
export type Theme = z.infer<typeof Theme>;

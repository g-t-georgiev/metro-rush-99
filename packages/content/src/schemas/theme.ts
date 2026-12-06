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

/** A theme's colour grade (post-processing); anything left out is neutral. */
export const ThemeGrade = z.strictObject({
  /** Brightness multiplier, 1 = as drawn. */
  exposure: z.number().min(0.25).max(4).optional(),
  /** Around mid grey, 1 = unchanged. */
  contrast: z.number().min(0.5).max(2).optional(),
  /** 0 = grey, 1 = unchanged. */
  saturation: z.number().min(0).max(2).optional(),
  /** Colour the highlights lean towards (white = none). */
  tint: HexColor.optional(),
  /** Colour added to the shadows (black = none). */
  lift: HexColor.optional(),
  /** Bloom multiplier, 1 = the time of day's own. */
  bloom: z.number().min(0).max(3).optional(),
  /** Darker corners, 0..1. */
  vignette: Unit.optional(),
});
export type ThemeGrade = z.infer<typeof ThemeGrade>;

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
  /**
   * The sky at midday in clear weather. Time of day and weather still lead:
   * these colours tint theirs (about a third), so a theme keeps its mood at dusk.
   */
  sky: z.strictObject({ zenith: HexColor, horizon: HexColor }).optional(),
  /** Fog colour (tints the time of day's, like `sky`) and how thick it is: 0.5 as before, 1 twice as close. */
  fog: z.strictObject({ color: HexColor, density: Unit }).optional(),
  /** Colour grade applied by the post-processing pass (medium and high graphics quality). */
  grade: ThemeGrade.optional(),
  /** Game cue name → sound id, e.g. `"horn": "horn.harbor"`. */
  sounds: z.record(Id, Id).default({}),
});
export type Theme = z.infer<typeof Theme>;

import { ContentCatalog, Material, Theme } from '@metro/content';
import type { ThemeAtmosphere } from '../../engine/environment';
import { ColorGrade, NEUTRAL_GRADE } from '../../engine/postProcess';
import type { TextureLook, ThemedTextureLooks, ThemedTextureSlot } from '../../engine/textures';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DEFAULT_GENERATOR, hexToRgb, MATERIAL_LIST, materialLooks } from '@metro/sim/game/content/themes';

/*
 * How a theme looks on screen: its texture painters, sky, fog and colour
 * grade. Client-only; the theme's data side (palettes, materials) is in
 * themes.ts, which the simulation uses.
 */

/** Which texture slot shows each material. */
const SLOT_OF: Record<Material, ThemedTextureSlot> = {
  limestone: 'buildingLimestone',
  brick: 'buildingBrick',
  glass: 'buildingGlass',
  concrete: 'concreteWall',
  steel: 'bridgeDeck',
  asphalt: 'asphaltRoad',
  grass: 'grassPark',
  water: 'waterRiver',
  paving: 'sidewalkTile',
  hazard: 'rampHazard',
};

/** The texture painter's input for every themed slot. */
export function themeTextureLooks(theme: Theme, catalog: ContentCatalog = GAME_CONTENT): ThemedTextureLooks {
  const looks = materialLooks(theme, catalog);
  const out = {} as ThemedTextureLooks;
  for (const m of MATERIAL_LIST) {
    const { base, accent, detail, highlight, seed, texture } = looks[m];
    const look: TextureLook = { generator: texture ?? DEFAULT_GENERATOR[m], base, accent, detail, highlight, seed };
    out[SLOT_OF[m]] = look;
  }
  return out;
}

/** The theme's sky and fog, for the renderer to tint the time of day's with. */
export function themeAtmosphere(theme: Theme): ThemeAtmosphere | null {
  if (!theme.sky && !theme.fog) return null;
  return {
    zenith: theme.sky ? hexToRgb(theme.sky.zenith) : undefined,
    horizon: theme.sky ? hexToRgb(theme.sky.horizon) : undefined,
    fogColor: theme.fog ? hexToRgb(theme.fog.color) : undefined,
    fogDensity: theme.fog?.density,
  };
}

/** The theme's colour grade for the post-processing pass; whatever it leaves out stays neutral. */
export function themeGrade(theme: Theme): ColorGrade {
  const g = theme.grade ?? {};
  return {
    exposure: g.exposure ?? NEUTRAL_GRADE.exposure,
    contrast: g.contrast ?? NEUTRAL_GRADE.contrast,
    saturation: g.saturation ?? NEUTRAL_GRADE.saturation,
    tint: g.tint ? hexToRgb(g.tint) : [...NEUTRAL_GRADE.tint],
    lift: g.lift ? hexToRgb(g.lift) : [...NEUTRAL_GRADE.lift],
    bloom: g.bloom ?? NEUTRAL_GRADE.bloom,
    vignette: g.vignette ?? NEUTRAL_GRADE.vignette,
  };
}

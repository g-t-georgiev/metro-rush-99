import { ContentCatalog, ContentFormat, Material, MaterialLook, TextureGenerator, Theme } from '@metro/content';
import type { TextureLook, ThemedTextureLooks, ThemedTextureSlot } from '../../engine/textures';
import { GAME_CONTENT } from './catalog';

/** The theme a level falls back to, and the source of any material a theme leaves out. */
export const DEFAULT_THEME_ID = 'metro-1999';

/** A theme from the catalog; throws for an unknown id, since every caller names a bundled theme. */
export function getTheme(id: string, catalog: ContentCatalog = GAME_CONTENT): Theme {
  const theme = catalog.get(ContentFormat.Theme, id);
  if (!theme) throw new Error(`No theme "${id}" in the content catalog`);
  return theme;
}

/** The generator each material uses unless its look names another. */
const DEFAULT_GENERATOR: Record<Material, TextureGenerator> = {
  limestone: 'facade',
  brick: 'facade',
  glass: 'facade',
  concrete: 'concrete',
  steel: 'steel-deck',
  asphalt: 'road',
  grass: 'grass',
  water: 'water',
  paving: 'paving',
  hazard: 'hazard',
};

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

const MATERIAL_LIST = Object.keys(DEFAULT_GENERATOR) as Material[];

/** Every material's look in `theme`, with the default theme filling any it leaves out. */
export function materialLooks(theme: Theme, catalog: ContentCatalog = GAME_CONTENT): Record<Material, MaterialLook> {
  const fallback = theme.id === DEFAULT_THEME_ID ? theme : getTheme(DEFAULT_THEME_ID, catalog);
  const out = {} as Record<Material, MaterialLook>;
  for (const m of MATERIAL_LIST) {
    const look = theme.materials[m] ?? fallback.materials[m];
    if (!look) throw new Error(`Theme "${theme.id}" and the default theme both leave out material "${m}"`);
    out[m] = look;
  }
  return out;
}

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

/** Minimap colour per material: the look's `map`, else its base. */
export function themeMapColors(theme: Theme, catalog: ContentCatalog = GAME_CONTENT): Record<Material, string> {
  const looks = materialLooks(theme, catalog);
  const out = {} as Record<Material, string>;
  for (const m of MATERIAL_LIST) out[m] = looks[m].map ?? looks[m].base;
  return out;
}

/**
 * Resolves a colour reference: `#rrggbb` as is, `palette:<name>` to one
 * colour of the theme's palette (picked with `pick`), else the fallback.
 */
export function resolveColorRef(theme: Theme, ref: string, pick: (n: number) => number, fallback: string): string {
  if (ref.startsWith('#')) return ref;
  const palette = theme.palettes[ref.slice('palette:'.length)];
  return palette && palette.length > 0 ? palette[pick(palette.length)] : fallback;
}

/** Every bundled theme, by name, for the theme picker. */
export function listThemes(catalog: ContentCatalog = GAME_CONTENT): Array<{ id: string; name: string; description: string }> {
  return catalog
    .all(ContentFormat.Theme)
    .map((t) => ({ id: t.id, name: t.name, description: t.description ?? '' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

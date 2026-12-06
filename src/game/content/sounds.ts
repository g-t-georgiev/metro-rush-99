import { ContentCatalog, ContentFormat, SoundDefinition, Theme } from '@metro/content';
import type { SoundResolver } from '../../engine/audio';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DEFAULT_THEME_ID, getTheme } from '@metro/sim/game/content/themes';

/** The sound id a theme plays for a cue: its own mapping, else the default theme's. */
export function themeSoundId(theme: Theme, cue: string, catalog: ContentCatalog = GAME_CONTENT): string | undefined {
  const own = theme.sounds[cue];
  if (own) return own;
  return theme.id === DEFAULT_THEME_ID ? undefined : getTheme(DEFAULT_THEME_ID, catalog).sounds[cue];
}

/**
 * Cue → sound definition for the audio engine, through `theme`. A name no
 * theme maps is taken as a sound id, so a car's own engine (`audio.engine`
 * in its vehicle file) plays as is.
 */
export function themeSoundResolver(theme: Theme, catalog: ContentCatalog = GAME_CONTENT): SoundResolver {
  const cache = new Map<string, SoundDefinition | undefined>();
  return (cue) => {
    if (!cache.has(cue)) {
      const id = themeSoundId(theme, cue, catalog) ?? cue;
      cache.set(cue, catalog.get(ContentFormat.Sound, id));
    }
    return cache.get(cue);
  };
}

import { describe, expect, test } from 'bun:test';
import { ContentFormat, parseContent, Theme } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { resolvePopulation } from '@metro/sim/game/content/population';
import {
  getTheme,
  listThemes,
  materialLooks,
  resolveColorRef,
  themeMapColors,
} from '@metro/sim/game/content/themes';
import { themeTextureLooks } from '../src/game/content/themeLooks';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { CITY_STORAGE_KEY, CityPreference, defaultCity, validCity } from '../src/game/services/CityPreference';
import { MIDTOWN_LEVEL } from './midtown';

const metro = getTheme('metro-1999');
const dusk = getTheme('harbor-dusk');

function memoryStore() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

describe('themes', () => {
  test('both bundled themes are listed and paint every themed texture slot', () => {
    expect(listThemes().map((t) => t.id)).toEqual(['harbor-dusk', 'metro-1999']);
    for (const theme of [metro, dusk]) {
      const looks = themeTextureLooks(theme);
      expect(Object.keys(looks).sort()).toEqual(
        ['asphaltRoad', 'bridgeDeck', 'buildingBrick', 'buildingGlass', 'buildingLimestone', 'concreteWall', 'grassPark', 'rampHazard', 'sidewalkTile', 'waterRiver'],
      );
    }
    expect(themeTextureLooks(metro).buildingBrick).toMatchObject({ generator: 'facade', base: '#8c4636', seed: 7 });
    expect(themeTextureLooks(metro).asphaltRoad.generator).toBe('road');
    expect(themeTextureLooks(dusk).buildingBrick.base).not.toBe(themeTextureLooks(metro).buildingBrick.base);
  });

  test('a theme that leaves materials out takes them from the default theme', () => {
    const parsed = parseContent(
      { format: 'metro-rush/theme', version: 1, id: 'sparse', name: 'Sparse', materials: { brick: { base: '#112233' } } },
      'sparse.json',
      ContentFormat.Theme,
    );
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
    const looks = materialLooks(parsed.value as Theme);
    expect(looks.brick.base).toBe('#112233');
    expect(looks.glass).toEqual(metro.materials.glass!);
    expect(themeMapColors(parsed.value as Theme).brick).toBe('#112233'); // no map colour: the base
  });

  test('the default theme keeps the minimap colours the city had before themes', () => {
    const bake = bakeLevel(MIDTOWN_LEVEL, GAME_CONTENT);
    const colors = themeMapColors(metro);
    for (const b of bake.mapLayout.blocks) if (b.material) expect(colors[b.material]).toBe(b.color);
  });

  test('palette refs resolve through the theme; plain colours pass through', () => {
    expect(resolveColorRef(metro, '#abcdef', () => 0, '#000000')).toBe('#abcdef');
    expect(resolveColorRef(metro, 'palette:shirts', () => 2, '#000000')).toBe(metro.palettes.shirts[2]);
    expect(resolveColorRef(metro, 'palette:nope', () => 0, '#000000')).toBe('#000000');
  });

  test('pedestrian shirts follow the theme palette', () => {
    const shirts = (t: Theme) => new Set(resolvePopulation(MIDTOWN_LEVEL, GAME_CONTENT, t).walkers.map((w) => w.shirt));
    for (const s of shirts(metro)) expect(metro.palettes.shirts).toContain(s);
    for (const s of shirts(dusk)) expect(dusk.palettes.shirts).toContain(s);
  });
});

describe('city preference', () => {
  test('a fresh install loads Midtown in its own theme', () => {
    expect(new CityPreference(memoryStore()).load()).toEqual({ levelId: 'midtown', themeId: 'metro-1999' });
    expect(defaultCity()).toEqual({ levelId: 'midtown', themeId: 'metro-1999' });
  });

  test('a saved choice comes back; unknown ids and broken saves fall back', () => {
    const store = memoryStore();
    const pref = new CityPreference(store);
    pref.save({ levelId: 'midtown', themeId: 'harbor-dusk' });
    expect(new CityPreference(store).load()).toEqual({ levelId: 'midtown', themeId: 'harbor-dusk' });
    store.setItem(CITY_STORAGE_KEY, '{not json');
    expect(pref.load()).toEqual(defaultCity());
    expect(validCity({ levelId: 'atlantis', themeId: 'harbor-dusk' })).toEqual(defaultCity());
    expect(validCity({ levelId: 'midtown', themeId: 'neon' })).toEqual(defaultCity());
  });

  test('no storage at all still works', () => {
    const pref = new CityPreference(null);
    pref.save({ levelId: 'midtown', themeId: 'harbor-dusk' });
    expect(pref.load()).toEqual(defaultCity());
  });
});

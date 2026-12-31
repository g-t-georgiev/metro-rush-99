import { describe, expect, test } from 'bun:test';
import { getLevel, listLevels } from '@metro/sim/game/content/levels';
import { splitCredit } from '../src/ui/MapCredit';

describe('the credit for map data', () => {
  test('names the page to link to, and leaves other texts whole', () => {
    expect(splitCredit('Map data © OpenStreetMap contributors, ODbL (openstreetmap.org/copyright)')).toEqual({
      words: 'Map data © OpenStreetMap contributors, ODbL',
      page: 'openstreetmap.org/copyright',
    });
    for (const text of ['My own city (2026)', 'By Ann (javascript:alert(1))', 'Made by hand']) expect(splitCredit(text)).toEqual({ words: text, page: null });
  });

  test('every listed city built from OpenStreetMap links to its license', () => {
    const credited = listLevels().map((l) => getLevel(l.id)).filter((l) => l.attribution);
    expect(credited.length).toBeGreaterThan(1);
    for (const l of credited) expect([l.id, splitCredit(l.attribution!).page]).toEqual([l.id, 'openstreetmap.org/copyright']);
  });
});

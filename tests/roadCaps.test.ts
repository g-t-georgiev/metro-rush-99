import { describe, expect, test } from 'bun:test';
import { capFacets, type CapStrip } from '../src/game/roadCaps';

const strip = (deg: number, halfWidth: number, length = 40, x = 0, z = 0): CapStrip => ({ x, z, ux: Math.sin((deg * Math.PI) / 180), uz: Math.cos((deg * Math.PI) / 180), halfWidth, length });
type P2 = readonly [number, number];
const side = (a: P2, b: P2, p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const inside = ([a, b, c]: readonly P2[], p: P2) => {
  const s = [side(a, b, p), side(b, c, p), side(c, a, p)];
  return s.every((v) => v >= -1e-9) || s.every((v) => v <= 1e-9);
};
/** How deep a point lies in a strip, negative outside it. */
const depth = (s: CapStrip, [x, z]: P2) => {
  const along = (x - s.x) * s.ux + (z - s.z) * s.uz;
  return Math.min(along, s.length - along, s.halfWidth - Math.abs((x - s.x) * s.uz - (z - s.z) * s.ux));
};

describe('the round cap where strips of road join', () => {
  const joins: [string, number, CapStrip[]][] = [
    ['a bend', 7, [strip(0, 7), strip(130, 7)]],
    ['a crossing', 10, [strip(0, 10), strip(90, 7), strip(180, 10), strip(270, 7)]],
    ['a dead end', 7, [strip(20, 7)]],
    ['a bend in short pieces', 13.5, [strip(0, 13.5, 7), strip(10, 13.5, 40, 0, 7), strip(170, 13.5, 30)]],
  ];
  test.each(joins)('at %s fills every gap and stays off the lines', (_, radius, strips) => {
    const facets = capFacets(radius, strips);
    const holes: P2[] = [];
    const over: P2[] = [];
    for (let x = -radius; x <= radius; x += 0.23) {
      for (let z = -radius; z <= radius; z += 0.23) {
        const p: P2 = [x, z];
        const paved = Math.max(...strips.map((s) => depth(s, p)));
        const capped = facets.some((f) => inside(f, p));
        // The round is drawn with straight sides, so a little less than its radius.
        if (!capped && paved < 0 && Math.hypot(x, z) < radius * 0.985) holes.push(p);
        if (capped && paved > 0.051) over.push(p);
      }
    }
    expect(holes).toEqual([]);
    expect(over).toEqual([]);
  });

  test('is not drawn at all on a straight road', () => {
    expect(capFacets(7, [strip(0, 7), strip(180, 7)])).toEqual([]);
  });
});

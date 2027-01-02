import { type CityBake, groundHeightAt, surfaceAt } from './cityBake';
import { CAR_CLIMB_M } from './deckWalls';
import { lineOfSightClear } from './roadRoute';
import { layShortcuts, type LevelShortcut } from './shortcuts';

/** What is wrong with each of a level's shortcuts as the level stands; null for one that cars can drive. */
export function shortcutFaults(bake: CityBake, drawn: readonly Readonly<LevelShortcut>[]): (string | null)[] {
  if (drawn.length === 0) return [];
  const walls = bake.walls.list().filter((w) => w.kind === 'box');
  return layShortcuts(bake.roadGraph, drawn).map((way) => {
    if (!way) return 'both ends have to be on a road at ground level';
    const middle = way.points[way.points.length >> 1];
    const reachM = Math.max(...way.points.map((p) => Math.hypot(p.x - middle.x, p.z - middle.z) + p.widthM));
    // A turned wall is anywhere in the circle round its middle.
    const near = walls.filter(({ min, max }) => Math.hypot((min.x + max.x) / 2 - middle.x, (min.z + max.z) / 2 - middle.z) < reachM + Math.hypot(max.x - min.x, max.z - min.z) / 2);
    for (let i = 1; i < way.points.length; i++) {
      const [a, b] = [way.points[i - 1], way.points[i]];
      const lengthM = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const [nx, nz] = [-(b.z - a.z) / lengthM, (b.x - a.x) / lengthM];
      const place = `near (${Math.round(b.x)}, ${Math.round(b.z)})`;
      for (const side of [0, -1, 1]) {
        const [offA, offB] = [(side * a.widthM) / 2, (side * b.widthM) / 2];
        const [x, z] = [b.x + nx * offB, b.z + nz * offB];
        if (!lineOfSightClear(near, a.x + nx * offA, a.z + nz * offA, x, z, a.y, b.y)) return `something solid is in the way ${place}`;
        if (surfaceAt(bake, x, z, 0, b.y) === 'water') return `it leads through water ${place}`;
      }
      if (Math.abs(groundHeightAt(bake, b.x, b.z, b.y) - b.y) > CAR_CLIMB_M) return `the ground is not at its height ${place}`;
    }
    return null;
  });
}

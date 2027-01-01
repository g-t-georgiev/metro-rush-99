import { flatLength, type Vec3 } from '../engine/math';
import type { StaticCollider } from '../engine/physics';
import type { CitySim } from './citySim';
import { lineOfSightClear } from './roadRoute';
import { speedLimitAt } from './speedLimits';

/*
 * The ways a car can really get to somebody who stands off the street, in a
 * gap or a yard: round all corners, from every street it can come from.
 */

type Point = { x: number; z: number };
/** A way in: from the street (its mouth) to the place, by the corners between. */
export type WayIn = readonly Point[];

/** The ground is looked at on a grid of this size, m. */
const CELL_M = 2;
/** What a car needs free either side of its middle, m. */
const CAR_HALF_M = 1.15;
/** From one cell to the next the ground goes up or down no more than this, and never this far from where it began, m. */
const STEP_M = 0.5;
const LEVEL_M = 1.2;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

interface Cell {
  i: number;
  j: number;
  y: number;
  from: Cell | null;
}

/**
 * Finds up to `most` ways to `place`, the shortest first, whose mouths are
 * `apartM` from each other, looking at `cells` bits of ground at most; it
 * yields after each. `place.y` is the ground there.
 */
export function* findWaysTo(city: CitySim, place: Readonly<Vec3>, { cells, apartM, most }: Readonly<{ cells: number; apartM: number; most: number }>): Generator<null, WayIn[]> {
  const found: WayIn[] = [];
  const queue: Cell[] = [{ i: 0, j: 0, y: place.y, from: null }];
  const seen = new Set(['0,0']);
  const at = ({ i, j }: Pick<Cell, 'i' | 'j'>): Point => ({ x: place.x + i * CELL_M, z: place.z + j * CELL_M });
  for (let k = 0; k < queue.length && k < cells && found.length < most; k++) {
    const cell = queue[k];
    const p = at(cell);
    if (speedLimitAt(city.roadGraph, p.x, cell.y, p.z) !== null) {
      // The street goes on from here; another mouth has to be well away.
      if (!found.some(([mouth]) => flatLength(mouth.x - p.x, mouth.z - p.z) < apartM)) {
        const points: Point[] = [];
        for (let c: Cell | null = cell; c; c = c.from) points.push(at(c));
        found.push(straighten(city, points, place.y));
      }
      yield null;
      continue;
    }
    for (const [di, dj] of AROUND) {
      const next = { i: cell.i + di, j: cell.j + dj };
      const key = `${next.i},${next.j}`;
      if (seen.has(key)) continue;
      const q = at(next);
      const y = city.groundHeightAt(q.x, q.z, cell.y, STEP_M);
      if (Math.abs(y - cell.y) > STEP_M || Math.abs(y - place.y) > LEVEL_M || city.getSurfaceAt(q.x, q.z, y) === 'water') continue;
      // Whoever stands there may be close to a wall.
      if (!carFits(city, p, q, y, k === 0 ? 0 : CAR_HALF_M)) continue;
      seen.add(key);
      queue.push({ ...next, y, from: cell });
    }
    yield null;
  }
  return found;
}

const walls: StaticCollider[] = [];

/** Whether a car can go straight from a to b, `halfM` wide either side. */
function carFits(city: CitySim, a: Readonly<Point>, b: Readonly<Point>, y: number, halfM: number): boolean {
  const len = flatLength(b.x - a.x, b.z - a.z) || 1;
  const near = city.spatialGrid.near((a.x + b.x) / 2, (a.z + b.z) / 2, len / 2 + halfM + 1, walls);
  const [ox, oz] = [(-(b.z - a.z) / len) * halfM, ((b.x - a.x) / len) * halfM];
  const low = Math.max(0, y);
  return [0, 1, -1].every((side) => lineOfSightClear(near, a.x + ox * side, a.z + oz * side, b.x + ox * side, b.z + oz * side, low, low));
}

/** Leaves out every corner that a car need not pass. */
function straighten(city: CitySim, points: readonly Point[], y: number): Point[] {
  const out = [points[0]];
  for (let i = 0; i < points.length - 1; ) {
    let next = points.length - 1;
    while (next > i + 1 && !carFits(city, points[i], points[next], y, CAR_HALF_M)) next--;
    out.push(points[next]);
    i = next;
  }
  return out;
}

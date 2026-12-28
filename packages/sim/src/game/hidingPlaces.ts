import type { StaticCollider } from '../engine/physics';
import type { CitySim } from './citySim';
import { lineOfSightClear } from './roadRoute';

/*
 * Places off the street where a car could hide (the end of an alley, a back
 * yard) and the way in to them, for police who look for one.
 */

export interface HidingRules {
  /** At least this far from any street, m. */
  offRoadM: number;
  /** A wall counts up to this far away, m. */
  wallM: number;
  /** Of the eight directions looked in, so many have to end at a wall. */
  walls: number;
}

type Point = { x: number; z: number };

/** Free ground a car needs either side of its middle, m. */
const CAR_ROOM_M = 1.5;
const DIRECTIONS = 8;
/** The way in is looked for on a grid of this size, over so many cells at most. */
const CELL_M = 4;
const MOST_CELLS = 260;
/** Places are looked for this far apart, and are one and the same this near each other, m. */
const LOOK_EVERY_M = 8;
const SAME_PLACE_M = 14;
/** This far onto the street the way in begins, in cells. */
const ONTO_STREET = 1;

/** Looks at the ground of a city, gathering only the walls near each look. */
class Ground {
  private readonly walls: StaticCollider[] = [];

  constructor(private readonly city: CitySim) {}

  public clear(ax: number, az: number, bx: number, bz: number): boolean {
    return lineOfSightClear(this.near(ax, az, bx, bz), ax, az, bx, bz);
  }

  /** Whether a car can go straight from a to b. */
  public drivable(a: Readonly<Point>, b: Readonly<Point>): boolean {
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const ox = (-(b.z - a.z) / len) * CAR_ROOM_M;
    const oz = ((b.x - a.x) / len) * CAR_ROOM_M;
    const walls = this.near(a.x, a.z, b.x, b.z);
    return [0, 1, -1].every((side) => lineOfSightClear(walls, a.x + ox * side, a.z + oz * side, b.x + ox * side, b.z + oz * side));
  }

  public surface(x: number, z: number): ReturnType<CitySim['getSurfaceAt']> {
    return this.city.getSurfaceAt(x, z, 1);
  }

  /** Whether a car fits here, on dry ground. */
  public fits(x: number, z: number): boolean {
    const r = CAR_ROOM_M;
    if (this.surface(x, z) === 'water') return false;
    const walls = this.near(x - r, z - r, x + r, z + r);
    return lineOfSightClear(walls, x - r, z - r, x + r, z + r) && lineOfSightClear(walls, x - r, z + r, x + r, z - r);
  }

  private near(ax: number, az: number, bx: number, bz: number): StaticCollider[] {
    return this.city.spatialGrid.queryRadius((ax + bx) / 2, (az + bz) / 2, Math.hypot(bx - ax, bz - az) / 2 + CAR_ROOM_M, this.walls);
  }
}

/** Whether a car at (x, z) stands off the street with walls most of the way round it. */
export function isHidingPlace(city: CitySim, x: number, z: number, { offRoadM, wallM, walls }: Readonly<HidingRules>): boolean {
  if (city.getSurfaceAt(x, z, 1) === 'asphalt') return false;
  const ground = new Ground(city);
  if (!ground.fits(x, z)) return false;
  let shut = 0;
  for (let i = 0; i < DIRECTIONS; i++) {
    const cos = Math.cos((i / DIRECTIONS) * Math.PI * 2);
    const sin = Math.sin((i / DIRECTIONS) * Math.PI * 2);
    if (ground.surface(x + cos * offRoadM, z + sin * offRoadM) === 'asphalt') return false;
    if (!ground.clear(x, z, x + cos * wallM, z + sin * wallM)) shut++;
  }
  return shut >= walls;
}

/** The way to `place` for a car, from the nearest street round all corners; null when no car gets there. Yields after every cell of ground. */
export function* wayInto(city: CitySim, place: Readonly<Point>): Generator<null, Point[] | null> {
  const ground = new Ground(city);
  const at = (i: number, j: number): Point => ({ x: place.x + i * CELL_M, z: place.z + j * CELL_M });
  interface Cell {
    i: number;
    j: number;
    from: Cell | null;
    onStreet: number;
  }
  const queue: Cell[] = [{ i: 0, j: 0, from: null, onStreet: 0 }];
  const seen = new Set(['0,0']);
  for (let k = 0; k < queue.length && k < MOST_CELLS; k++) {
    const cell = queue[k];
    if (cell.onStreet > ONTO_STREET) {
      const points: Point[] = [];
      for (let c: Cell | null = cell; c; c = c.from) points.push(at(c.i, c.j));
      return yield* straighten(ground, points);
    }
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const i = cell.i + di;
      const j = cell.j + dj;
      const key = `${i},${j}`;
      if (seen.has(key)) continue;
      const p = at(i, j);
      if (!ground.fits(p.x, p.z) || !ground.drivable(at(cell.i, cell.j), p)) continue;
      seen.add(key);
      queue.push({ i, j, from: cell, onStreet: ground.surface(p.x, p.z) === 'asphalt' ? cell.onStreet + 1 : 0 });
    }
    yield null;
  }
  return null;
}

/** Leaves out every point that a car need not pass. */
function* straighten(ground: Ground, points: readonly Point[]): Generator<null, Point[]> {
  const out = [points[0]];
  for (let i = 0; i < points.length - 1; ) {
    let next = points.length - 1;
    while (next > i + 1 && !ground.drivable(points[i], points[next])) next--;
    out.push(points[next]);
    i = next;
    yield null;
  }
  return out;
}

/**
 * Looks for the hiding places within `reachM` of a point and the way into each,
 * in small steps: it yields after every bit of ground it looked at, with a way
 * whenever it has found one.
 */
export function* findWaysIn(city: CitySim, around: Readonly<Point>, reachM: number, rules: Readonly<HidingRules>): Generator<Point[] | null, void> {
  const found: Point[] = [];
  for (let dx = -reachM; dx <= reachM; dx += LOOK_EVERY_M) {
    for (let dz = -reachM; dz <= reachM; dz += LOOK_EVERY_M) {
      if (dx * dx + dz * dz > reachM * reachM) continue;
      const place = { x: around.x + dx, z: around.z + dz };
      // Next to one already found it is the same yard.
      if (found.some((p) => Math.hypot(p.x - place.x, p.z - place.z) <= SAME_PLACE_M) || !isHidingPlace(city, place.x, place.z, rules)) {
        yield null;
        continue;
      }
      found.push(place);
      yield yield* wayInto(city, place);
    }
  }
}

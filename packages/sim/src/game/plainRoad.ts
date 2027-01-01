import type { CityRoadNode } from './cityBake';
import { type CityRoadEdge, distanceToEdge, edgesNear } from './roadNetwork';

/** A square of the map, m: small enough that most of a street is made of whole ones. */
const TILE_M = 4;
/** They are kept in blocks of so many a side, made when somebody first asks about one of them. */
const BLOCK = 32;
/** As many blocks a side as cover any city, 4 km out from its middle. */
const SIDE = 64;
const HALF = (SIDE * BLOCK) / 2;
/** The corners have to be on the road by this much, m, so that no rounding decides. */
const INSIDE_M = 0.01;
const [UNKNOWN, ROAD, MIXED] = [0, 1, 2];

/** What each square is, worked out when somebody first asks. */
const blocksOf = new WeakMap<readonly CityRoadEdge[], (Uint8Array | undefined)[]>();

/**
 * Whether (x, z) lies in a square that one road covers whole: a quick yes for
 * the wheels of every car, step after step. No means only that it has to be
 * looked at closely. A road's band has no dents, so one with all four corners
 * of a square on it has all the rest of it too.
 */
export function onPlainRoad(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], x: number, z: number): boolean {
  const ix = Math.floor(x / TILE_M) + HALF;
  const iz = Math.floor(z / TILE_M) + HALF;
  if (ix < 0 || iz < 0 || ix >= HALF * 2 || iz >= HALF * 2) return false;
  let blocks = blocksOf.get(edges);
  if (!blocks) blocksOf.set(edges, (blocks = new Array<Uint8Array | undefined>(SIDE * SIDE).fill(undefined)));
  const tiles = (blocks[Math.floor(ix / BLOCK) * SIDE + Math.floor(iz / BLOCK)] ??= new Uint8Array(BLOCK * BLOCK));
  const at = (ix % BLOCK) * BLOCK + (iz % BLOCK);
  if (tiles[at] === UNKNOWN) tiles[at] = coveredWhole(nodes, edges, (ix - HALF) * TILE_M, (iz - HALF) * TILE_M) ? ROAD : MIXED;
  return tiles[at] === ROAD;
}

function coveredWhole(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], x: number, z: number): boolean {
  return edgesNear(nodes, edges, x + TILE_M / 2, z + TILE_M / 2).some((e) => {
    const has = (cx: number, cz: number): boolean => distanceToEdge(nodes, e, cx, cz) <= e.halfWidth - INSIDE_M;
    return has(x, z) && has(x + TILE_M, z) && has(x, z + TILE_M) && has(x + TILE_M, z + TILE_M);
  });
}

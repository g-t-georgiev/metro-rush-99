import type { CityRoadNode } from './cityBake';
import type { CityRoadEdge } from './roadNetwork';

/**
 * Roads that leave the map (roadmap small extra, Dec 6). A dead end this
 * close to the map edge is a road that goes on out of town: it is drawn
 * running on past the edge to the horizon behind a road-closed barrier, and
 * traffic that reaches it drives out and comes back in at another one
 * instead of turning round.
 */

/** A dead end within this many metres of the map edge is a way out of town. */
export const EDGE_EXIT_MARGIN_M = 20;

export interface EdgeExit {
  /** The dead-end node. */
  node: number;
  /** Its one neighbour: the way back into town. */
  inner: number;
  x: number;
  z: number;
  /** Unit vector pointing out of town, along the road. */
  dirX: number;
  dirZ: number;
  /** Where the road crosses the map edge. */
  edgeX: number;
  edgeZ: number;
  /** The map side it crosses. */
  side: 'north' | 'south' | 'east' | 'west';
  halfWidth: number;
  freeway: boolean;
}

/**
 * The ways out of town: ground-level dead ends near the map edge whose road
 * points outwards. North is -z, as on the minimap.
 */
export function findEdgeExits(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], halfExtent: number): EdgeExit[] {
  const exits: EdgeExit[] = [];
  for (const n of nodes) {
    if (n.neighbors.length !== 1 || (n.y ?? 0) > 0.5) continue;
    if (Math.max(Math.abs(n.x), Math.abs(n.z)) < halfExtent - EDGE_EXIT_MARGIN_M) continue;
    const inner = nodes[n.neighbors[0]];
    const len = Math.hypot(n.x - inner.x, n.z - inner.z);
    if (len < 1) continue;
    const dirX = (n.x - inner.x) / len;
    const dirZ = (n.z - inner.z) / len;
    // Distance along the road to each edge it is heading for; the nearest is where it leaves.
    const tx = dirX > 1e-3 ? (halfExtent - n.x) / dirX : dirX < -1e-3 ? (-halfExtent - n.x) / dirX : Infinity;
    const tz = dirZ > 1e-3 ? (halfExtent - n.z) / dirZ : dirZ < -1e-3 ? (-halfExtent - n.z) / dirZ : Infinity;
    const t = Math.min(tx, tz);
    // Pointing back into town, or running along the edge a long way before it gets there.
    if (!Number.isFinite(t) || t < 0 || t > EDGE_EXIT_MARGIN_M * 3) continue;
    const edge = edges.find((e) => (e.a === n.id && e.b === inner.id) || (e.b === n.id && e.a === inner.id));
    const side = tx <= tz ? (dirX > 0 ? 'east' : 'west') : dirZ > 0 ? 'south' : 'north';
    exits.push({
      node: n.id,
      inner: inner.id,
      x: n.x,
      z: n.z,
      dirX,
      dirZ,
      edgeX: n.x + dirX * t,
      edgeZ: n.z + dirZ * t,
      side,
      halfWidth: edge?.halfWidth ?? 6,
      freeway: edge?.freeway ?? false,
    });
  }
  return exits;
}

/**
 * Where a car that drove out at `from` comes back in: another exit, chosen
 * by `seed` among those at least `minDistM` from the player so nobody sees
 * it appear; null when there is none.
 */
export function reentryExit(
  exits: readonly EdgeExit[],
  from: number,
  playerX: number,
  playerZ: number,
  minDistM: number,
  seed: number,
): EdgeExit | null {
  let count = 0;
  for (const e of exits) if (e.node !== from && Math.hypot(e.x - playerX, e.z - playerZ) >= minDistM) count++;
  if (count === 0) return null;
  let k = Math.abs(Math.floor(seed)) % count;
  for (const e of exits) {
    if (e.node === from || Math.hypot(e.x - playerX, e.z - playerZ) < minDistM) continue;
    if (k-- === 0) return e;
  }
  return null;
}

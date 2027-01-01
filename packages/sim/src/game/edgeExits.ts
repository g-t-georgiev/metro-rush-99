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

export interface ElevatedEdgeExit {
  node: number;
  inner: number;
  x: number;
  z: number;
  y: number;
  /** How much it comes down per metre past the map edge; 0 for one that stays up. */
  down: number;
  dirX: number;
  dirZ: number;
  edgeX: number;
  edgeZ: number;
  side: 'north' | 'south' | 'east' | 'west';
  halfWidth: number;
  freeway: boolean;
}

/** The height of a raised way out of town, `outM` past the map edge along it (below 0: still in town). */
export const exitHeightAt = (e: Pick<ElevatedEdgeExit, 'y' | 'down'>, outM: number): number => Math.max(0, e.y - Math.max(0, outM) * e.down);

/** How far past the middle of its end a side of the road crosses the map edge: at a slant, one side does so sooner. */
export function sideReachM(e: Pick<EdgeExit, 'side' | 'dirX' | 'dirZ' | 'halfWidth'>, side: -1 | 1): number {
  const slant = e.side === 'north' || e.side === 'south' ? -e.dirX / e.dirZ : e.dirZ / e.dirX;
  return slant * e.halfWidth * side;
}

function buildBoundaryStub(
  nodes: readonly CityRoadNode[],
  edges: readonly CityRoadEdge[],
  n: CityRoadNode,
  halfExtent: number,
): EdgeExit | null {
  if (n.neighbors.length !== 1) return null;
  if (Math.max(Math.abs(n.x), Math.abs(n.z)) < halfExtent - EDGE_EXIT_MARGIN_M) return null;
  const inner = nodes[n.neighbors[0]];
  const len = Math.hypot(n.x - inner.x, n.z - inner.z);
  if (len < 1) return null;
  const dirX = (n.x - inner.x) / len;
  const dirZ = (n.z - inner.z) / len;
  const tx = dirX > 1e-3 ? (halfExtent - n.x) / dirX : dirX < -1e-3 ? (-halfExtent - n.x) / dirX : Infinity;
  const tz = dirZ > 1e-3 ? (halfExtent - n.z) / dirZ : dirZ < -1e-3 ? (-halfExtent - n.z) / dirZ : Infinity;
  const t = Math.min(tx, tz);
  if (!Number.isFinite(t) || t < 0 || t > EDGE_EXIT_MARGIN_M * 3) return null;
  const edge = edges.find((e) => (e.a === n.id && e.b === inner.id) || (e.b === n.id && e.a === inner.id));
  const side = tx <= tz ? (dirX > 0 ? 'east' : 'west') : dirZ > 0 ? 'south' : 'north';
  return {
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
  };
}

/**
 * All ground-level dead ends heading out across the map border (before exit deduplication),
 * used by rendering to close interior gaps between clamped OSM endpoints and the border wall.
 */
export function findGroundBoundaryStubs(
  nodes: readonly CityRoadNode[],
  edges: readonly CityRoadEdge[],
  halfExtent: number,
): EdgeExit[] {
  const stubs: EdgeExit[] = [];
  for (const n of nodes) {
    if ((n.y ?? 0) > 0.5) continue;
    const stub = buildBoundaryStub(nodes, edges, n, halfExtent);
    if (stub) stubs.push(stub);
  }
  return stubs;
}

/**
 * Elevated dead ends near the map edge pointing outward, so freeways continue cleanly to a
 * border viaduct barrier instead of ending in mid-air inside the wall. One lower than `down.belowM` comes down to the
 * ground outside, so that it does not stand across the other ways out.
 */
export function findElevatedEdgeExits(
  nodes: readonly CityRoadNode[],
  edges: readonly CityRoadEdge[],
  halfExtent: number,
  down: { belowM: number; grade: number } = { belowM: 0, grade: 0 },
): ElevatedEdgeExit[] {
  const exits: ElevatedEdgeExit[] = [];
  for (const n of nodes) {
    const ny = n.y ?? 0;
    if (ny <= 0.5) continue;
    const stub = buildBoundaryStub(nodes, edges, n, halfExtent);
    if (!stub) continue;
    exits.push({ ...stub, y: ny, down: ny < down.belowM ? down.grade : 0 });
  }
  return exits;
}

/**
 * The ways out of town: ground-level dead ends near the map edge whose road
 * points outwards. North is -z, as on the minimap.
 */
export function findEdgeExits(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], halfExtent: number): EdgeExit[] {
  const exits = findGroundBoundaryStubs(nodes, edges, halfExtent);
  if (exits.length <= 1) return exits;
  // Deduplicate overlapping exits on the same map border (e.g. parallel lanes or split ramps meeting the edge).
  const ranked = [...exits].sort((a, b) => {
    if (b.halfWidth !== a.halfWidth) return b.halfWidth - a.halfWidth;
    const normA = a.side === 'north' || a.side === 'south' ? Math.abs(a.dirZ) : Math.abs(a.dirX);
    const normB = b.side === 'north' || b.side === 'south' ? Math.abs(b.dirZ) : Math.abs(b.dirX);
    return normB - normA;
  });
  const kept: EdgeExit[] = [];
  for (const e of ranked) {
    const posE = e.side === 'north' || e.side === 'south' ? e.edgeX : e.edgeZ;
    const overlaps = kept.some((k) => {
      if (k.side !== e.side) return false;
      const posK = k.side === 'north' || k.side === 'south' ? k.edgeX : k.edgeZ;
      return Math.abs(posK - posE) < Math.max(12, k.halfWidth + e.halfWidth + 4);
    });
    if (!overlaps) kept.push(e);
  }
  kept.sort((a, b) => a.node - b.node);
  return kept;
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

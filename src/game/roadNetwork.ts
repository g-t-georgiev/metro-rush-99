import type { CityRoadNode } from './cityBake';

/*
 * Roads at any angle. A level's straight grid gives the first junctions;
 * `paths` (polylines of road) are then laid over it. Wherever a path crosses
 * a road already there, or ends on one, a junction is made (or found), so
 * every road meets every other at a node and the AI's road graph stays one
 * connected network. Node ids stay the index into `nodes`, and the grid's own
 * nodes keep the ids they had.
 */

/** A polyline of road from the level file, with its width. */
export interface RoadPathSpec {
  points: ReadonlyArray<readonly [number, number]>;
  widthM: number;
}

/** One stretch of road between two junctions or bends. */
export interface CityRoadEdge {
  a: number;
  b: number;
  halfWidth: number;
  /** Laid from a level path (drawn and surfaced as its own strip); grid roads are drawn as whole lines. */
  path: boolean;
}

/** A path ending this close to a junction (or a point of road) joins it rather than stopping short. */
export const ROAD_SNAP_M = 4;
/** Junction frames are kept to this range: two roads at right angles share one. */
const QUARTER = Math.PI / 2;

/** The frame angle of a road running along (dx, dz), folded into [-45°, 45°): 0 for north-south and east-west. */
export function junctionAxis(dx: number, dz: number): number {
  // Heading 0 runs along -z, as cars measure it.
  let a = Math.atan2(-dx, -dz);
  a = ((a % QUARTER) + QUARTER) % QUARTER;
  return a >= QUARTER / 2 ? a - QUARTER : a;
}

/** The grid's edges, read back from its nodes' neighbour lists (each pair once). */
export function edgesFromNodes(nodes: readonly CityRoadNode[], halfWidth: number): CityRoadEdge[] {
  const out: CityRoadEdge[] = [];
  for (const n of nodes) {
    for (const id of n.neighbors) if (id > n.id) out.push({ a: n.id, b: id, halfWidth, path: false });
  }
  return out;
}

function link(nodes: CityRoadNode[], a: number, b: number): void {
  if (a === b) return;
  if (!nodes[a].neighbors.includes(b)) nodes[a].neighbors.push(b);
  if (!nodes[b].neighbors.includes(a)) nodes[b].neighbors.push(a);
}

function unlink(nodes: CityRoadNode[], a: number, b: number): void {
  nodes[a].neighbors = nodes[a].neighbors.filter((n) => n !== b);
  nodes[b].neighbors = nodes[b].neighbors.filter((n) => n !== a);
}

function addNode(nodes: CityRoadNode[], x: number, z: number, axisRad: number): number {
  const id = nodes.length;
  nodes.push({ id, x, z, neighbors: [], axisRad });
  return id;
}

/** The node within ROAD_SNAP_M of (x, z), nearest first; -1 when there is none. */
function nodeNear(nodes: readonly CityRoadNode[], x: number, z: number): number {
  let best = -1;
  let bestD = ROAD_SNAP_M;
  for (const n of nodes) {
    const d = Math.hypot(n.x - x, n.z - z);
    if (d < bestD) {
      bestD = d;
      best = n.id;
    }
  }
  return best;
}

/** Where segments p0-p1 and q0-q1 cross, as fractions along each; null when they don't (or are parallel). */
function crossing(
  p0x: number, p0z: number, p1x: number, p1z: number,
  q0x: number, q0z: number, q1x: number, q1z: number,
): { t: number; u: number } | null {
  const rx = p1x - p0x;
  const rz = p1z - p0z;
  const sx = q1x - q0x;
  const sz = q1z - q0z;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((q0x - p0x) * sz - (q0z - p0z) * sx) / den;
  const u = ((q0x - p0x) * rz - (q0z - p0z) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
}

/**
 * The edge that a point on the road from `a` toward `b` lies on now. After a
 * split, a-b is two edges a-n-b; walking from `a` finds the piece holding (x, z).
 */
function edgeHolding(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], e: CityRoadEdge, x: number, z: number): CityRoadEdge {
  if (edges.includes(e)) return e;
  let best = e;
  let bestD = Infinity;
  for (const f of edges) {
    const A = nodes[f.a];
    const B = nodes[f.b];
    const lx = B.x - A.x;
    const lz = B.z - A.z;
    const len2 = lx * lx + lz * lz || 1;
    const t = Math.max(0, Math.min(1, ((x - A.x) * lx + (z - A.z) * lz) / len2));
    const d = Math.hypot(A.x + lx * t - x, A.z + lz * t - z);
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best;
}

/**
 * Lays `paths` into the road network in place: splits the roads they cross,
 * joins the junctions they end at or pass through, and adds their own edges.
 */
export function addRoadPaths(nodes: CityRoadNode[], edges: CityRoadEdge[], paths: readonly RoadPathSpec[]): void {
  for (const path of paths) {
    const halfWidth = path.widthM * 0.5;
    for (let k = 0; k + 1 < path.points.length; k++) {
      const [px, pz] = path.points[k];
      const [qx, qz] = path.points[k + 1];
      const axis = junctionAxis(qx - px, qz - pz);
      const len = Math.hypot(qx - px, qz - pz);
      if (len < 1e-6) continue;

      // Every point along this piece where it meets the network, by distance along it.
      const cuts: Array<{ t: number; node: number }> = [];
      const at = (t: number, x: number, z: number): void => {
        const near = nodeNear(nodes, x, z);
        cuts.push({ t, node: near >= 0 ? near : addNode(nodes, x, z, axis) });
      };
      at(0, px, pz);
      at(1, qx, qz);

      // Junctions it passes over or close by.
      for (const n of nodes) {
        const t = ((n.x - px) * (qx - px) + (n.z - pz) * (qz - pz)) / (len * len);
        if (t <= 0 || t >= 1) continue;
        const d = Math.hypot(px + (qx - px) * t - n.x, pz + (qz - pz) * t - n.z);
        if (d < ROAD_SNAP_M) cuts.push({ t, node: n.id });
      }

      // Roads it crosses: split each at the crossing with a new junction there.
      const crossings: Array<{ edge: CityRoadEdge; t: number; x: number; z: number }> = [];
      for (const e of edges) {
        const A = nodes[e.a];
        const B = nodes[e.b];
        const hit = crossing(px, pz, qx, qz, A.x, A.z, B.x, B.z);
        if (!hit) continue;
        const elen = Math.hypot(B.x - A.x, B.z - A.z);
        // Crossing at (or next to) an end of that road is the junction already found.
        if (hit.u * elen < ROAD_SNAP_M || (1 - hit.u) * elen < ROAD_SNAP_M) continue;
        crossings.push({ edge: e, t: hit.t, x: px + (qx - px) * hit.t, z: pz + (qz - pz) * hit.t });
      }
      for (const c of crossings) {
        const near = nodeNear(nodes, c.x, c.z);
        const e = edgeHolding(nodes, edges, c.edge, c.x, c.z);
        let id = near;
        if (id < 0 || (id !== e.a && id !== e.b)) {
          const A = nodes[e.a];
          const B = nodes[e.b];
          id = near >= 0 ? near : addNode(nodes, c.x, c.z, junctionAxis(B.x - A.x, B.z - A.z));
          unlink(nodes, e.a, e.b);
          edges.splice(edges.indexOf(e), 1);
          link(nodes, e.a, id);
          link(nodes, id, e.b);
          edges.push({ a: e.a, b: id, halfWidth: e.halfWidth, path: e.path }, { a: id, b: e.b, halfWidth: e.halfWidth, path: e.path });
        }
        cuts.push({ t: c.t, node: id });
      }

      // Chain the cuts in order with this path's own edges.
      cuts.sort((p, q) => p.t - q.t);
      let prev = -1;
      for (const c of cuts) {
        if (prev >= 0 && c.node !== prev && !nodes[prev].neighbors.includes(c.node)) {
          link(nodes, prev, c.node);
          edges.push({ a: prev, b: c.node, halfWidth, path: true });
        }
        prev = c.node;
      }
    }
  }
}

/** The shortest distance from (x, z) to the centre line of `e`. */
export function distanceToEdge(nodes: readonly CityRoadNode[], e: CityRoadEdge, x: number, z: number): number {
  const A = nodes[e.a];
  const B = nodes[e.b];
  const lx = B.x - A.x;
  const lz = B.z - A.z;
  const len2 = lx * lx + lz * lz || 1;
  const t = Math.max(0, Math.min(1, ((x - A.x) * lx + (z - A.z) * lz) / len2));
  return Math.hypot(A.x + lx * t - x, A.z + lz * t - z);
}

/** (dx, dz) in world terms, turned into a junction's own frame (whose roads run along its x and z). */
export function toJunctionFrame(axisRad: number, dx: number, dz: number): { x: number; z: number } {
  const c = Math.cos(axisRad);
  const s = Math.sin(axisRad);
  return { x: dx * c - dz * s, z: dx * s + dz * c };
}

/** A point (lx, lz) in a junction's frame, back in world terms (the inverse of `toJunctionFrame`). */
export function fromJunctionFrame(axisRad: number, lx: number, lz: number): { x: number; z: number } {
  const c = Math.cos(axisRad);
  const s = Math.sin(axisRad);
  return { x: lx * c + lz * s, z: -lx * s + lz * c };
}

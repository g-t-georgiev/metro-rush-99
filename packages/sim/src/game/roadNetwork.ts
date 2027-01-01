import { cellKey as smallCellKey } from '../engine/cellKey';
import { flatLength } from '../engine/math';
import { OpenSquares } from '../engine/openSquares';
import { SquareLists } from '../engine/squareLists';
import { CITY_STORE } from './content/cityStore';
import type { CityRoadNode } from './cityBake';

/*
 * Roads at any angle. A level's straight grid gives the first junctions;
 * `paths` (polylines of road) are then laid over it. Wherever a path crosses
 * a road already there, or ends on one, a junction is made (or found), so
 * every road meets every other at a node and the AI's road graph stays one
 * connected network. Node ids stay the index into `nodes`, and the grid's own
 * nodes keep the ids they had.
 *
 * Paths can bend in arcs (`curveRadiusM`) and rise onto decks (a point's
 * third number is its height). Roads only meet where they are at the same
 * height, so a raised freeway passes over the streets under it, and its ramps
 * join them where they come down.
 */

/** A path point: `[x, z]` on the ground, or `[x, z, y]` raised `y` metres. */
export type RoadPathPoint = readonly [number, number] | readonly [number, number, number];

/** A polyline of road from the level file, with its width. */
export interface RoadPathSpec {
  points: ReadonlyArray<RoadPathPoint>;
  widthM: number;
  /** Each bend becomes an arc of this radius (0 or missing: sharp corners). */
  curveRadiusM?: number;
  /** Arterial `street` (the default), side-street `local`, or `freeway`: only arterials get traffic lights. */
  kind?: 'street' | 'local' | 'freeway';
  /** Traffic drives only from the first point to the last. */
  oneWay?: boolean;
  name?: string;
}

/** One stretch of road between two junctions or bends. */
export interface CityRoadEdge {
  a: number;
  b: number;
  halfWidth: number;
  /** Laid from a level path (drawn and surfaced as its own strip); grid roads are drawn as whole lines. */
  path: boolean;
  /** Part of a freeway (or its ramps). */
  freeway?: boolean;
  /** A side street: junctions it makes with an arterial have no lights. */
  local?: boolean;
  /** Traffic drives only from `a` to `b`. */
  oneWay?: boolean;
  /** The street it is part of, as in the level (`streetNames.ts` words it). */
  name?: string;
  /** Number of travel lanes per direction (all of them on a one-way road), derived from width and road class. */
  lanesPerSide?: number;
  /** Canonical right-hand travel lane offset from road centerline (m); one-way traffic also uses the left-hand mirror of it. */
  laneOffsetM?: number;
  /** The left lane of this one-way road runs into a lane of a road the other way beside it: drivers keep to the right one. */
  leftIsMet?: true;
  /** Posted cruise speed limit along this edge (m/s). */
  speedLimitMs?: number;
  /** True when entering an arterial junction without signals (yield right-of-way). */
  yieldsToArterial?: boolean;
  /** True when this segment forms a freeway/ramp merge approach. */
  isMerge?: boolean;
}

/** A path ending this close to a junction (or a point of road) joins it rather than stopping short. */
export const ROAD_SNAP_M = 4;
/** Roads further apart in height than this pass over one another instead of meeting. */
export const ROAD_LEVEL_M = 1.5;
/** A road higher than this is on a deck (drawn, held up and collided with as one). */
export const DECK_MIN_Y_M = 0.3;
/** Arcs are drawn with a point every this many radians of turn. */
const ARC_STEP_RAD = (8 * Math.PI) / 180;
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
    for (const id of n.neighbors) if (id > n.id) out.push({ a: n.id, b: id, halfWidth, path: false, freeway: false });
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

function addNode(nodes: CityRoadNode[], x: number, z: number, y: number, axisRad: number): number {
  const id = nodes.length;
  const node: CityRoadNode = { id, x, z, neighbors: [], axisRad };
  if (y > 0) node.y = y;
  nodes.push(node);
  return id;
}

/** Height of a node (0 on the ground). */
export function nodeY(n: Readonly<CityRoadNode>): number {
  return n.y ?? 0;
}

/** Where the junctions and roads laid so far are, so a new road looks only at those near it. */
class NetworkIndex {
  private static readonly CELL_M = 64;
  private readonly nodeCells = new Map<number, CityRoadNode[]>();
  private readonly edgeCells = new Map<number, CityRoadEdge[]>();
  /** The order roads were laid in, for those still whole (a split one is gone). */
  private readonly order = new Map<CityRoadEdge, number>();
  private laid = 0;

  constructor(private readonly nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[]) {
    for (const n of nodes) this.addNode(n);
    for (const e of edges) this.addEdge(e);
  }

  public addNode(n: CityRoadNode): void {
    this.eachCell(n.x, n.x, n.z, n.z, (k) => put(this.nodeCells, k, n));
  }

  public addEdge(e: CityRoadEdge): void {
    const A = this.nodes[e.a];
    const B = this.nodes[e.b];
    this.order.set(e, this.laid++);
    this.eachCell(Math.min(A.x, B.x), Math.max(A.x, B.x), Math.min(A.z, B.z), Math.max(A.z, B.z), (k) => put(this.edgeCells, k, e));
  }

  public removeEdge(e: CityRoadEdge): void {
    this.order.delete(e);
  }

  /** Junctions inside a box, oldest first. */
  public nodesIn(minX: number, maxX: number, minZ: number, maxZ: number): CityRoadNode[] {
    const out: CityRoadNode[] = [];
    this.eachCell(minX, maxX, minZ, maxZ, (k) => {
      for (const n of this.nodeCells.get(k) ?? []) if (n.x >= minX && n.x <= maxX && n.z >= minZ && n.z <= maxZ) out.push(n);
    });
    return out.sort((a, b) => a.id - b.id);
  }

  /** Roads that may reach into a box, oldest first. */
  public edgesIn(minX: number, maxX: number, minZ: number, maxZ: number): CityRoadEdge[] {
    const out = new Set<CityRoadEdge>();
    this.eachCell(minX, maxX, minZ, maxZ, (k) => {
      for (const e of this.edgeCells.get(k) ?? []) if (this.order.has(e)) out.add(e);
    });
    return [...out].sort((a, b) => this.order.get(a)! - this.order.get(b)!);
  }

  private eachCell(minX: number, maxX: number, minZ: number, maxZ: number, visit: (key: number) => void): void {
    const c = NetworkIndex.CELL_M;
    for (let i = Math.floor(minX / c); i <= Math.floor(maxX / c); i++) for (let j = Math.floor(minZ / c); j <= Math.floor(maxZ / c); j++) visit((i + 32768) * 65536 + (j + 32768));
  }
}

function put<T>(cells: Map<number, T[]>, key: number, value: T): void {
  const cell = cells.get(key);
  if (cell) cell.push(value);
  else cells.set(key, [value]);
}

/** The node within ROAD_SNAP_M of (x, z) at about height y, nearest first; -1 when there is none. */
function nodeNear(index: NetworkIndex, x: number, z: number, y: number): number {
  let best = -1;
  let bestD = ROAD_SNAP_M;
  for (const n of index.nodesIn(x - ROAD_SNAP_M, x + ROAD_SNAP_M, z - ROAD_SNAP_M, z + ROAD_SNAP_M)) {
    if (Math.abs(nodeY(n) - y) > ROAD_LEVEL_M) continue;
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
 * A path's points with every bend rounded into an arc of `radius` (heights
 * blend along it). A bend too tight for the radius between short legs gets
 * the biggest arc that fits in half of each leg.
 */
export function expandPath(points: ReadonlyArray<RoadPathPoint>, radius = 0): Array<[number, number, number]> {
  const pts = points.map((p): [number, number, number] => [p[0], p[1], p[2] ?? 0]);
  if (radius <= 0 || pts.length < 3) return pts;
  const out: Array<[number, number, number]> = [pts[0]];
  for (let i = 1; i + 1 < pts.length; i++) {
    const [ax, az, ay] = pts[i - 1];
    const [px, pz, py] = pts[i];
    const [bx, bz, by] = pts[i + 1];
    const lenIn = Math.hypot(px - ax, pz - az);
    const lenOut = Math.hypot(bx - px, bz - pz);
    if (lenIn < 1e-6 || lenOut < 1e-6) continue;
    const ux = (px - ax) / lenIn;
    const uz = (pz - az) / lenIn;
    const vx = (bx - px) / lenOut;
    const vz = (bz - pz) / lenOut;
    const cross = ux * vz - uz * vx;
    const turn = Math.atan2(Math.abs(cross), ux * vx + uz * vz);
    if (turn < 0.02) {
      out.push(pts[i]);
      continue;
    }
    const half = Math.tan(turn / 2);
    const d = Math.min(radius * half, lenIn * 0.5, lenOut * 0.5);
    const r = d / half;
    const t1: [number, number, number] = [px - ux * d, pz - uz * d, ay + (py - ay) * ((lenIn - d) / lenIn)];
    const t2: [number, number, number] = [px + vx * d, pz + vz * d, py + (by - py) * (d / lenOut)];
    // The centre is off to the side the road turns towards: (-uz, ux) leans the way of a positive cross.
    const side = Math.sign(cross);
    const cx = t1[0] - uz * r * side;
    const cz = t1[1] + ux * r * side;
    const rx = t1[0] - cx;
    const rz = t1[1] - cz;
    // Sweep the arc the way that ends on t2.
    const sweep = Math.abs(Math.cos(turn) * rx - Math.sin(turn) * rz + cx - t2[0]) + Math.abs(Math.sin(turn) * rx + Math.cos(turn) * rz + cz - t2[1]) < 1e-3 * r + 1e-6 ? turn : -turn;
    const steps = Math.max(2, Math.ceil(turn / ARC_STEP_RAD));
    out.push(t1);
    for (let k = 1; k < steps; k++) {
      const f = k / steps;
      const a = sweep * f;
      out.push([cx + rx * Math.cos(a) - rz * Math.sin(a), cz + rx * Math.sin(a) + rz * Math.cos(a), t1[2] + (t2[2] - t1[2]) * f]);
    }
    out.push(t2);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * Inserts gentle ease-in / ease-out vertical transition samples around sharp
 * grade breaks (crests and sags) while preserving exact start/end anchors and
 * XZ centerline geometry. Safe on flat paths (returns them unchanged).
 */
export function smoothVerticalTransitions(
  points: ReadonlyArray<RoadPathPoint>,
  transitionM = 14,
): Array<[number, number, number]> {
  const pts = points.map((p): [number, number, number] => [p[0], p[1], p[2] ?? 0]);
  if (pts.length < 3 || transitionM <= 0) return pts;
  const hasElevation = pts.some((p) => p[2] > 0.05);
  if (!hasElevation) return pts;

  const out: Array<[number, number, number]> = [pts[0]];
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = pts[i - 1];
    const p = pts[i];
    const b = pts[i + 1];
    const lenIn = Math.hypot(p[0] - a[0], p[1] - a[1]);
    const lenOut = Math.hypot(b[0] - p[0], b[1] - p[1]);
    if (lenIn < 2 || lenOut < 2) {
      out.push(p);
      continue;
    }
    const gIn = (p[2] - a[2]) / lenIn;
    const gOut = (b[2] - p[2]) / lenOut;
    if (Math.abs(gOut - gIn) < 0.03) {
      out.push(p);
      continue;
    }
    const dIn = Math.min(transitionM, lenIn * 0.35);
    const dOut = Math.min(transitionM, lenOut * 0.35);
    const fIn = dIn / lenIn;
    const fOut = dOut / lenOut;
    const p0: [number, number, number] = [p[0] + (a[0] - p[0]) * fIn, p[1] + (a[1] - p[1]) * fIn, p[2] + (a[2] - p[2]) * fIn];
    const p2: [number, number, number] = [p[0] + (b[0] - p[0]) * fOut, p[1] + (b[1] - p[1]) * fOut, p[2] + (b[2] - p[2]) * fOut];
    // Quadratic Bézier midpoint for smooth crest/sag arc (keeps XZ nearly identical).
    const pm: [number, number, number] = [
      0.25 * p0[0] + 0.5 * p[0] + 0.25 * p2[0],
      0.25 * p0[1] + 0.5 * p[1] + 0.25 * p2[1],
      Math.max(0, 0.25 * p0[2] + 0.5 * p[2] + 0.25 * p2[2]),
    ];
    out.push(p0, pm, p2);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * Lays `paths` into the road network in place: splits the roads they cross
 * at their height, joins the junctions they end at or pass through, and adds
 * their own edges.
 */
export function addRoadPaths(nodes: CityRoadNode[], edges: CityRoadEdge[], paths: readonly RoadPathSpec[]): void {
  const index = new NetworkIndex(nodes, edges);
  const newNode = (x: number, z: number, y: number, axisRad: number): number => {
    const id = addNode(nodes, x, z, y, axisRad);
    index.addNode(nodes[id]);
    return id;
  };
  const newEdge = (e: CityRoadEdge): void => {
    edges.push(e);
    index.addEdge(e);
  };
  for (const path of paths) {
    const halfWidth = path.widthM * 0.5;
    const freeway = path.kind === 'freeway';
    const local = path.kind === 'local';
    const own = { ...(path.oneWay ? { oneWay: true } : {}), ...(path.name ? { name: path.name } : {}) };
    const pts = expandPath(path.points, path.curveRadiusM ?? 0);
    for (let k = 0; k + 1 < pts.length; k++) {
      const [px, pz, py] = pts[k];
      const [qx, qz, qy] = pts[k + 1];
      const axis = junctionAxis(qx - px, qz - pz);
      const len = Math.hypot(qx - px, qz - pz);
      if (len < 1e-6) continue;
      const yAt = (t: number): number => py + (qy - py) * t;

      // Every point along this piece where it meets the network, by distance along it.
      const cuts: Array<{ t: number; node: number }> = [];
      const at = (t: number, x: number, z: number, y: number): void => {
        const near = nodeNear(index, x, z, y);
        cuts.push({ t, node: near >= 0 ? near : newNode(x, z, y, axis) });
      };
      at(0, px, pz, py);
      at(1, qx, qz, qy);

      // Junctions it passes over or close by, at its own height.
      const [minX, maxX, minZ, maxZ] = [Math.min(px, qx) - ROAD_SNAP_M, Math.max(px, qx) + ROAD_SNAP_M, Math.min(pz, qz) - ROAD_SNAP_M, Math.max(pz, qz) + ROAD_SNAP_M];
      for (const n of index.nodesIn(minX, maxX, minZ, maxZ)) {
        const t = ((n.x - px) * (qx - px) + (n.z - pz) * (qz - pz)) / (len * len);
        if (t <= 0 || t >= 1) continue;
        if (Math.abs(nodeY(n) - yAt(t)) > ROAD_LEVEL_M) continue;
        const d = Math.hypot(px + (qx - px) * t - n.x, pz + (qz - pz) * t - n.z);
        if (d < ROAD_SNAP_M) cuts.push({ t, node: n.id });
      }

      // Roads it crosses at the same height: split each at the crossing with a new junction there.
      const crossings: Array<{ edge: CityRoadEdge; t: number; x: number; z: number; y: number }> = [];
      for (const e of index.edgesIn(minX, maxX, minZ, maxZ)) {
        const A = nodes[e.a];
        const B = nodes[e.b];
        const hit = crossing(px, pz, qx, qz, A.x, A.z, B.x, B.z);
        if (!hit) continue;
        const ey = nodeY(A) + (nodeY(B) - nodeY(A)) * hit.u;
        // One passes over the other.
        if (Math.abs(ey - yAt(hit.t)) > ROAD_LEVEL_M) continue;
        const elen = Math.hypot(B.x - A.x, B.z - A.z);
        // Crossing at (or next to) an end of that road is the junction already found.
        if (hit.u * elen < ROAD_SNAP_M || (1 - hit.u) * elen < ROAD_SNAP_M) continue;
        crossings.push({ edge: e, t: hit.t, x: px + (qx - px) * hit.t, z: pz + (qz - pz) * hit.t, y: ey });
      }
      for (const c of crossings) {
        const near = nodeNear(index, c.x, c.z, c.y);
        const e = edgeHolding(nodes, edges, c.edge, c.x, c.z);
        let id = near;
        if (id < 0 || (id !== e.a && id !== e.b)) {
          const A = nodes[e.a];
          const B = nodes[e.b];
          id = near >= 0 ? near : newNode(c.x, c.z, c.y, junctionAxis(B.x - A.x, B.z - A.z));
          unlink(nodes, e.a, e.b);
          edges.splice(edges.indexOf(e), 1);
          index.removeEdge(e);
          link(nodes, e.a, id);
          link(nodes, id, e.b);
          newEdge({ ...e, a: e.a, b: id });
          newEdge({ ...e, a: id, b: e.b });
        }
        cuts.push({ t: c.t, node: id });
      }

      // Chain the cuts in order with this path's own edges.
      cuts.sort((p, q) => p.t - q.t);
      let prev = -1;
      for (const c of cuts) {
        if (prev >= 0 && c.node !== prev && !nodes[prev].neighbors.includes(c.node)) {
          link(nodes, prev, c.node);
          newEdge({ a: prev, b: c.node, halfWidth, path: true, freeway, local, ...own });
        }
        prev = c.node;
      }
    }
  }
}

/**
 * Turns the lights off where they don't belong: junctions up on decks, and
 * any where fewer than three arterial roads meet (a side street joining a
 * boulevard gives way instead; freeway merges and ramps just merge).
 */
export function markFreewayJunctions(nodes: CityRoadNode[], edges: readonly CityRoadEdge[]): void {
  const arterialLegs = new Map<number, number>();
  for (const e of edges) {
    if (e.freeway || e.local) continue;
    arterialLegs.set(e.a, (arterialLegs.get(e.a) ?? 0) + 1);
    arterialLegs.set(e.b, (arterialLegs.get(e.b) ?? 0) + 1);
  }
  for (const n of nodes) {
    if (nodeY(n) > DECK_MIN_Y_M || (n.neighbors.length > 0 && (arterialLegs.get(n.id) ?? 0) < 3)) n.noSignal = true;
  }
}

/** From a lane's centre to the road's edge at least this much: half a car plus the rail. */
const LANE_EDGE_CLEAR_M = 1.6;
/** A one-way road at least this wide each side of its centre has two lanes. */
const TWO_LANE_HALF_M = 4.6;

/** Canonical symmetric key for an undirected road edge `(a, b)`: a number, as drivers look up roads many times a step. */
export function roadEdgeKey(a: number, b: number): number {
  return a < b ? smallCellKey(a, b) : smallCellKey(b, a);
}

/** Builds a fast O(1) lookup map from undirected edge key to `CityRoadEdge`. */
export function buildEdgeLookup(edges: readonly CityRoadEdge[] | undefined): Map<number, CityRoadEdge> {
  const map = new Map<number, CityRoadEdge>();
  if (!edges) return map;
  for (const e of edges) map.set(roadEdgeKey(e.a, e.b), e);
  return map;
}

/**
 * Annotates every road edge with spline-graph traffic parameters: lanes per side,
 * right-hand lane offset, speed limit, arterial yield flags, and merge detection.
 */
export function annotateRoadGraphEdges(nodes: readonly CityRoadNode[], edges: CityRoadEdge[]): void {
  const nodeHasArterial = new Set<number>();
  const nodeHasFreeway = new Set<number>();
  for (const e of edges) {
    if (!e.local && !e.freeway) {
      nodeHasArterial.add(e.a);
      nodeHasArterial.add(e.b);
    }
    if (e.freeway) {
      nodeHasFreeway.add(e.a);
      nodeHasFreeway.add(e.b);
    }
  }

  for (const e of edges) {
    const lanes = e.oneWay
      ? Math.max(1, Math.round((e.halfWidth * 2 - 2) / 3.6))
      : e.freeway
      ? Math.max(2, Math.min(3, Math.round(e.halfWidth / 3.8)))
      : e.local
        ? 1
        : Math.max(1, Math.min(2, Math.round(e.halfWidth / 4.5)));
    e.lanesPerSide = lanes;
    // On a narrow ramp the lane moves in, so a car keeps clear of the rail.
    // One-way with room for a single car: down the middle. Wider, either lane (the driver picks a side).
    if (e.oneWay) e.laneOffsetM = e.halfWidth < TWO_LANE_HALF_M ? 0 : e.halfWidth * 0.45;
    else e.laneOffsetM = Math.min(Math.max(2.4, Math.min(4.8, e.halfWidth * 0.44)), Math.max(1, e.halfWidth - LANE_EDGE_CLEAR_M));
    e.speedLimitMs = e.freeway ? 26 : e.local ? 11.5 : e.halfWidth >= 9 ? 16 : 14;

    const aNoSignal = Boolean(nodes[e.a]?.noSignal);
    const bNoSignal = Boolean(nodes[e.b]?.noSignal);
    e.yieldsToArterial = Boolean(
      e.local &&
        ((nodeHasArterial.has(e.a) && aNoSignal) || (nodeHasArterial.has(e.b) && bNoSignal)),
    );
    const aRamp = Boolean(nodes[e.a] && nodeY(nodes[e.a]) <= DECK_MIN_Y_M && nodeHasFreeway.has(e.a));
    const bRamp = Boolean(nodes[e.b] && nodeY(nodes[e.b]) <= DECK_MIN_Y_M && nodeHasFreeway.has(e.b));
    e.isMerge = Boolean(!e.freeway && (aRamp || bRamp));
  }
}

/** Whether `e` runs up on a deck at either end (a ramp or a raised road). */
export function isDeckEdge(nodes: readonly CityRoadNode[], e: CityRoadEdge): boolean {
  return Math.max(nodeY(nodes[e.a]), nodeY(nodes[e.b])) > DECK_MIN_Y_M;
}

/** The height of `e`'s road surface level with (x, z) (its ends' heights blended along it). */
export function edgeHeightAt(nodes: readonly CityRoadNode[], e: CityRoadEdge, x: number, z: number): number {
  const A = nodes[e.a];
  const B = nodes[e.b];
  const lx = B.x - A.x;
  const lz = B.z - A.z;
  const len2 = lx * lx + lz * lz || 1;
  const t = Math.max(0, Math.min(1, ((x - A.x) * lx + (z - A.z) * lz) / len2));
  return nodeY(A) + (nodeY(B) - nodeY(A)) * t;
}

/** The shortest distance from (x, z) to the centre line of `e`. */
/** The part of a road edge the plan lookups need. */
export type EdgeBand = Readonly<Pick<CityRoadEdge, 'a' | 'b' | 'halfWidth'>>;

export function distanceToEdge(nodes: readonly CityRoadNode[], e: EdgeBand, x: number, z: number): number {
  const A = nodes[e.a];
  const B = nodes[e.b];
  const lx = B.x - A.x;
  const lz = B.z - A.z;
  const len2 = lx * lx + lz * lz || 1;
  const t = Math.max(0, Math.min(1, ((x - A.x) * lx + (z - A.z) * lz) / len2));
  return flatLength(A.x + lx * t - x, A.z + lz * t - z);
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

/** Whether (x, z) is certainly further than `reachM` from a road: a quick look at the box round it. */
function isBeyond(nodes: readonly CityRoadNode[], e: EdgeBand, x: number, z: number, reachM: number): boolean {
  const A = nodes[e.a];
  const B = nodes[e.b];
  const r = reachM + 1e-6;
  return (x < A.x - r && x < B.x - r) || (x > A.x + r && x > B.x + r) || (z < A.z - r && z < B.z - r) || (z > A.z + r && z > B.z + r);
}

/** Whether a road covers (x, z), its edge included. */
export function coversPoint(nodes: readonly CityRoadNode[], e: EdgeBand, x: number, z: number): boolean {
  return !isBeyond(nodes, e, x, z, e.halfWidth) && distanceToEdge(nodes, e, x, z) <= e.halfWidth;
}

/** Whether (x, z) is less than `reachM` from the middle line of a road. */
export function isWithin(nodes: readonly CityRoadNode[], e: EdgeBand, x: number, z: number, reachM: number): boolean {
  return !isBeyond(nodes, e, x, z, reachM) && distanceToEdge(nodes, e, x, z) < reachM;
}

/** Size of the squares in which roads are looked up, metres. */
const INDEX_CELL_M = 32;
const NONE: readonly never[] = [];

/** A list of roads by square: which ones, as numbers, and the squares asked about of late ready to use. */
interface RoadsBySquare {
  /** As the list was when it was sorted. */
  roads: readonly EdgeBand[];
  lists: SquareLists;
  open: OpenSquares<readonly EdgeBand[]>;
}
const bySquare = new WeakMap<readonly EdgeBand[], RoadsBySquare>();

function cellKey(ix: number, iz: number): number {
  return (ix + 4096) * 8192 + (iz + 4096);
}

/** Puts every road in the squares its band passes through. */
function sortBySquare(nodes: readonly CityRoadNode[], edges: readonly EdgeBand[]): RoadsBySquare {
  const lists = new SquareLists((put) =>
    edges.forEach((e, i) => {
      const A = nodes[e.a];
      const B = nodes[e.b];
      const r = e.halfWidth + 0.5;
      const ix1 = Math.floor((Math.max(A.x, B.x) + r) / INDEX_CELL_M);
      const iz1 = Math.floor((Math.max(A.z, B.z) + r) / INDEX_CELL_M);
      for (let ix = Math.floor((Math.min(A.x, B.x) - r) / INDEX_CELL_M); ix <= ix1; ix++) {
        for (let iz = Math.floor((Math.min(A.z, B.z) - r) / INDEX_CELL_M); iz <= iz1; iz++) {
          if (distanceToEdge(nodes, e, (ix + 0.5) * INDEX_CELL_M, (iz + 0.5) * INDEX_CELL_M) <= r + INDEX_CELL_M * 0.7072) put(ix, iz, i);
        }
      }
    }),
  );
  return { roads: edges.slice(), lists, open: new OpenSquares(CITY_STORE.roads.openSquares) };
}

/**
 * The edges of `edges` whose road could cover (x, z), in their order there. The
 * squares are worked out once per list (a city has hundreds of stretches, and
 * every wheel asks).
 */
export function edgesNear<E extends EdgeBand>(nodes: readonly CityRoadNode[], edges: readonly E[], x: number, z: number): readonly E[] {
  const sorted = bySquare.get(edges);
  const roads = sorted ?? sortBySquare(nodes, edges);
  if (!sorted) bySquare.set(edges, roads);
  const ix = Math.floor(x / INDEX_CELL_M);
  const iz = Math.floor(z / INDEX_CELL_M);
  const key = cellKey(ix, iz);
  let near = roads.open.get(key) as readonly E[] | undefined;
  if (!near) {
    const list = roads.lists.of(ix, iz);
    if (!list) return NONE;
    roads.open.set(key, (near = Array.from(list, (i) => roads.roads[i] as E)));
  }
  return near;
}

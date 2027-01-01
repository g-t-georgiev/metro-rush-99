import { cellKey } from '../engine/cellKey';
import { runSteps, type Steps } from '../engine/steps';
import { boxLocalPoint, createBoxCollider, createRampCollider, PAD_RIM_M, StaticBoxCollider, StaticCollider } from '../engine/physics';
import { slabHeightAt, SlabRoad, SlabSurface } from '../engine/slabSurface';
import { BoxGrid } from './boxGrid';
import type { ElevatedEdgeExit } from './edgeExits';
import { bakeDeckWalls, DECK_OPEN_FROM_M, DECK_THICKNESS_M, DeckWall } from './deckWalls';
import { bakeDeckWedges, DeckWedge, WedgeIndex } from './deckWedges';
import { bakeDeckRibbons, type DeckRibbon, type DeckRibbons, GOES_ON_FROM, halfOn, insideRibbon, NARROWING, ribbonEndHalf, ribbonJoinedAt, ribbonPoint, ROUND_BEND_FROM, SIDE_BY_SIDE, U_TURN_FROM } from './deckRibbon';
import { insideOutline, type PadOutline } from './padOutline';
import type { CityRoadNode } from './cityBake';
import { CityRoadEdge, DECK_MIN_Y_M, distanceToEdge, edgeHeightAt, edgesNear, isDeckEdge, isWithin, nodeY, ROAD_LEVEL_M } from './roadNetwork';

/*
 * Raised roads: freeways and their ramps. Each stretch of road up on a deck
 * is a sloped slab cars drive on (a ramp collider with crash barriers down
 * its sides), every raised junction a slab that fills the join and follows
 * the roads it joins, and
 * concrete pillars hold the decks up wherever they don't stand on a road.
 */

/** About this far apart along a deck. */
const PILLAR_SPACING_M = 36;
export const PILLAR_HALF_M = 0.9;
/** A pillar's middle keeps this far off the edge of any road below. */
const PILLAR_REACH_M = PILLAR_HALF_M + 1;
/** A deck stretch's collider runs this far past each end, so the next one overlaps it. */
const DECK_OVERLAP_M = 0.6;
/** A slab whose drawn shape differs from its box by less than this is solid as the box. */
const PLAIN_BOX_M = 0.04;
/** Slabs with a shape of their own carry wheels this far past it, so that no gap is left between two. */
const SHAPE_RIM_M = 0.05;
/** Where one road runs on into the next, the slab between them is drawn in by this much and carries wheels up to the edge again. */
const JOINED_PAD_RIM_M = 0.1;

/** Visual parapet barrier thickness along raised decks. */
export const RAIL_VIS_W = 0.42;
/** Slightly thicker physical collider width to prevent high-speed tunneling or seam gaps. */
export const RAIL_COL_W = 0.62;
/** Below this elevation above ground, a ramp is a flush touchdown apron (no rail drawn or collided). */
export const RAIL_MIN_ACTIVE_Y = 0.45;
/** Longest single rail; openings are cut to the nearest `RAIL_PIECE_M`. */
const RAIL_SEG_M = 8;
const RAIL_PIECE_M = 2;
/** A rail shorter than this with no other within `LONE_RAIL_GAP_M` stands alone. */
export const LONE_RAIL_M = 4.1;
export const LONE_RAIL_GAP_M = 1.5;
/** Rail colliders overlap by this much, so no gap opens at a joint. */
const RAIL_JOINT_M = 0.3;
/** Collider height of a rail above the deck, and how far below the surface it starts. */
const RAIL_COL_H = 1.25;
const RAIL_ANCHOR_M = 0.35;
/** A rail may stand this far into another road's edge strip, where no car drives. */
const RAIL_KEEP_OUT_M = 0.6;
/** Height a car needs over its road. */
const CAR_CLEAR_M = 1.4;

export interface DeckPillar {
  x: number;
  z: number;
  /** Underside of the deck it holds up. */
  top: number;
}

/** Perimeter concrete barrier sealing an exposed bend or multi-way raised junction edge (visual + collider). */
export interface DeckPadRail {
  x: number;
  /** Bottom elevation of the barrier in world Y (anchored into deck slab). */
  y: number;
  z: number;
  /** Length tangent to the exposed pad edge. */
  width: number;
  /** Visual parapet height (from `y` upward). */
  visHeight: number;
  /** Physical collider height (from `y` upward, slightly taller to stop rides-over). */
  colHeight: number;
  visDepth: number;
  colDepth: number;
  yaw: number;
}

export interface RoadDecks {
  colliders: StaticCollider[];
  pillars: DeckPillar[];
  padRails: DeckPadRail[];
  /** The slab at each raised junction and bend: what is drawn, what is solid and what the rails follow. */
  pads: Map<number, PadOutline>;
  /** The top of each of those slabs. */
  slabs: Map<number, SlabSurface>;
  /** Slopes beside the higher of two roads that part. */
  wedges: DeckWedge[];
  /** Walls round the spaces below that are too low for a vehicle, drawn and solid. */
  walls: DeckWall[];
  /** Each raised road's own side rails, drawn and solid. */
  sideRails: Map<CityRoadEdge, DeckRailSpan[]>;
  /** The shape of each raised road, drawn and solid. */
  ribbons: DeckRibbons;
}

/** The outline of the room for turning cars: this many points round, and this far out for the rail on it. */
const TURN_ROOM_POINTS = 48;
const TURN_ROOM_RAIL_M = 0.4;

/** Straighter than this (about 1 degree) two roads leave no gap to speak of on the outside of the bend. */
const SLIGHT_BEND_DOT = -0.99985;

/** Cosine of the angle between the two roads of a node that has just two: -1 when they are in line. */
function bendDot(nodes: readonly CityRoadNode[], n: Readonly<CityRoadNode>): number {
  const [a, b] = n.neighbors.map((id) => nodes[id]);
  if (!a || !b) return 1;
  const [ax, az, bx, bz] = [a.x - n.x, a.z - n.z, b.x - n.x, b.z - n.z];
  return (ax * bx + az * bz) / (Math.hypot(ax, az) * Math.hypot(bx, bz) || 1);
}

/** Whether a raised node is a junction, bend, slope change, or dead-end needing a slab. */
export function needsDeckJunctionPad(nodes: readonly CityRoadNode[], n: Readonly<CityRoadNode>): boolean {
  if (nodeY(n) <= DECK_MIN_Y_M) return false;
  if (n.neighbors.length !== 2) return true;
  const a = nodes[n.neighbors[0]];
  const b = nodes[n.neighbors[1]];
  if (!a || !b) return true;
  const al = Math.hypot(a.x - n.x, a.z - n.z);
  const bl = Math.hypot(b.x - n.x, b.z - n.z);
  if (al < 0.5 || bl < 0.5) return true;
  const dot = bendDot(nodes, n);
  if (dot > SLIGHT_BEND_DOT) return true;
  const slopeA = (nodeY(n) - nodeY(a)) / al;
  const slopeB = (nodeY(b) - nodeY(n)) / bl;
  return Math.abs(slopeA - slopeB) > 0.015;
}

/**
 * Computes a clean CCW/convex polygon apron around a raised junction or bend
 * aligned to the outer left/right corners of every connected deck edge,
 * replacing crude overlapping circles on multi-way interchanges.
 */
export function computeUnifiedJunctionPadPolygon(
  nodes: readonly CityRoadNode[],
  decks: readonly CityRoadEdge[],
  nodeId: number,
  fallbackHalfWidth: number,
  ribbons?: DeckRibbons,
): Array<{ x: number; z: number }> {
  const n = nodes[nodeId];
  if (!n) return [];
  const corners: Array<{ x: number; z: number }> = [];
  const roads: PadRoad[] = [];
  const inset = 0.08;
  const slight = n.neighbors.length === 2 && bendDot(nodes, n) < -0.96;
  for (const e of decks) {
    if (e.a !== nodeId && e.b !== nodeId) continue;
    const other = nodes[e.a === nodeId ? e.b : e.a];
    if (!other) continue;
    const dx = other.x - n.x;
    const dz = other.z - n.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) continue;
    const ux = dx / len;
    const uz = dz / len;
    const rx = uz;
    const rz = -ux;
    const ribbon = ribbons?.get(e);
    const half = (side: 1 | -1) => Math.max(0.5, (ribbon ? ribbonEndHalf(ribbon, nodeId, side) : e.halfWidth) - inset);
    const [right, left] = [half(1), half(-1)];
    roads.push({ e, angle: Math.atan2(dx, dz), near: right, far: left, ux, uz, halfWidth: Math.max(right, left) + inset });
    const joined = ribbon !== undefined && ribbonJoinedAt(ribbon, nodeId);
    // Where one road runs on into the next the slab only evens out their heights, out to the mitred corners.
    if (joined) for (const side of [-1, 1] as const) corners.push(ribbonPoint(ribbon, side, e.a === nodeId ? 0 : 1, inset));
    // Slightly pull forward along each outgoing edge so the pad seats cleanly under adjacent slabs.
    // Between two roads nearly in line only the gap outside the bend needs filling: on a slope a longer flat slab would stick out.
    const fwd = slight || joined ? 0.15 : Math.min(len * 0.25, 0.9);
    // A road that narrows on from here does so within that little way too.
    const taper = joined ? fwd / NARROWING : 0;
    corners.push({ x: n.x + ux * fwd + rx * (right - taper), z: n.z + uz * fwd + rz * (right - taper) });
    corners.push({ x: n.x + ux * fwd - rx * (left - taper), z: n.z + uz * fwd - rz * (left - taper) });
  }
  // The rounded outside of a bend, which carries a rail.
  roads.sort((a, b) => a.angle - b.angle);
  if (roads.length > 1) {
    roads.forEach((road, i) => {
      const next = roads[(i + 1) % roads.length];
      const sweep = next.angle - road.angle + (i + 1 < roads.length ? 0 : Math.PI * 2);
      if (sweep >= ROUND_BEND_FROM && !joinedAt(ribbons, road.e, nodeId)) corners.push(...bendArc(n, road, next, sweep));
    });
    corners.push(...turnRoom(n, roads));
  }
  if (corners.length < 3) {
    const r = Math.max(1, fallbackHalfWidth - inset);
    return Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return { x: n.x + Math.cos(a) * r, z: n.z + Math.sin(a) * r };
    });
  }
  return convexHullXZ(corners);
}

/** Roads this far along the network from a junction can still run under or beside its slab. */
const SLAB_ROADS_M = 45;
const SLAB_LEVEL_M = 0.5;

/** The roads the slab at `n` follows: those within `reach` of it that lead there, not ones that pass over or under. */
export function slabSurface(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[], n: Readonly<CityRoadNode>, reach: number): SlabSurface {
  const at = (id: number) => edgesNear(nodes, decks, nodes[id].x, nodes[id].z).filter((e) => e.a === id || e.b === id);
  const lengthOf = (e: CityRoadEdge) => Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z);
  /** The steepest way down from a node by any road but `but`. */
  const fall = (id: number, but: CityRoadEdge) => at(id).reduce((most, e) => (e === but ? most : Math.max(most, (nodeY(nodes[id]) - nodeY(nodes[e.a === id ? e.b : e.a])) / Math.max(1, lengthOf(e)))), 0);
  const roads: SlabRoad[] = [];
  const taken = new Set<CityRoadEdge>();
  const way = new Map([[n.id, 0]]);
  const open = [n.id];
  for (let id = open.shift(); id !== undefined; id = open.shift()) {
    for (const e of at(id)) {
      const other = e.a === id ? e.b : e.a;
      const length = lengthOf(e);
      const on = way.get(id)! + length;
      if (on < SLAB_ROADS_M && on < (way.get(other) ?? Infinity)) {
        way.set(other, on);
        open.push(other);
      }
      if (taken.has(e) || length < 0.5) continue;
      taken.add(e);
      if (distanceToEdge(nodes, e, n.x, n.z) > reach + e.halfWidth) continue;
      // One that only comes by is part of the slab where it is level with it.
      if (id !== n.id && Math.abs(edgeHeightAt(nodes, e, n.x, n.z) - nodeY(n)) > SLAB_LEVEL_M) continue;
      const [a, b] = [nodes[e.a], nodes[e.b]];
      roads.push({
        x: a.x,
        y: nodeY(a),
        z: a.z,
        ux: (b.x - a.x) / length,
        uz: (b.z - a.z) / length,
        length,
        slope: (nodeY(b) - nodeY(a)) / length,
        halfWidth: e.halfWidth,
        fallStart: fall(e.a, e),
        fallEnd: fall(e.b, e),
      });
    }
  }
  return { roads };
}

function convexHullXZ(pts: ReadonlyArray<{ x: number; z: number }>): Array<{ x: number; z: number }> {
  const sorted = [...pts].sort((a, b) => (a.x === b.x ? a.z - b.z : a.x - b.x));
  if (sorted.length <= 3) return sorted;
  const cross = (o: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }) =>
    (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lo: Array<{ x: number; z: number }> = [];
  for (const p of sorted) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  const hi: Array<{ x: number; z: number }> = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop();
    hi.push(p);
  }
  lo.pop();
  hi.pop();
  return [...lo, ...hi];
}

/** A barrier visibility & collision slice along a raised deck edge (`t0..t1` along `startId -> endId`). */
export interface DeckRailSpan {
  t0: number;
  t1: number;
  /** Barrier on local -x side (`startId -> endId` left when viewed along +z). */
  left: boolean;
  /** Barrier on local +x side (`startId -> endId` right when viewed along +z). */
  right: boolean;
  baseY: number;
}

/**
 * Where a raised road's own side barriers go, before the junctions trim them.
 * Draw and check the ones in the bake (`deckSideRails`), which the colliders
 * are made from.
 */
export function resolveDeckRailSpans(
  nodes: readonly CityRoadNode[],
  groundEdges: readonly CityRoadEdge[],
  decks: readonly CityRoadEdge[],
  ribbon: DeckRibbon,
): DeckRailSpan[] {
  const { edge: e, length: len, sections } = ribbon;
  const A = nodes[e.a];
  const B = nodes[e.b];
  const ya = nodeY(A);
  const rise = nodeY(B) - ya;
  const isGround = !decks.includes(e);
  const spans: DeckRailSpan[] = [];

  const sideOpen = (sideSign: -1 | 1, t0: number, t1: number): boolean => {
    for (const ts of [t0, (t0 + t1) * 0.5, t1]) {
      const yHere = ya + rise * ts;
      const { x: px, z: pz } = ribbonPoint(ribbon, sideSign, ts, RAIL_VIS_W * 0.5);
      if (barrierInRoad(nodes, groundEdges, e, px, pz, yHere) || barrierInRoad(nodes, decks, e, px, pz, yHere)) return true;
      if (!ribbon.joined[0] && ts * len < e.halfWidth * 2 && onWayThrough(nodes, [decks, groundEdges], A, px, pz)) return true;
      if (!ribbon.joined[1] && (1 - ts) * len < e.halfWidth * 2 && onWayThrough(nodes, [decks, groundEdges], B, px, pz)) return true;
      // Another deck at this height running along the edge: a merge, so the way across stays open.
      const { x: ox, z: oz } = ribbonPoint(ribbon, sideSign, ts);
      for (const other of edgesNear(nodes, decks, ox, oz)) {
        if (other === e || e.a === other.a || e.a === other.b || e.b === other.a || e.b === other.b) continue;
        if (isWithin(nodes, other, ox, oz, other.halfWidth) && Math.abs(deckSurfaceY(nodes, other, ox, oz) - yHere) <= ROAD_LEVEL_M * 0.5) return true;
      }
    }
    return false;
  };

  // A rail is straight, so each section of the road has its own.
  const pieces = sections.slice(1).flatMap((to, i) => {
    const from = sections[i];
    const count = Math.max(1, Math.ceil(((to.t - from.t) * len) / RAIL_PIECE_M));
    return Array.from({ length: count }, (_, k) => ({ t0: from.t + ((to.t - from.t) * k) / count, t1: from.t + ((to.t - from.t) * (k + 1)) / count, starts: k === 0 }));
  });
  for (const { t0, t1, starts } of pieces) {
    const low = isGround || Math.max(ya + rise * t0, ya + rise * t1) < RAIL_MIN_ACTIVE_Y;
    const left = !low && !sideOpen(-1, t0, t1);
    const right = !low && !sideOpen(1, t0, t1);
    // Join pieces alike into one rail, up to its longest length.
    const last = spans[spans.length - 1];
    if (last && !starts && last.left === left && last.right === right && (t1 - last.t0) * len <= RAIL_SEG_M + 1e-6) {
      last.t1 = t1;
      last.baseY = ya + rise * (last.t0 + t1) * 0.5;
    } else {
      spans.push({ t0, t1, left, right, baseY: ya + rise * (t0 + t1) * 0.5 });
    }
  }
  return spans;
}

/**
 * Whether a barrier standing at (x, z) on a deck at height `y` would be in
 * the way of cars on another road: inside its carriageway, at a height a car
 * there would hit. Rails keep off every such road, whichever way it runs.
 * A road ends at its node: past that end, at the nodes of `self` and at
 * `atNode`, the ground belongs to the roads that go on from there.
 */
export function barrierInRoad(
  nodes: readonly CityRoadNode[],
  edges: readonly CityRoadEdge[],
  self: CityRoadEdge | null,
  x: number,
  z: number,
  y: number,
  atNode = -1,
  skip: readonly CityRoadEdge[] = [],
): boolean {
  for (const other of edgesNear(nodes, edges, x, z)) {
    if (other === self || skip.includes(other)) continue;
    if (!isWithin(nodes, other, x, z, other.halfWidth - RAIL_KEEP_OUT_M)) continue;
    const ends = [other.a, other.b].filter((id) => id === atNode || (self && (id === self.a || id === self.b)));
    if (ends.some((id) => pastEnd(nodes, other, id, x, z))) continue;
    const roadY = deckSurfaceY(nodes, other, x, z);
    if (roadY < y + RAIL_COL_H && roadY + CAR_CLEAR_M > y - RAIL_ANCHOR_M) return true;
  }
  return false;
}

/** Whether (x, z) lies beyond the end of a road at node `id`. */
function pastEnd(nodes: readonly CityRoadNode[], e: CityRoadEdge, id: number, x: number, z: number): boolean {
  const n = nodes[id];
  const other = nodes[e.a === id ? e.b : e.a];
  return (x - n.x) * (other.x - n.x) + (z - n.z) * (other.z - n.z) < 0;
}

/** Backwards-compatible wrapper for callers that only check adjacent decks. */
export function computeDeckSideRails(
  nodes: readonly CityRoadNode[],
  decks: readonly CityRoadEdge[],
  e: CityRoadEdge,
): DeckRailSpan[] {
  const ribbon = bakeDeckRibbons(nodes, decks).get(e);
  return ribbon ? resolveDeckRailSpans(nodes, [], decks, ribbon) : [];
}

const joinedAt = (ribbons: DeckRibbons | undefined, e: CityRoadEdge, id: number): boolean => {
  const ribbon = ribbons?.get(e);
  return ribbon !== undefined && ribbonJoinedAt(ribbon, id);
};


interface PadRoad {
  e: CityRoadEdge;
  /** Direction away from the node, as an angle and as a unit vector. */
  angle: number;
  ux: number;
  uz: number;
  /** How far the slab reaches to its side of increasing angle, and to the other. */
  near: number;
  far: number;
  halfWidth: number;
}

/**
 * Where a car that turns at a junction of three or more roads swings out over
 * the cut corner between two others, the slab goes out round it, so that the
 * corner's rail stands beside the lane and not in it.
 */
function turnRoom(n: { x: number; z: number }, roads: readonly PadRoad[]): Array<{ x: number; z: number }> {
  if (roads.length < 3) return [];
  const out: Array<{ x: number; z: number }> = [];
  for (let k = 0; k < TURN_ROOM_POINTS; k++) {
    const angle = (k / TURN_ROOM_POINTS) * Math.PI * 2;
    const [dx, dz] = [Math.sin(angle), Math.cos(angle)];
    let room = 0;
    roads.forEach((a, i) => {
      for (const b of roads.slice(i + 1)) {
        // The pairs and the side of them that `sweptThrough` keeps clear.
        if (a.ux * b.ux + a.uz * b.uz >= Math.cos(Math.PI - U_TURN_FROM) || (dx * a.ux + dz * a.uz) * (dx * b.ux + dz * b.uz) < 0) continue;
        room = Math.max(room, Math.min(a.halfWidth, b.halfWidth) - OUTLINE_SWEPT_EDGE_M + TURN_ROOM_RAIL_M);
      }
    });
    if (room === 0 || roads.some((r) => dx * r.ux + dz * r.uz >= 0 && Math.abs(dx * r.uz - dz * r.ux) * room < r.halfWidth)) continue;
    out.push({ x: n.x + dx * room, z: n.z + dz * room });
  }
  return out;
}

/** The outside of a bend, from one road's outer rail round the node to the next one's: a full lane's width out all the way. */
function bendArc(n: { x: number; z: number }, road: { angle: number; near: number }, next: { far: number }, sweep: number): Array<{ x: number; z: number }> {
  const steps = Math.max(1, Math.ceil((sweep - Math.PI) / (Math.PI / 6)));
  return Array.from({ length: steps + 1 }, (_, k) => {
    const angle = road.angle + Math.PI / 2 + ((sweep - Math.PI) * k) / steps;
    const reach = road.near + ((next.far - road.near) * k) / steps;
    return { x: n.x + Math.sin(angle) * reach, z: n.z + Math.cos(angle) * reach };
  });
}

interface Corner {
  from: { x: number; z: number };
  to: { x: number; z: number };
  /** The height of the road at either end. */
  y0: number;
  y1: number;
  /** Unit vector away from the junction. */
  outX: number;
  outZ: number;
  /** The roads it may stand on the edge of: the wide road it comes in along, or the two of a bend. */
  over: CityRoadEdge[];
  /** A narrowing: this much of the wide road's own rail, from the node on, stands behind it and goes; and of the narrow one's, where it starts further on. */
  replaces?: Array<{ e: CityRoadEdge; side: 'near' | 'far'; along: number }>;
}

/** How far from a node the first rail of a road starts, on the side of increasing angle (`near`) and the other (`far`); Infinity when it has none. */
export interface RailStart {
  near: number;
  far: number;
}

/** Rail ends further apart than this, where two roads part, belong to an opening that is meant. */
const FORK_JOIN_M = 8;
/** Where two roads part, a joint this short between their rails is a nose: it leads a car round, to its side of it. */
const NOSE_M = 1.6;
/** A road's rail that starts this close to a corner's end is joined to it. */
const RAIL_GAP_M = 4;

/**
 * The holes in the rails round a raised node: going round it, from the last
 * rail of each road to the first of the next. The roads' own rails meet on the
 * inside of a bend, but not round its outside, across a dead end, where a wide
 * road meets a narrow one, or at the tip between two roads that part.
 */
export function openCorners(
  nodes: readonly CityRoadNode[],
  decks: readonly CityRoadEdge[],
  n: Readonly<CityRoadNode>,
  railStart: (e: CityRoadEdge) => RailStart,
  inRoad: (x: number, z: number, over: readonly CityRoadEdge[]) => boolean = () => false,
  ribbons?: DeckRibbons,
): Corner[] {
  const roads = edgesNear(nodes, decks, n.x, n.z)
    .filter((e) => e.a === n.id || e.b === n.id)
    .map((e) => {
      const other = nodes[e.a === n.id ? e.b : e.a];
      const angle = Math.atan2(other.x - n.x, other.z - n.z);
      const ribbon = ribbons?.get(e);
      const half = (side: 1 | -1) => Math.max(0.5, (ribbon ? ribbonEndHalf(ribbon, n.id, side) : e.halfWidth) - RAIL_VIS_W * 0.5);
      return { e, angle, near: half(1), far: half(-1), length: Math.hypot(other.x - n.x, other.z - n.z), rail: railStart(e) };
    })
    .sort((a, b) => a.angle - b.angle);
  /** A point along a road from the node, on its rail line: side 1 is the one of increasing angle. */
  const railPoint = (road: (typeof roads)[number], side: 1 | -1, along: number) => ({
    x: n.x + Math.sin(road.angle) * along + Math.cos(road.angle) * (side === 1 ? road.near : -road.far),
    z: n.z + Math.cos(road.angle) * along - Math.sin(road.angle) * (side === 1 ? road.near : -road.far),
  });
  const corners: Corner[] = [];
  const addCorner = (from: Corner['from'], to: Corner['to'], mid: number, over: CityRoadEdge[], y0 = nodeY(n), y1 = nodeY(n)) => {
    const len = Math.hypot(to.x - from.x, to.z - from.z);
    if (len < 0.25) return;
    const [ax, az] = [(to.z - from.z) / len, -(to.x - from.x) / len];
    const sign = ax * Math.sin(mid) + az * Math.cos(mid) < 0 ? -1 : 1;
    corners.push({ from, to, y0, y1, outX: ax * sign, outZ: az * sign, over });
  };
  /** Where roads leave side by side, the one whose edge is furthest out on that side. */
  const outermost = (road: (typeof roads)[number], side: 'near' | 'far') =>
    roads.reduce((best, r) => {
      const turn = Math.atan2(Math.sin(r.angle - road.angle), Math.cos(r.angle - road.angle));
      const out = (q: typeof r) => q[side] * Math.cos(q.angle - road.angle);
      return Math.abs(turn) < SIDE_BY_SIDE && out(r) > out(best) + 0.01 && r.e !== best.e ? r : best;
    }, road);
  roads.forEach((first, i) => {
    const second = roads[(i + 1) % roads.length];
    const sweep = second.angle - first.angle + (i + 1 < roads.length ? 0 : Math.PI * 2);
    const wide = sweep >= GOES_ON_FROM && roads.length > 1;
    const road = wide ? outermost(first, 'near') : first;
    const next = wide ? outermost(second, 'far') : second;
    const fork = sweep < GOES_ON_FROM;
    // A road's own rail starts a little way from the node: carry the corner on to it, so no rail end faces the traffic.
    const joinOwnRails = (fromAlong: number, toAlong: number) => {
      const mid = road.angle + sweep * 0.5;
      const over = [road.e, next.e];
      const gap = (start: number, along: number) => start > along && start - along < RAIL_GAP_M;
      if (gap(road.rail.near, fromAlong)) addCorner(railPoint(road, 1, road.rail.near), railPoint(road, 1, fromAlong), mid, over);
      if (gap(next.rail.far, toAlong)) addCorner(railPoint(next, -1, toAlong), railPoint(next, -1, next.rail.far), mid, over);
    };
    let fromAlong = 0;
    let toAlong = 0;
    if (sweep >= ROUND_BEND_FROM) {
      const arc = bendArc(n, road, next, sweep);
      for (let k = 1; k < arc.length; k++) addCorner(arc[k - 1], arc[k], road.angle + sweep * 0.5, [road.e, next.e]);
      joinOwnRails(0, 0);
      return;
    }
    if (fork) {
      fromAlong = road.rail.near;
      toAlong = next.rail.far;
      if (!Number.isFinite(fromAlong + toAlong)) return;
    } else {
      const narrower = road.near - next.far;
      if (narrower > 0) fromAlong = Math.min(narrower * NARROWING, road.length * 0.5);
      else toAlong = Math.min(-narrower * NARROWING, next.length * 0.5);
      // Cars that turn here swing out over the corner: the narrowing then ends as far down the narrow road as keeps it clear of them.
      const [wideAlong, narrowLength] = [Math.max(fromAlong, toAlong), (narrower > 0 ? next : road).length];
      for (let on = 0; roads.length > 2 && on <= Math.min(wideAlong, narrowLength - 1); on += 0.5) {
        const [f, t] = narrower > 0 ? [wideAlong - on, on] : [on, wideAlong - on];
        const [p, q] = [railPoint(road, 1, f), railPoint(next, -1, t)];
        if (Array.from({ length: 21 }, (_, k) => k / 20).some((k) => inRoad(p.x + (q.x - p.x) * k, p.z + (q.z - p.z) * k, [road.e, next.e]))) continue;
        [fromAlong, toAlong] = [f, t];
        break;
      }
      joinOwnRails(fromAlong, toAlong);
    }
    const from = railPoint(road, 1, fromAlong);
    const to = railPoint(next, -1, toAlong);
    if (fork && Math.hypot(to.x - from.x, to.z - from.z) > FORK_JOIN_M) return;
    const count = corners.length;
    addCorner(from, to, road.angle + sweep * 0.5, fork ? [] : [road.e, next.e], edgeHeightAt(nodes, road.e, from.x, from.z), edgeHeightAt(nodes, next.e, to.x, to.z));
    if (corners.length === count || fork) return;
    const replaces: Corner['replaces'] = [];
    if (fromAlong > 0) replaces.push({ e: road.e, side: 'near', along: fromAlong });
    if (toAlong > 0) replaces.push({ e: next.e, side: 'far', along: toAlong });
    // The wide road first.
    if (road.near < next.far) replaces.reverse();
    if (replaces.length > 0) corners[count].replaces = replaces;
  });
  return corners;
}

/** A junction rail stays this far outside the edge of the narrower road, measured inwards: past it cars drive. */
const LANE_EDGE_M = 1.4;
/** How far from the road's edge a rail that is cut short may end. */
const LOOSE_END_M = 1.2;

/** Two roads that part at a smaller angle than this make a U-turn (as a cosine). */
const U_TURN_COS = Math.cos(Math.PI - U_TURN_FROM);

/** A road as it leaves a junction. */
interface RoadAt {
  e: CityRoadEdge;
  ux: number;
  uz: number;
  len: number;
}
const roadsAtNodes = new WeakMap<readonly CityRoadEdge[], Map<number, readonly RoadAt[]>>();

/** The roads of a list that meet at node `n`, worked out once: the rails ask at every half metre. */
function roadsAt(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], n: Readonly<CityRoadNode>): readonly RoadAt[] {
  let byNode = roadsAtNodes.get(edges);
  if (!byNode) roadsAtNodes.set(edges, (byNode = new Map()));
  let roads = byNode.get(n.id);
  if (!roads) {
    roads = edgesNear(nodes, edges, n.x, n.z)
      .filter((e) => e.a === n.id || e.b === n.id)
      .map((e) => {
        const other = nodes[e.a === n.id ? e.b : e.a];
        const len = Math.hypot(other.x - n.x, other.z - n.z) || 1;
        return { e, ux: (other.x - n.x) / len, uz: (other.z - n.z) / len, len };
      });
    byNode.set(n.id, roads);
  }
  return roads;
}

/** Whether `test` holds for two of the roads at node `n` that a car may drive between without a U-turn. */
function somePairThrough(
  nodes: readonly CityRoadNode[],
  edgeLists: ReadonlyArray<readonly CityRoadEdge[]>,
  n: Readonly<CityRoadNode>,
  counts: (e: CityRoadEdge) => boolean,
  test: (a: RoadAt, b: RoadAt) => boolean,
): boolean {
  const roads = edgeLists.flatMap((edges) => roadsAt(nodes, edges, n));
  for (let i = 0; i < roads.length; i++) {
    const a = roads[i];
    for (let k = i + 1; k < roads.length; k++) {
      const b = roads[k];
      if (a.ux * b.ux + a.uz * b.uz < U_TURN_COS && test(a, b) && counts(a.e) && counts(b.e)) return true;
    }
  }
  return false;
}

/** Whether (x, z) lies on the way from one road through node `n` onto another, as wide as the narrower of the two. */
export function onWayThrough(
  nodes: readonly CityRoadNode[],
  edgeLists: ReadonlyArray<readonly CityRoadEdge[]>,
  n: Readonly<CityRoadNode>,
  x: number,
  z: number,
  laneEdgeM = LANE_EDGE_M,
  counts: (e: CityRoadEdge) => boolean = () => true,
): boolean {
  const px = x - n.x;
  const pz = z - n.z;
  const distance = ({ ux, uz, len }: RoadAt): number => {
    // Up to the middle of the road: the far half belongs to the junction there.
    const along = Math.max(0, Math.min(len * 0.5, px * ux + pz * uz));
    return Math.hypot(px - ux * along, pz - uz * along);
  };
  return somePairThrough(nodes, edgeLists, n, counts, (a, b) => {
    const reach = Math.min(a.e.halfWidth, b.e.halfWidth) - laneEdgeM;
    return distance(a) < reach || distance(b) < reach;
  });
}

/**
 * Whether a car really sweeps over (x, z) on its way through node `n`: in line
 * with one of the two roads, or round the node from one to the other. Narrower
 * than `onWayThrough`, which keeps a full circle clear round the node.
 */
function sweptThrough(
  nodes: readonly CityRoadNode[],
  edgeLists: ReadonlyArray<readonly CityRoadEdge[]>,
  n: Readonly<CityRoadNode>,
  x: number,
  z: number,
  laneEdgeM: number,
  counts: (e: CityRoadEdge) => boolean,
): boolean {
  const px = x - n.x;
  const pz = z - n.z;
  const away = Math.hypot(px, pz);
  const beside = ({ ux, uz, len }: RoadAt): number => {
    const along = px * ux + pz * uz;
    return along >= 0 && along <= len * 0.5 ? Math.abs(px * uz - pz * ux) : Infinity;
  };
  return somePairThrough(nodes, edgeLists, n, counts, (a, b) => {
    const reach = Math.min(a.e.halfWidth, b.e.halfWidth) - laneEdgeM;
    if (beside(a) < reach || beside(b) < reach) return true;
    // Round the node a car's side points from square to the one road to square to the other: off the end of both, or of neither.
    return away < reach && (px * a.ux + pz * a.uz) * (px * b.ux + pz * b.uz) >= 0;
  });
}

/** The parts of a corner where a rail stands in nobody's way. */
function clearStretches({ from, to }: Pick<Corner, 'from' | 'to'>, inRoad: (x: number, z: number) => boolean): Array<[Corner['from'], Corner['to']]> {
  const pieces = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / RAIL_PIECE_M));
  const at = (t: number) => (t <= 0 ? from : t >= 1 ? to : { x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t });
  const out: Array<[Corner['from'], Corner['to']]> = [];
  let start = -1;
  for (let i = 0; i <= pieces; i++) {
    const clear = i < pieces && ![0, 0.5, 1].some((f) => inRoad(at((i + f) / pieces).x, at((i + f) / pieces).z));
    if (clear && start < 0) start = i;
    if (!clear && start >= 0) {
      out.push([at(start / pieces), at(i / pieces)]);
      start = -1;
    }
  }
  return out;
}

/** A rail's end at `p`, moved towards `to` until it no longer reaches into a road, by at most a third of the rail. */
function cutBack(p: Corner['from'], to: Corner['from'], pokesOut: (p: Corner['from']) => boolean, most = 1 / 3): Corner['from'] {
  const len = Math.hypot(to.x - p.x, to.z - p.z);
  for (let d = 0; d <= len * most; d += 0.1) {
    const q = d === 0 ? p : { x: p.x + ((to.x - p.x) * d) / len, z: p.z + ((to.z - p.z) * d) / len };
    if (!pokesOut(q)) return q;
  }
  return p;
}

/** A rail's collider: a box that a car can't climb. (inX, inZ) points from it to the road it guards. */
export function createRailCollider(inX: number, inZ: number, ...box: Parameters<typeof createBoxCollider>): StaticBoxCollider {
  return { ...createBoxCollider(...box), barrier: { x: inX, z: inZ } };
}

/** The barriers drawn down both sides of the bridges over water, open where another road comes onto the bridge. */
export function waterBridgeRails(
  nodes: readonly CityRoadNode[],
  groundEdges: readonly CityRoadEdge[],
  bridges: ReadonlyArray<Readonly<{ x: number; z: number; lengthM: number; widthM: number; yawRad: number }>>,
): StaticCollider[] {
  const out: StaticCollider[] = [];
  for (const b of bridges) {
    const [ux, uz] = [Math.sin(b.yawRad), Math.cos(b.yawRad)];
    for (const side of [-1, 1]) {
      const [outX, outZ] = [uz * side, -ux * side];
      const line = b.widthM * 0.5 - RAIL_VIS_W * 0.5;
      const at = (t: number) => ({ x: b.x + ux * t + outX * line, z: b.z + uz * t + outZ * line });
      const inRoad = (x: number, z: number) =>
        edgesNear(nodes, groundEdges, x, z).some((e) => distanceToEdge(nodes, e, x, z) < e.halfWidth - RAIL_KEEP_OUT_M);
      for (const [from, to] of clearStretches({ from: at(-b.lengthM * 0.5), to: at(b.lengthM * 0.5) }, inRoad)) {
        const shift = (RAIL_COL_W - RAIL_VIS_W) * 0.5;
        out.push(
          createRailCollider(-outX, -outZ, (from.x + to.x) * 0.5 + outX * shift, 0, (from.z + to.z) * 0.5 + outZ * shift, Math.hypot(to.x - from.x, to.z - from.z), RAIL_COL_H, RAIL_COL_W, Math.atan2(outX, outZ)),
        );
      }
    }
  }
  return out;
}

/** Raised roads nearer to the ground than this may be driven off. */
const OUTLINE_MIN_Y = 0.7;
/** The outline is looked at every this many metres, and a rail this near to it guards it. */
const OUTLINE_STEP_M = 0.5;
const OUTLINE_GUARDED_M = 0.45;
/** Another road at most this much higher or lower beside the edge carries on from it. */
const OUTLINE_LEVEL_M = 1.4;
/** The outline is the last chance for a rail, so it may stand nearer to a lane than others: still half a car's width clear of it. */
const OUTLINE_LANE_EDGE_M = 1.1;
/** Where a car is held at the edge anyway, only the lanes themselves are kept clear, this far in from the narrower road's edge. */
const OUTLINE_SWEPT_EDGE_M = 1.55;
/** A rail along the outline is laid in stretches up to this long (a rail is level, the road may not be). */
const OUTLINE_RAIL_M = 4;
const OUTLINE_FOOT_SLACK_M = 0.12;
/** The step down between two roads of a fork that cars may take (as `SLAB_STEP_M` in physics.ts). */
const FORK_STEP_M = 1.75;
/** The end of a junction's rail reaches at most this far into a road (its own rails do, too). */
const TIP_KEEP_OUT_M = 0.3;
/** Beside a step this high no car gets down: the way along the edge to a lower one ends before it. */
const HELD_STEP_M = 1.76;
/** Pieces shorter than this are laid only where a car is held anyway, or between two rails, whose ends may be this far off. */
const OUTLINE_SHORT_M = 1.2;
const OUTLINE_LINK_M = 0.6;
/** Short ones, for the same reason, where it stands on the slab. */
const OUTLINE_ON_TOP_M = 1.5;

/** Whether (x, z) lies off either end of a raised road, which is cut off square there (streets end round). */
function pastEnds(nodes: readonly CityRoadNode[], e: CityRoadEdge, x: number, z: number): boolean {
  return pastEnd(nodes, e, e.a, x, z) || pastEnd(nodes, e, e.b, x, z);
}

/** A junction's rail has road at most this far behind it. */
const RAIL_BACKING_M = 0.6;

type RailFoot = 'let-in' | 'on-top';

interface OutlineRail {
  from: { x: number; z: number };
  to: { x: number; z: number };
  outX: number;
  outZ: number;
  y0: number;
  y1: number;
  foot: RailFoot;
  /** A car is held here whether a rail stands or not. */
  held: boolean;
}

/** Rails are short and asked about every few decimetres. */
const GUARD_CELL_M = 6;

/** Where the outline of all the raised roads together has no rail yet: along their sides, and round their nodes. */
function* bareOutline(
  nodes: readonly CityRoadNode[],
  decks: readonly CityRoadEdge[],
  groundRoads: readonly CityRoadEdge[],
  boxes: readonly StaticBoxCollider[],
  openEnds: ReadonlySet<number>,
  pads: ReadonlyMap<number, PadOutline>,
  slabs: ReadonlyMap<number, SlabSurface>,
  ribbons: DeckRibbons,
): Steps<OutlineRail[]> {
  const grid = new BoxGrid(boxes, 1, GUARD_CELL_M);
  const local = { x: 0, z: 0 };
  const guarded = (x: number, z: number, y: number, within = OUTLINE_GUARDED_M) =>
    grid.near(x, z).some((c) => {
      if (c.max.y < y + 0.5 || c.min.y > y + 1) return false;
      if (c.turn) boxLocalPoint(c.turn, x, z, local);
      else [local.x, local.z] = [x, z];
      return Math.hypot(Math.max(c.min.x - local.x, 0, local.x - c.max.x), Math.max(c.min.z - local.z, 0, local.z - c.max.z)) < within;
    });
  /** Whether a rail already stands between the middle of the road and its edge, as where the road narrows: no car gets to the edge. */
  const cutOff = (x: number, z: number, y: number, self: CityRoadEdge | null, ends: readonly CityRoadNode[]) => {
    let from: { x: number; z: number } = ends[0];
    if (self) {
      const [a, b] = [nodes[self.a], nodes[self.b]];
      const [dx, dz] = [b.x - a.x, b.z - a.z];
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      from = { x: a.x + dx * t, z: a.z + dz * t };
    }
    const len = Math.hypot(x - from.x, z - from.z);
    for (let d = 0; d < len - 0.6; d += 0.3) {
      if (guarded(from.x + ((x - from.x) * d) / len, from.z + ((z - from.z) * d) / len, y, 0.15)) return true;
    }
    return false;
  };
  const slabNodes = new Map<readonly CityRoadEdge[], readonly CityRoadNode[]>();
  /** The nodes with a slab at the ends of these roads, one bucket of `edgesNear`. */
  const slabNodesOf = (roads: readonly CityRoadEdge[]): readonly CityRoadNode[] => {
    let found = slabNodes.get(roads);
    if (!found) slabNodes.set(roads, (found = [...new Set(roads.flatMap((e) => [e.a, e.b]))].filter((id) => pads.has(id)).map((id) => nodes[id])));
    return found;
  };
  const carriesOn = (x: number, z: number, y: number, self: CityRoadEdge | null, levelM = OUTLINE_LEVEL_M) =>
    [decks, groundRoads].some((roads) => {
      const near = edgesNear(nodes, roads, x, z);
      return (
        near.some((e) => e !== self && (roads === groundRoads ? isWithin(nodes, e, x, z, e.halfWidth) : insideRibbon(ribbons.get(e), x, z)) && Math.abs(edgeHeightAt(nodes, e, x, z) - y) < levelM) ||
        slabNodesOf(near).some((n) => insideOutline(pads.get(n.id), x - n.x, z - n.z) && Math.abs(slabHeightAt(slabs.get(n.id)!, x, z) - y) < levelM)
      );
    });
  /**
   * Whether nothing a car could step onto goes on past the edge. `keepOnRaisedRoads`
   * holds it here then, with or without a rail: no lane loses room to one, and it shows why the car stops.
   */
  const holds = (x: number, z: number, outX: number, outZ: number, y: number, self: CityRoadEdge | null) =>
    !carriesOn(x + outX * 0.3, z + outZ * 0.3, y, self, HELD_STEP_M);
  /** The kind of rail a bare place takes: none, one let into the slab as usual, or one that stands on it with a lane passing below. */
  const bare = (x: number, z: number, outX: number, outZ: number, y: number, self: CityRoadEdge | null, ends: readonly CityRoadNode[]): RailFoot | null => {
    if (y < OUTLINE_MIN_Y || carriesOn(x + outX * 0.3, z + outZ * 0.3, y, self)) return null;
    const [rx, rz] = [x - outX * RAIL_VIS_W * 0.5, z - outZ * RAIL_VIS_W * 0.5];
    if (guarded(rx, rz, y) || cutOff(x, z, y, self, ends)) return null;
    // Where two roads part at different heights one may still run under or over the other's edge: its lane goes first.
    const own = self ? [self] : ends.flatMap((n) => roadsAt(nodes, decks, n).map((r) => r.e));
    const inRoad = (footY: number) => [decks, groundRoads].some((roads) => barrierInRoad(nodes, roads, self, rx, rz, footY + RAIL_ANCHOR_M, ends[0]?.id, own));
    // Also the junctions of any other road that comes by here.
    const junctions = [...new Set([...ends, ...[decks, groundRoads].flatMap((roads) => edgesNear(nodes, roads, rx, rz).flatMap((e) => [nodes[e.a], nodes[e.b]]))])].filter((n) => Math.hypot(n.x - x, n.z - z) < 24);
    const forks = (n: CityRoadNode) => ends.includes(n) || ends.some((m) => m.neighbors.includes(n.id) || n.neighbors.includes(m.id));
    /** Whether a lane through one of them passes here with a road surface that a car on would meet a rail whose foot is at `footY`. */
    const onWay = (footY: number, through: typeof sweptThrough = onWayThrough, laneEdgeM = OUTLINE_LANE_EDGE_M) =>
      junctions.some((n) => through(nodes, [decks, groundRoads], n, rx, rz, laneEdgeM, (e) => {
        const roadY = edgeHeightAt(nodes, e, rx, rz);
        // Where this road itself forks, here or a junction on, a car may still be up on it and step down onto the other one.
        const clear = forks(n) ? Math.max(CAR_CLEAR_M, footY - y + FORK_STEP_M) : CAR_CLEAR_M;
        return roadY + clear > footY && roadY < y + RAIL_COL_H;
      }));
    if (!inRoad(y - RAIL_ANCHOR_M) && !onWay(y - RAIL_ANCHOR_M)) return 'let-in';
    // A road that has already dropped away by this much passes below a rail that stands on the slab.
    // It is level from its lower end, so on a slope its foot is a little under the road here.
    const footY = y - OUTLINE_FOOT_SLACK_M + RAIL_RAISED_M;
    if (holds(x, z, outX, outZ, y, self)) return onWay(footY, sweptThrough, OUTLINE_SWEPT_EDGE_M) ? null : 'on-top';
    return inRoad(footY) || onWay(footY) ? null : 'on-top';
  };
  const out: OutlineRail[] = [];

  /** Rails along the edge from one point to another, as high as `height` says, wherever it is bare. */
  const walk = (from: { x: number; z: number }, to: { x: number; z: number }, outX: number, outZ: number, height: (x: number, z: number) => number, self: CityRoadEdge | null, ends: readonly CityRoadNode[]): void => {
    const len = Math.hypot(to.x - from.x, to.z - from.z);
    const steps = Math.max(1, Math.round(len / OUTLINE_STEP_M));
    const on = (t: number) => ({ x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t });
    const y = (t: number) => height(on(t).x, on(t).z);
    const inner = (t: number) => ({ x: on(t).x - outX * RAIL_VIS_W * 0.5, z: on(t).z - outZ * RAIL_VIS_W * 0.5 });
    let start = -1;
    let foot: RailFoot | null = null;
    for (let i = 0; i <= steps; i++) {
      const mid = on((i + 0.5) / steps);
      const next = i >= steps ? null : bare(mid.x, mid.z, outX, outZ, y((i + 0.5) / steps), self, ends);
      if (start >= 0 && (next !== foot || ((i - start) * len) / steps >= (foot === 'on-top' ? OUTLINE_ON_TOP_M : OUTLINE_RAIL_M))) {
        const mid = on((start + i) / 2 / steps);
        const held = holds(mid.x, mid.z, outX, outZ, y((start + i) / 2 / steps), self);
        out.push({ from: inner(start / steps), to: inner(i / steps), outX, outZ, y0: y(start / steps), y1: y(i / steps), foot: foot!, held });
        start = -1;
      }
      if (next && start < 0) [start, foot] = [i, next];
    }
  };

  let done = 0;
  for (const e of decks) {
    yield { part: 'rails', done: (done++ / decks.length) * 0.7 };
    const [a, b] = [nodes[e.a], nodes[e.b]];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const ribbon = ribbons.get(e);
    if (len < 0.5 || !ribbon) continue;
    for (const side of [-1, 1] as const) {
      ribbon.sections.slice(1).forEach((s, i) => {
        const [from, to] = [ribbonPoint(ribbon, side, ribbon.sections[i].t), ribbonPoint(ribbon, side, s.t)];
        const long = Math.hypot(to.x - from.x, to.z - from.z);
        walk(from, to, (side * (to.z - from.z)) / long, (side * (from.x - to.x)) / long, (x, z) => edgeHeightAt(nodes, e, x, z), e, [a, b]);
      });
    }
  }

  for (const n of nodes) {
    const y = nodeY(n);
    if (y < OUTLINE_MIN_Y || openEnds.has(n.id)) continue;
    if (roadsAt(nodes, decks, n).some((r) => joinedAt(ribbons, r.e, n.id))) continue;
    yield { part: 'rails', done: 0.7 + (n.id / nodes.length) * 0.3 };
    const pad = pads.get(n.id);
    if (pad) {
      // Round the slab, whose outline runs with its inside on the left.
      pad.forEach((p, i) => {
        const q = pad[(i + 1) % pad.length];
        const len = Math.hypot(q.x - p.x, q.z - p.z);
        if (len > 0.05) walk({ x: n.x + p.x, z: n.z + p.z }, { x: n.x + q.x, z: n.z + q.z }, (q.z - p.z) / len, (p.x - q.x) / len, (x, z) => slabHeightAt(slabs.get(n.id)!, x, z), null, [n]);
      });
      continue;
    }
    // Two roads in line: where one is wider, its end stands out beside the other.
    for (const e of edgesNear(nodes, decks, n.x, n.z)) {
      if (e.a !== n.id && e.b !== n.id) continue;
      const o = nodes[e.a === n.id ? e.b : e.a];
      const len = Math.hypot(o.x - n.x, o.z - n.z);
      if (len < 0.5) continue;
      const [ux, uz] = [(o.x - n.x) / len, (o.z - n.z) / len];
      for (const side of [-1, 1]) walk({ x: n.x, z: n.z }, { x: n.x + uz * e.halfWidth * side, z: n.z - ux * e.halfWidth * side }, -ux, -uz, () => y, e, [n]);
    }
  }
  // A piece shorter than a car is wide closes nothing by itself, and at the tip of a fork it stands in the way: only where a car is held anyway, or as a link between two rails.
  const ends = [...out.flatMap((r) => [r.from, r.to])];
  const linked = (r: OutlineRail, p: { x: number; z: number }) =>
    ends.some((q) => q !== r.from && q !== r.to && Math.hypot(q.x - p.x, q.z - p.z) < OUTLINE_LINK_M) || guarded(p.x, p.z, r.y0, OUTLINE_LINK_M);
  return out.filter((r) => r.held || Math.hypot(r.to.x - r.from.x, r.to.z - r.from.z) >= OUTLINE_SHORT_M || (linked(r, r.from) && linked(r, r.to)));
}

/**
 * Where a rail's collider starts. High up, just above its own road: the part
 * drawn below that would catch the roofs of cars on a lower road right beside
 * it. Low down, at its foot, so nobody drives in under the road from the side.
 */
const railFootY = (drawnFootY: number, roadY: number): number => (roadY >= RAIL_RAISED_FROM_M ? roadY + RAIL_RAISED_M : drawnFootY);
const RAIL_RAISED_FROM_M = 1.8;
const RAIL_RAISED_M = 0.3;

/** `openEnds` are raised dead ends whose road goes on (out of town), so they get no rail across. */
export function bakeRoadDecks(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], openEnds?: ReadonlySet<number>): RoadDecks {
  return runSteps(roadDeckSteps(nodes, edges, openEnds));
}

const PILLAR_CELL_M = 48;

/** Finds the roads that may run within `padM` of a point, without a pass over the whole city. */
function roadsWithin(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], padM: number): (x: number, z: number) => readonly CityRoadEdge[] {
  const cells = new Map<number, CityRoadEdge[]>();
  const cell = (v: number) => Math.floor(v / PILLAR_CELL_M);
  for (const e of edges) {
    const [a, b, r] = [nodes[e.a], nodes[e.b], e.halfWidth + padM];
    for (let i = cell(Math.min(a.x, b.x) - r); i <= cell(Math.max(a.x, b.x) + r); i++) {
      for (let j = cell(Math.min(a.z, b.z) - r); j <= cell(Math.max(a.z, b.z) + r); j++) {
        const k = cellKey(i, j);
        const roads = cells.get(k);
        if (roads) roads.push(e);
        else cells.set(k, [e]);
      }
    }
  }
  return (x, z) => cells.get(cellKey(cell(x), cell(z))) ?? [];
}

/** `bakeRoadDecks`, with places to take a break. */
type RailSide = -1 | 1;
const railOn = (span: DeckRailSpan | undefined, side: RailSide): boolean => span !== undefined && (side < 0 ? span.left : span.right);

/** The raised road that another runs on into past its start (0) or end (1), its side that goes on from `side`, and which of its own ends is met. */
function nextAlong(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[], ribbon: DeckRibbon, side: RailSide, end: 0 | 1): { e: CityRoadEdge; side: RailSide; end: 0 | 1 } | null {
  const id = end === 0 ? ribbon.edge.a : ribbon.edge.b;
  const e = ribbon.joined[end] ? roadsAt(nodes, decks, nodes[id]).find((r) => r.e !== ribbon.edge)?.e : undefined;
  if (!e) return null;
  const met = e.a === id ? 0 : 1;
  // Its left is this one's when both run the same way.
  return { e, side: met !== end ? side : (-side as RailSide), end: met };
}

/** Whether a road's rail on a side (-1 left, 1 right) goes on along the next raised road past its start (0) or end (1). */
export function railGoesOn(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[], sideRails: ReadonlyMap<CityRoadEdge, readonly DeckRailSpan[]>, ribbon: DeckRibbon, side: RailSide, end: 0 | 1): boolean {
  const next = nextAlong(nodes, decks, ribbon, side, end);
  const spans = next && sideRails.get(next.e);
  return !!spans && railOn(spans[next.end === 0 ? 0 : spans.length - 1], next.side);
}

/**
 * Takes out the short pieces of rail that stand alone where a road is hardly
 * off the ground or another one at its level goes on beside it: they guard
 * nothing and only stand in the way.
 */
function dropLoneRails(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[], ribbons: DeckRibbons, sideRails: Map<CityRoadEdge, DeckRailSpan[]>, padRails: readonly DeckPadRail[]): void {
  interface Piece {
    e: CityRoadEdge;
    side: RailSide;
    k: number;
  }
  const lengthOf = ({ e, k }: Piece) => (sideRails.get(e)![k].t1 - sideRails.get(e)![k].t0) * ribbons.get(e)!.length;
  /** The piece of the same rail before or after this one along its road, or on the next road. */
  const after = ({ e, side, k }: Piece, way: -1 | 1): { piece: Piece; way: -1 | 1 } | null => {
    const spans = sideRails.get(e)!;
    if (spans[k + way]) return railOn(spans[k + way], side) ? { piece: { e, side, k: k + way }, way } : null;
    const next = nextAlong(nodes, decks, ribbons.get(e)!, side, way < 0 ? 0 : 1);
    const others = next && sideRails.get(next.e);
    if (!others) return null;
    const first = next.end === 0 ? 0 : others.length - 1;
    return railOn(others[first], next.side) ? { piece: { e: next.e, side: next.side, k: first }, way: next.end === 0 ? 1 : -1 } : null;
  };
  /** All of the rail this piece is part of, or null once that is long enough. */
  const shortRail = (piece: Piece): Piece[] | null => {
    const pieces = [piece];
    let long = lengthOf(piece);
    for (const start of [-1, 1] as const) {
      for (let next = after(piece, start); next; next = after(next.piece, next.way)) {
        long += lengthOf(next.piece);
        if (long >= LONE_RAIL_M) return null;
        pieces.push(next.piece);
      }
    }
    return long < LONE_RAIL_M ? pieces : null;
  };
  const needless = ({ e, side, k }: Piece): boolean => {
    const { t0, t1 } = sideRails.get(e)![k];
    return [t0, (t0 + t1) * 0.5, t1].every((t) => {
      const p = ribbonPoint(ribbons.get(e)!, side, t, -0.3);
      return p.y < OUTLINE_MIN_Y || edgesNear(nodes, decks, p.x, p.z).some((o) => o !== e && insideRibbon(ribbons.get(o), p.x, p.z) && Math.abs(edgeHeightAt(nodes, o, p.x, p.z) - p.y) < ROAD_LEVEL_M * 0.5);
    });
  };
  const besidePadRail = ({ e, side, k }: Piece): boolean => {
    const { t0, t1 } = sideRails.get(e)![k];
    return [t0, t1].some((t) => {
      const p = ribbonPoint(ribbons.get(e)!, side, t);
      return padRails.some((r) => Math.hypot(r.x - p.x, r.z - p.z) < r.width * 0.5 + LONE_RAIL_GAP_M);
    });
  };
  for (const [e, spans] of sideRails) {
    for (const side of [-1, 1] as const) {
      for (let k = 0; k < spans.length; k++) {
        const pieces = railOn(spans[k], side) ? shortRail({ e, side, k }) : null;
        if (!pieces?.every((p) => needless(p) && !besidePadRail(p))) continue;
        for (const p of pieces) sideRails.get(p.e)![p.k] = { ...sideRails.get(p.e)![p.k], [p.side < 0 ? 'left' : 'right']: false };
      }
    }
  }
}

/** The shape of a slab that is no plain box, round the middle of its road: what is drawn, and a little more at an end where it meets a junction. */
function solidOutline(r: DeckRibbon, centreX: number, centreZ: number): PadOutline | null {
  const { sections, edge } = r;
  const plain = (s: (typeof sections)[number]) => ([-1, 1] as const).every((side) => Math.abs(s.slant) * halfOn(s, side) < PLAIN_BOX_M && edge.halfWidth - halfOn(s, side) < PLAIN_BOX_M);
  if (sections.every(plain)) return null;
  const [ox, oz] = [r.x - centreX, r.z - centreZ];
  const last = r.outline.length - 1;
  return r.outline.map((p, i) => {
    // The corners at its start come first and last, those at its end in the middle.
    const atStart = i === 0 || i === last;
    const atEnd = i === sections.length - 1 || i === sections.length;
    const over = atStart && !r.joined[0] ? -DECK_OVERLAP_M : atEnd && !r.joined[1] ? DECK_OVERLAP_M : 0;
    return { x: p.x + ox + r.ux * over, z: p.z + oz + r.uz * over };
  });
}

export function* roadDeckSteps(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], openEnds: ReadonlySet<number> = new Set(), exits: readonly ElevatedEdgeExit[] = []): Steps<RoadDecks> {
  const colliders: StaticCollider[] = [];
  const pillars: DeckPillar[] = [];
  const padRails: DeckPadRail[] = [];
  const pads = new Map<number, PadOutline>();
  const slabs = new Map<number, SlabSurface>();
  const decks = edges.filter((e) => isDeckEdge(nodes, e));
  const groundRoads = edges.filter((other) => !isDeckEdge(nodes, other));
  const padWidth = new Map<number, { halfWidth: number; yaw: number }>();
  const railStarts = new Map<CityRoadEdge, Record<number, RailStart>>();
  const sideRails = new Map<CityRoadEdge, DeckRailSpan[]>();
  const ribbons = bakeDeckRibbons(nodes, decks);
  const RAIL_VIS_H = 1.05;

  const roadsByPillar = roadsWithin(nodes, edges, PILLAR_REACH_M);
  let done = 0;
  for (const e of decks) {
    yield { part: 'roads', done: (done++ / decks.length) * 0.8 };
    const ya = nodeY(nodes[e.a]);
    const yb = nodeY(nodes[e.b]);
    const [lo, hi] = ya <= yb ? [nodes[e.a], nodes[e.b]] : [nodes[e.b], nodes[e.a]];
    const dx = hi.x - lo.x;
    const dz = hi.z - lo.z;
    const len = Math.hypot(dx, dz);
    const ribbon = ribbons.get(e);
    if (!ribbon) continue;
    const rise = nodeY(hi) - nodeY(lo);
    const slope = rise / len;
    // A ramp collider rises toward its yaw's heading, so it faces from the low end to the high.
    const yaw = Math.atan2(-dx, -dz);
    const [centreX, centreZ] = [(lo.x + hi.x) * 0.5, (lo.z + hi.z) * 0.5];
    const shape = solidOutline(ribbon, centreX, centreZ);
    const overM = Math.max(DECK_OVERLAP_M, ...ribbon.sections.map((s) => Math.abs(s.slant) * Math.max(...s.halves)));
    const slab = createRampCollider(centreX, nodeY(lo) - slope * overM, centreZ, e.halfWidth * 2, rise + slope * overM * 2, len + overM * 2, yaw, true);
    colliders.push(shape ? { ...slab, padOutline: shape, padRimM: SHAPE_RIM_M } : slab);

    const railSpans = resolveDeckRailSpans(nodes, groundRoads, decks, ribbon);
    sideRails.set(e, railSpans);
    const first = (side: 'left' | 'right') => (railSpans.find((r) => r[side])?.t0 ?? Infinity) * len;
    const last = (side: 'left' | 'right') => (1 - ([...railSpans].reverse().find((r) => r[side])?.t1 ?? -Infinity)) * len;
    railStarts.set(e, { [e.a]: { near: first('right'), far: first('left') }, [e.b]: { near: last('left'), far: last('right') } });

    for (const n of [lo, hi]) {
      if (nodeY(n) <= DECK_MIN_Y_M) continue;
      const pad = padWidth.get(n.id);
      if (!pad || pad.halfWidth < e.halfWidth) padWidth.set(n.id, { halfWidth: e.halfWidth, yaw });
    }

    // Pillars, clear of both ground streets and any lower deck/ramp underneath.
    const count = Math.max(1, Math.round(len / PILLAR_SPACING_M));
    for (let k = 0; k < count; k++) {
      const t = (k + 0.5) / count;
      const x = lo.x + dx * t;
      const z = lo.z + dz * t;
      const top = nodeY(lo) + rise * t - DECK_THICKNESS_M;
      // Lower down, walls close the space below.
      if (top < DECK_OPEN_FROM_M - DECK_THICKNESS_M) continue;
      if (
        roadsByPillar(x, z).some((other) => other !== e && isWithin(nodes, other, x, z, other.halfWidth + PILLAR_REACH_M) && edgeHeightAt(nodes, other, x, z) < top + 0.1)
      ) {
        continue;
      }
      pillars.push({ x, z, top });
      colliders.push({ kind: 'box', min: { x: x - PILLAR_HALF_M, y: 0, z: z - PILLAR_HALF_M }, max: { x: x + PILLAR_HALF_M, y: top, z: z + PILLAR_HALF_M } });
    }
  }

  // Slabs over raised junctions and bends, with rails wherever the roads' own leave a hole round them.
  const addPadRail = (from: { x: number; z: number }, to: { x: number; z: number }, outX: number, outZ: number, y0: number, y1: number, letIn = 0.25, nose = false): void => {
    const baseY = Math.max(0, Math.min(y0, y1) - letIn);
    const top = Math.max(y0, y1) - baseY;
    const cx = (from.x + to.x) * 0.5;
    const cz = (from.z + to.z) * 0.5;
    const rail: DeckPadRail = {
      x: cx,
      y: baseY,
      z: cz,
      width: Math.hypot(to.x - from.x, to.z - from.z) + RAIL_JOINT_M,
      visHeight: RAIL_VIS_H + top,
      colHeight: RAIL_COL_H + top,
      visDepth: RAIL_VIS_W,
      colDepth: RAIL_COL_W,
      yaw: Math.atan2(outX, outZ),
    };
    const outShift = (RAIL_COL_W - RAIL_VIS_W) * 0.5;
    padRails.push(rail);
    const footY = letIn === 0 ? baseY + RAIL_RAISED_M : railFootY(baseY, Math.min(y0, y1));
    const box = createRailCollider(-outX, -outZ, cx + outX * outShift, footY, cz + outZ * outShift, rail.width, rail.colHeight - (footY - baseY), rail.colDepth, rail.yaw);
    colliders.push(nose ? { ...box, barrier: { x: -outX, z: -outZ, nose: true } } : box);
  };
  const dropRail = ({ e, side, along }: NonNullable<Corner['replaces']>[number], id: number): void => {
    const len = Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z);
    const atStart = e.a === id;
    const which = atStart === (side === 'near') ? 'right' : 'left';
    const cut = atStart ? along / len : 1 - along / len;
    const height = (t: number) => nodeY(nodes[e.a]) + (nodeY(nodes[e.b]) - nodeY(nodes[e.a])) * t;
    const part = (span: DeckRailSpan, t0: number, t1: number, open: boolean) => (t1 - t0 < 1e-6 ? [] : [{ ...span, t0, t1, baseY: height((t0 + t1) * 0.5), [which]: !open && span[which] }]);
    const spans = sideRails.get(e) ?? [];
    sideRails.set(
      e,
      spans.flatMap((span) => {
        const t = Math.max(span.t0, Math.min(span.t1, cut));
        return [...part(span, span.t0, t, atStart), ...part(span, t, span.t1, !atStart)];
      }),
    );
  };
  /** Whether a rail between two points at a node would have the slab or a road right behind it all along; if not, it is left to the outline. */
  const roadBehind = (from: { x: number; z: number }, to: { x: number; z: number }, outX: number, outZ: number, n: CityRoadNode): boolean =>
    [0.1, 0.5, 0.9].every((t) => {
      const [x, z] = [from.x + (to.x - from.x) * t - outX * RAIL_BACKING_M, from.z + (to.z - from.z) * t - outZ * RAIL_BACKING_M];
      return (
        insideOutline(pads.get(n.id), x - n.x, z - n.z) ||
        edgesNear(nodes, decks, x, z).some((e) => distanceToEdge(nodes, e, x, z) < e.halfWidth && !pastEnds(nodes, e, x, z) && Math.abs(edgeHeightAt(nodes, e, x, z) - nodeY(n)) < OUTLINE_LEVEL_M)
      );
    });
  done = 0;
  for (const [id, { halfWidth, yaw }] of padWidth) {
    yield { part: 'roads', done: 0.8 + (done++ / padWidth.size) * 0.2 };
    const n = nodes[id];
    const ny = nodeY(n);
    if (needsDeckJunctionPad(nodes, n)) {
      const outline = computeUnifiedJunctionPadPolygon(nodes, decks, id, halfWidth, ribbons).map((p) => ({ x: p.x - n.x, z: p.z - n.z }));
      const size = 2 * (Math.max(...outline.map((p) => Math.hypot(p.x, p.z))) + PAD_RIM_M);
      const surface = slabSurface(nodes, decks, n, size * 0.5);
      pads.set(id, outline);
      slabs.set(id, surface);
      colliders.push({ ...createRampCollider(n.x, ny, n.z, size, 0, size, yaw), padOutline: outline, padSurface: surface, ...(roadsAt(nodes, decks, n).some((r) => joinedAt(ribbons, r.e, id)) ? { padRimM: JOINED_PAD_RIM_M } : {}) });
    }
    if (ny < RAIL_MIN_ACTIVE_Y || openEnds.has(id) || roadsAt(nodes, decks, n).some((r) => joinedAt(ribbons, r.e, id))) continue;
    const laneAt = (x: number, z: number, over: readonly CityRoadEdge[]) =>
      barrierInRoad(nodes, decks, null, x, z, ny, id, over) || barrierInRoad(nodes, groundRoads, null, x, z, ny, id, over) || onWayThrough(nodes, [decks, groundRoads], n, x, z);
    for (const gap of openCorners(nodes, decks, n, (e) => railStarts.get(e)?.[id] ?? { near: Infinity, far: Infinity }, laneAt, ribbons)) {
      const inRoad = (x: number, z: number) => laneAt(x, z, gap.over);
      // A stub cut off out in the road is worse than the hole: cars would meet its end head-on.
      const endsInRoad = (p: { x: number; z: number }) => p !== gap.from && p !== gap.to && gap.over.some((e) => distanceToEdge(nodes, e, p.x, p.z) < e.halfWidth - LOOSE_END_M);
      const pokesOut = (p: { x: number; z: number }) => edgesNear(nodes, decks, p.x, p.z).some((e) => !(gap.replaces && gap.over.includes(e)) && Math.abs(edgeHeightAt(nodes, e, p.x, p.z) - ny) < OUTLINE_LEVEL_M && distanceToEdge(nodes, e, p.x, p.z) < e.halfWidth - TIP_KEEP_OUT_M && !pastEnds(nodes, e, p.x, p.z));
      for (const [start, end] of clearStretches(gap, inRoad)) {
        if (endsInRoad(start) || endsInRoad(end)) continue;
        const [from, to] = [cutBack(start, end, pokesOut, gap.replaces && 0.5), cutBack(end, start, pokesOut, gap.replaces && 0.5)];
        if (!roadBehind(from, to, gap.outX, gap.outZ, n)) continue;
        // It may run a good way down roads that slope.
        const slab = slabs.get(id);
        const height = (p: { x: number; z: number }) => slab && insideOutline(pads.get(id), p.x - gap.outX * RAIL_BACKING_M - n.x, p.z - gap.outZ * RAIL_BACKING_M - n.z) ? slabHeightAt(slab, p.x, p.z) : gap.y0 + ((gap.y1 - gap.y0) * Math.hypot(p.x - gap.from.x, p.z - gap.from.z)) / Math.hypot(gap.to.x - gap.from.x, gap.to.z - gap.from.z);
        const nose = gap.over.length === 0 && Math.hypot(to.x - from.x, to.z - from.z) < NOSE_M;
        addPadRail(from, to, gap.outX, gap.outZ, height(from), height(to), 0.25, nose);
        if (gap.replaces && start === gap.from && end === gap.to) gap.replaces.forEach((r) => dropRail(r, id));
      }
    }
  }
  dropLoneRails(nodes, decks, ribbons, sideRails, padRails);
  // The roads' own side rails, the same ones that are drawn.
  for (const [e, spans] of sideRails) {
    const ribbon = ribbons.get(e)!;
    for (const span of spans) {
      for (const [side, on] of [[-1, span.left], [1, span.right]] as const) {
        if (!on) continue;
        // Its inner face is the drawn rail's; what it is thicker goes outwards.
        const [from, to] = [ribbonPoint(ribbon, side, span.t0, RAIL_VIS_W), ribbonPoint(ribbon, side, span.t1, RAIL_VIS_W)];
        const len = Math.hypot(to.x - from.x, to.z - from.z);
        if (len < 0.01) continue;
        const [outX, outZ] = [(side * (to.z - from.z)) / len, (side * (from.x - to.x)) / len];
        const minY = Math.min(from.y, to.y);
        colliders.push(
          createRailCollider(
            -outX,
            -outZ,
            (from.x + to.x) * 0.5 + outX * RAIL_COL_W * 0.5,
            Math.max(0, minY - RAIL_ANCHOR_M),
            (from.z + to.z) * 0.5 + outZ * RAIL_COL_W * 0.5,
            RAIL_COL_W,
            RAIL_COL_H + Math.abs(to.y - from.y) + RAIL_ANCHOR_M,
            len + RAIL_JOINT_M,
            Math.atan2(from.x - to.x, from.z - to.z),
          ),
        );
      }
    }
  }
  // Whatever is still bare: the outline of all the raised roads together, which no lane crosses.
  const boxes = colliders.filter((c): c is StaticBoxCollider => c.kind === 'box');
  for (const r of yield* bareOutline(nodes, decks, groundRoads, boxes, openEnds, pads, slabs, ribbons)) addPadRail(r.from, r.to, r.outX, r.outZ, r.y0, r.y1, r.foot === 'on-top' ? 0 : 0.25);
  const wedges = yield* bakeDeckWedges({ nodes, decks, groundRoads, pads, slabs, ribbons });
  for (const w of wedges) colliders.push(w.collider);
  const walls = yield* bakeDeckWalls({ nodes, decks, groundRoads, pads, slabs, ribbons, exits });
  for (const w of walls) colliders.push(w.collider);
  return { colliders, pillars, padRails, pads, slabs, wedges, walls, sideRails, ribbons };
}

/** What joins the raised roads of a bake to each other. */
export interface DeckJoins {
  deckPads: ReadonlyMap<number, PadOutline>;
  deckSlabs: ReadonlyMap<number, SlabSurface>;
  deckWedgeIndex: WedgeIndex;
}

/**
 * The highest road deck under (x, z) that is no more than `stepM` above `y`, or
 * null when there is none. Past the end of a road that only runs on into the
 * next one, it is the next one's height that counts: the slab there is short.
 * Its slabs and wedges count too, given `joins`.
 */
export function deckHeightAt(
  nodes: readonly CityRoadNode[],
  decks: readonly CityRoadEdge[],
  x: number,
  z: number,
  y: number,
  joins?: Readonly<DeckJoins>,
  stepM = 1.5,
): number | null {
  let best = joins?.deckWedgeIndex.heightAt(x, z, y + stepM) ?? null;
  let beyond: number | null = null;
  for (const e of edgesNear(nodes, decks, x, z)) {
    for (let end = 0; joins && end < 2; end++) {
      const id = end === 0 ? e.a : e.b;
      const surface = joins.deckSlabs.get(id);
      if (!surface || !insideOutline(joins.deckPads.get(id), x - nodes[id].x, z - nodes[id].z)) continue;
      const h = slabHeightAt(surface, x, z);
      if (h <= y + stepM) best = Math.max(best ?? h, h);
    }
    const pad = y > 1.2 ? 0.55 : 0;
    if (distanceToEdge(nodes, e, x, z) > e.halfWidth + pad) continue;
    const h = deckSurfaceY(nodes, e, x, z);
    if (h > y + stepM) continue;
    if ([e.a, e.b].some((id) => nodes[id].neighbors.length === 2 && pastEnd(nodes, e, id, x, z))) beyond = Math.max(beyond ?? h, h);
    else best = Math.max(best ?? h, h);
  }
  return best ?? beyond;
}

function deckSurfaceY(nodes: readonly CityRoadNode[], e: CityRoadEdge, x: number, z: number): number {
  const A = nodes[e.a];
  const B = nodes[e.b];
  const lx = B.x - A.x;
  const lz = B.z - A.z;
  const len2 = lx * lx + lz * lz || 1;
  const t = Math.max(0, Math.min(1, ((x - A.x) * lx + (z - A.z) * lz) / len2));
  return nodeY(A) + (nodeY(B) - nodeY(A)) * t;
}

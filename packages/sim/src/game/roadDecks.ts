import { createBoxCollider, createRampCollider, StaticCollider } from '../engine/physics';
import type { CityRoadNode } from './cityBake';
import { CityRoadEdge, DECK_MIN_Y_M, distanceToEdge, edgeHeightAt, edgesNear, isDeckEdge, nodeY, ROAD_LEVEL_M } from './roadNetwork';

/*
 * Raised roads: freeways and their ramps. Each stretch of road up on a deck
 * is a sloped slab cars drive on (a ramp collider with crash barriers down
 * its sides), every raised junction a flat pad that fills the join, and
 * concrete pillars hold the decks up wherever they don't stand on a road.
 */

/** Whether (x, z) can be within `reach` of the road a-b at all: a cheap look before measuring. */
const withinReach = (a: { x: number; z: number }, b: { x: number; z: number }, x: number, z: number, reach: number): boolean =>
  x > Math.min(a.x, b.x) - reach && x < Math.max(a.x, b.x) + reach && z > Math.min(a.z, b.z) - reach && z < Math.max(a.z, b.z) + reach;

/** Deck slab, from the road surface down. */
export const DECK_THICKNESS_M = 1.2;
/** About this far apart along a deck. */
const PILLAR_SPACING_M = 36;
export const PILLAR_HALF_M = 0.9;
/** A deck stretch's collider runs this far past each end, so the next one overlaps it. */
const DECK_OVERLAP_M = 1;

/** Visual parapet barrier thickness along raised decks. */
export const RAIL_VIS_W = 0.42;
/** Slightly thicker physical collider width to prevent high-speed tunneling or seam gaps. */
export const RAIL_COL_W = 0.62;
/** Below this elevation above ground, a ramp is a flush touchdown apron (no rail drawn or collided). */
export const RAIL_MIN_ACTIVE_Y = 0.45;
/** Longest single rail; openings are cut to the nearest `RAIL_PIECE_M`. */
const RAIL_SEG_M = 8;
const RAIL_PIECE_M = 2;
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
}

/** Whether a raised node is a junction, bend, slope change, or dead-end needing a flat pad/cap. */
export function needsDeckJunctionPad(nodes: readonly CityRoadNode[], n: Readonly<CityRoadNode>): boolean {
  if (nodeY(n) <= DECK_MIN_Y_M) return false;
  if (n.neighbors.length !== 2) return true;
  const a = nodes[n.neighbors[0]];
  const b = nodes[n.neighbors[1]];
  if (!a || !b) return true;
  const ax = a.x - n.x;
  const az = a.z - n.z;
  const bx = b.x - n.x;
  const bz = b.z - n.z;
  const al = Math.hypot(ax, az);
  const bl = Math.hypot(bx, bz);
  if (al < 0.5 || bl < 0.5) return true;
  const dot = (ax * bx + az * bz) / (al * bl);
  if (dot > -0.96) return true; // Bend sharper than ~16 deg.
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
): Array<{ x: number; z: number }> {
  const n = nodes[nodeId];
  if (!n) return [];
  const corners: Array<{ x: number; z: number }> = [];
  const inset = 0.08;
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
    const hw = Math.max(0.5, e.halfWidth - inset);
    // Slightly pull forward along each outgoing edge so the pad seats cleanly under adjacent slabs.
    const fwd = Math.min(len * 0.25, 0.9);
    corners.push({ x: n.x + ux * fwd + rx * hw, z: n.z + uz * fwd + rz * hw });
    corners.push({ x: n.x + ux * fwd - rx * hw, z: n.z + uz * fwd - rz * hw });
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
 * Single source of truth for raised deck side barriers (used identically by
 * `bakeRoadDecks` colliders AND `cityBuilder` meshes so no drawn rail ever lacks
 * a collider and no invisible collider blocks an open junction entry).
 */
export function resolveDeckRailSpans(
  nodes: readonly CityRoadNode[],
  groundEdges: readonly CityRoadEdge[],
  decks: readonly CityRoadEdge[],
  e: CityRoadEdge,
  startId = e.a,
  endId = e.b,
  railWidth = RAIL_VIS_W,
): DeckRailSpan[] {
  const A = nodes[startId];
  const B = nodes[endId];
  const dx = B.x - A.x;
  const dz = B.z - A.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.5) return [];
  const ya = nodeY(A);
  const yb = nodeY(B);
  const rise = yb - ya;
  const ux = dx / len;
  const uz = dz / len;
  // In mergePlacedMeshes(yaw = atan2(dx, dz)), local +x is (uz, -ux), local -x is (-uz, ux).
  const rx = uz;
  const rz = -ux;
  const pieces = Math.max(1, Math.ceil(len / RAIL_PIECE_M));
  const lateralOff = Math.max(0.5, e.halfWidth - railWidth * 0.5);
  const isGround = !decks.includes(e);
  const spans: DeckRailSpan[] = [];

  const sideOpen = (sideSign: -1 | 1, t0: number, t1: number): boolean => {
    for (const ts of [t0, (t0 + t1) * 0.5, t1]) {
      const yHere = ya + rise * ts;
      const px = A.x + dx * ts + rx * lateralOff * sideSign;
      const pz = A.z + dz * ts + rz * lateralOff * sideSign;
      if (barrierInRoad(nodes, groundEdges, e, px, pz, yHere) || barrierInRoad(nodes, decks, e, px, pz, yHere)) return true;
      // Another deck at this height running along the edge: a merge, so the way across stays open.
      const ox = A.x + dx * ts + rx * e.halfWidth * sideSign;
      const oz = A.z + dz * ts + rz * e.halfWidth * sideSign;
      for (const other of edgesNear(nodes, decks, ox, oz)) {
        if (other === e || e.a === other.a || e.a === other.b || e.b === other.a || e.b === other.b) continue;
        if (distanceToEdge(nodes, other, ox, oz) < other.halfWidth && Math.abs(deckSurfaceY(nodes, other, ox, oz) - yHere) <= ROAD_LEVEL_M * 0.5) return true;
      }
    }
    return false;
  };

  for (let s = 0; s < pieces; s++) {
    const t0 = s / pieces;
    const t1 = (s + 1) / pieces;
    const low = isGround || Math.max(ya + rise * t0, ya + rise * t1) < RAIL_MIN_ACTIVE_Y;
    const left = !low && !sideOpen(-1, t0, t1);
    const right = !low && !sideOpen(1, t0, t1);
    // Join pieces alike into one rail, up to its longest length.
    const last = spans[spans.length - 1];
    if (last && last.left === left && last.right === right && (t1 - last.t0) * len <= RAIL_SEG_M + 1e-6) {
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
 */
export function barrierInRoad(
  nodes: readonly CityRoadNode[],
  edges: readonly CityRoadEdge[],
  self: CityRoadEdge | null,
  x: number,
  z: number,
  y: number,
): boolean {
  for (const other of edgesNear(nodes, edges, x, z)) {
    if (other === self) continue;
    if (distanceToEdge(nodes, other, x, z) >= other.halfWidth - RAIL_KEEP_OUT_M) continue;
    const roadY = deckSurfaceY(nodes, other, x, z);
    if (roadY < y + RAIL_COL_H && roadY + CAR_CLEAR_M > y - RAIL_ANCHOR_M) return true;
  }
  return false;
}

/** Backwards-compatible wrapper for callers that only check adjacent decks. */
export function computeDeckSideRails(
  nodes: readonly CityRoadNode[],
  decks: readonly CityRoadEdge[],
  e: CityRoadEdge,
  startId = e.a,
  endId = e.b,
  railWidth = RAIL_VIS_W,
): DeckRailSpan[] {
  return resolveDeckRailSpans(nodes, [], decks, e, startId, endId, railWidth);
}

export function bakeRoadDecks(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[]): RoadDecks {
  const colliders: StaticCollider[] = [];
  const pillars: DeckPillar[] = [];
  const padRails: DeckPadRail[] = [];
  const decks = edges.filter((e) => isDeckEdge(nodes, e));
  const groundRoads = edges.filter((other) => !isDeckEdge(nodes, other));
  const padWidth = new Map<number, { halfWidth: number; yaw: number }>();
  const RAIL_VIS_H = 1.05;

  for (const e of decks) {
    const ya = nodeY(nodes[e.a]);
    const yb = nodeY(nodes[e.b]);
    const [lo, hi] = ya <= yb ? [nodes[e.a], nodes[e.b]] : [nodes[e.b], nodes[e.a]];
    const dx = hi.x - lo.x;
    const dz = hi.z - lo.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const rise = nodeY(hi) - nodeY(lo);
    const slope = rise / len;
    // A ramp collider rises toward its yaw's heading, so it faces from the low end to the high.
    const yaw = Math.atan2(-dx, -dz);
    colliders.push(
      createRampCollider(
        (lo.x + hi.x) * 0.5,
        nodeY(lo) - slope * DECK_OVERLAP_M,
        (lo.z + hi.z) * 0.5,
        e.halfWidth * 2,
        rise + slope * DECK_OVERLAP_M * 2,
        len + DECK_OVERLAP_M * 2,
        yaw,
        true,
      ),
    );

    // Physical parapet guardrails matching visuals 1:1 from `resolveDeckRailSpans`.
    const ux = dx / len;
    const uz = dz / len;
    const rx = uz;
    const rz = -ux;
    // Center physical collider so its INNER face matches the visual barrier's inner face (extra thickness purely outward).
    const lateralColOff = Math.max(0.5, e.halfWidth - RAIL_VIS_W + RAIL_COL_W * 0.5);
    const railSpans = resolveDeckRailSpans(nodes, groundRoads, decks, e, lo.id, hi.id, RAIL_VIS_W);
    for (const span of railSpans) {
      if (!span.left && !span.right) continue;
      const y0 = nodeY(lo) + rise * span.t0;
      const y1 = nodeY(lo) + rise * span.t1;
      const minY = Math.min(y0, y1);
      const maxY = Math.max(y0, y1);
      const tMid = (span.t0 + span.t1) * 0.5;
      const segLen = len * (span.t1 - span.t0);
      const mx = lo.x + dx * tMid;
      const mz = lo.z + dz * tMid;
      const railBase = Math.max(0, minY - RAIL_ANCHOR_M);
      const railHeight = RAIL_COL_H + (maxY - minY) + RAIL_ANCHOR_M;
      if (span.left) {
        colliders.push(
          createBoxCollider(
            mx - rx * lateralColOff,
            railBase,
            mz - rz * lateralColOff,
            RAIL_COL_W,
            railHeight,
            segLen + RAIL_JOINT_M,
            yaw,
          ),
        );
      }
      if (span.right) {
        colliders.push(
          createBoxCollider(
            mx + rx * lateralColOff,
            railBase,
            mz + rz * lateralColOff,
            RAIL_COL_W,
            railHeight,
            segLen + RAIL_JOINT_M,
            yaw,
          ),
        );
      }
    }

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
      if (top < 0.3) continue;
      if (
        edges.some(
          (other) =>
            other !== e &&
            withinReach(nodes[other.a], nodes[other.b], x, z, other.halfWidth + PILLAR_HALF_M + 1) &&
            edgeHeightAt(nodes, other, x, z) < top + 0.1 &&
            distanceToEdge(nodes, other, x, z) < other.halfWidth + PILLAR_HALF_M + 1,
        )
      ) {
        continue;
      }
      pillars.push({ x, z, top });
      colliders.push({ kind: 'box', min: { x: x - PILLAR_HALF_M, y: 0, z: z - PILLAR_HALF_M }, max: { x: x + PILLAR_HALF_M, y: top, z: z + PILLAR_HALF_M } });
    }
  }

  // Flat pads over raised junctions/bends + matching concrete/physics rails sealing exposed cliff gaps (2-edge bends AND 3+ way forks/T-junctions).
  for (const [id, { halfWidth, yaw }] of padWidth) {
    const n = nodes[id];
    const ny = nodeY(n);
    if (needsDeckJunctionPad(nodes, n)) {
      colliders.push(createRampCollider(n.x, ny, n.z, halfWidth * 2 + 1.2, 0, halfWidth * 2 + 1.2, yaw));
    }
    if (ny >= 0.6 && n.neighbors.length >= 2) {
      const angles = n.neighbors
        .map((nbId) => {
          const nb = nodes[nbId];
          return nb ? Math.atan2(nb.x - n.x, nb.z - n.z) : null;
        })
        .filter((a): a is number => a !== null)
        .sort((a, b) => a - b);
      for (let ai = 0; ai < angles.length; ai++) {
        const a0 = angles[ai];
        const a1 = ai + 1 < angles.length ? angles[ai + 1] : angles[0] + Math.PI * 2;
        const gap = a1 - a0;
        if (gap <= Math.PI * 0.62) continue;
        const mid = a0 + gap * 0.5;
        const ox = Math.sin(mid);
        const oz = Math.cos(mid);
        const cx = n.x + ox * (halfWidth - RAIL_VIS_W * 0.5);
        const cz = n.z + oz * (halfWidth - RAIL_VIS_W * 0.5);
        const chordLen = Math.max(2.8, Math.min(Math.min(8.5, halfWidth * 1.4), 2 * halfWidth * Math.sin(Math.min(gap, 2.2) * 0.5) * 0.55));
        // Keep it out of every road's lanes, its ends included.
        const inRoad = [-0.5, 0, 0.5].some((f) => {
          const ex = cx + oz * chordLen * f;
          const ez = cz - ox * chordLen * f;
          return barrierInRoad(nodes, decks, null, ex, ez, ny) || barrierInRoad(nodes, groundRoads, null, ex, ez, ny);
        });
        if (inRoad) continue;
        const baseY = Math.max(0, ny - 0.25);
        const padRail: DeckPadRail = {
          x: cx,
          y: baseY,
          z: cz,
          width: chordLen,
          visHeight: RAIL_VIS_H + (ny - baseY),
          colHeight: RAIL_COL_H + (ny - baseY),
          visDepth: RAIL_VIS_W,
          colDepth: RAIL_COL_W,
          yaw: Math.atan2(ox, oz),
        };
        const outShift = (RAIL_COL_W - RAIL_VIS_W) * 0.5;
        padRails.push(padRail);
        colliders.push(
          createBoxCollider(
            padRail.x + ox * outShift,
            padRail.y,
            padRail.z + oz * outShift,
            padRail.width,
            padRail.colHeight,
            padRail.colDepth,
            padRail.yaw,
          ),
        );
      }
    }
  }
  return { colliders, pillars, padRails };
}

/** The highest road deck under (x, z) that is no more than a step above `y`, or null when there is none. */
export function deckHeightAt(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[], x: number, z: number, y: number): number | null {
  let best: number | null = null;
  for (const e of edgesNear(nodes, decks, x, z)) {
    const pad = y > 1.2 ? 0.55 : 0;
    if (distanceToEdge(nodes, e, x, z) > e.halfWidth + pad) continue;
    const h = deckSurfaceY(nodes, e, x, z);
    if (h <= y + 1.5 && (best === null || h > best)) best = h;
  }
  return best;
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

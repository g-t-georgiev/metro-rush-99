import { createRampCollider, StaticCollider } from '../engine/physics';
import type { CityRoadNode } from './cityBake';
import { CityRoadEdge, DECK_MIN_Y_M, distanceToEdge, edgesNear, isDeckEdge, nodeY } from './roadNetwork';

/*
 * Raised roads: freeways and their ramps. Each stretch of road up on a deck
 * is a sloped slab cars drive on (a ramp collider with crash barriers down
 * its sides), every raised junction a flat pad that fills the join, and
 * concrete pillars hold the decks up wherever they don't stand on a road.
 */

/** Deck slab, from the road surface down. */
export const DECK_THICKNESS_M = 1.2;
/** About this far apart along a deck. */
const PILLAR_SPACING_M = 36;
export const PILLAR_HALF_M = 0.9;
/** A deck stretch's collider runs this far past each end, so the next one overlaps it. */
const DECK_OVERLAP_M = 1;

export interface DeckPillar {
  x: number;
  z: number;
  /** Underside of the deck it holds up. */
  top: number;
}

export interface RoadDecks {
  colliders: StaticCollider[];
  pillars: DeckPillar[];
}

export function bakeRoadDecks(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[]): RoadDecks {
  const colliders: StaticCollider[] = [];
  const pillars: DeckPillar[] = [];
  const ground = edges.filter((e) => !isDeckEdge(nodes, e));
  const padWidth = new Map<number, { halfWidth: number; yaw: number }>();
  for (const e of edges) {
    if (!isDeckEdge(nodes, e)) continue;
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
    for (const n of [lo, hi]) {
      if (nodeY(n) <= DECK_MIN_Y_M) continue;
      const pad = padWidth.get(n.id);
      if (!pad || pad.halfWidth < e.halfWidth) padWidth.set(n.id, { halfWidth: e.halfWidth, yaw });
    }

    // Pillars, clear of the roads underneath.
    const count = Math.max(1, Math.round(len / PILLAR_SPACING_M));
    for (let k = 0; k < count; k++) {
      const t = (k + 0.5) / count;
      const x = lo.x + dx * t;
      const z = lo.z + dz * t;
      const top = nodeY(lo) + rise * t - DECK_THICKNESS_M;
      if (top < 0.3) continue;
      if (ground.some((g) => distanceToEdge(nodes, g, x, z) < g.halfWidth + PILLAR_HALF_M + 1)) continue;
      pillars.push({ x, z, top });
      colliders.push({ kind: 'box', min: { x: x - PILLAR_HALF_M, y: 0, z: z - PILLAR_HALF_M }, max: { x: x + PILLAR_HALF_M, y: top, z: z + PILLAR_HALF_M } });
    }
  }
  // A flat pad over each raised junction or bend fills the gap between the stretches meeting there.
  for (const [id, { halfWidth, yaw }] of padWidth) {
    const n = nodes[id];
    colliders.push(createRampCollider(n.x, nodeY(n), n.z, halfWidth * 2, 0, halfWidth * 2, yaw));
  }
  return { colliders, pillars };
}

/** The highest road deck under (x, z) that is no more than a step above `y`, or null when there is none. */
export function deckHeightAt(nodes: readonly CityRoadNode[], decks: readonly CityRoadEdge[], x: number, z: number, y: number): number | null {
  let best: number | null = null;
  for (const e of edgesNear(nodes, decks, x, z)) {
    if (distanceToEdge(nodes, e, x, z) > e.halfWidth) continue;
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

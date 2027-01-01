import type { Steps } from '../engine/steps';
import { createBoxCollider, StaticBoxCollider } from '../engine/physics';
import { slabHeightAt, SlabSurface } from '../engine/slabSurface';
import type { CityRoadNode } from './cityBake';
import { type DeckRibbons, insideRibbon, ribbonPoint, ribbonShareAt } from './deckRibbon';
import { type ElevatedEdgeExit, exitHeightAt, sideReachM } from './edgeExits';
import { insideOutline } from './padOutline';
import { CityRoadEdge, edgeHeightAt, edgesNear, isWithin, nodeY } from './roadNetwork';

/*
 * Under a ramp there is less and less room towards its foot. Where that is not
 * enough for every vehicle the space is closed: a wall from the road down to
 * the ground all round it, so nobody gets in below and comes up through the
 * road. One outline is drawn and solid alike.
 */

/** Deck slab, from the road surface down. */
export const DECK_THICKNESS_M = 1.2;
/** Room every vehicle has under a raised road that is open below: the tallest is 3.6 m. */
export const DECK_HEADROOM_M = 3.8;
/** A road lower than this is closed below. */
export const DECK_OPEN_FROM_M = DECK_HEADROOM_M + DECK_THICKNESS_M;
/** Lower than this a car drives up onto the road's edge as onto a kerb. */
const WALL_FROM_M = 0.35;
const HIGH_ENOUGH_M = 1;
/** The top of a wall is inside the slab, well below the road, but no lower than what stops a car while the road is above that. */
const wallTop = (roadY: number): number => Math.max(roadY - DECK_THICKNESS_M * 0.5, Math.min(roadY - 0.05, HIGH_ENOUGH_M));
const WALL_THICKNESS_M = 0.5;
/** A road higher over a car's wheels than this is over the car, not under it. */
export const CAR_CLIMB_M = 0.35;
/** The outline is looked at every `STEP_M`; one wall is at most `WALL_M` long. */
const STEP_M = 0.5;
const WALL_M = 8;
/** Its solid top is level, at its lower end: low down, where that matters, it is only as long as the road rises by this much. */
const WALL_RISE_M = 0.2;
/** A road further below than this is another level, not one a car may cross over from (`MAX_STEP_M` in deckWedges.ts). */
const LEVEL_M = 1.76;
/** Whether the closed space goes on past an edge is seen from this far beyond it. */
const PROBE_M = 0.3;
/** Shorter than this it only fills the corner of a bend, where no car fits. */
const SHORT_M = 0.45;
/** Walls overlap a little at their ends. */
const JOINT_M = 0.2;

interface Point {
  x: number;
  z: number;
}

/** A wall from the ground up, facing (outX, outZ), with a top that follows the road. */
export interface DeckWall {
  from: Point;
  to: Point;
  outX: number;
  outZ: number;
  /** The height of the road over either end. */
  y0: number;
  y1: number;
  collider: StaticBoxCollider;
}

/** What the walls are baked from: the raised roads, the streets, and the slabs where raised roads meet. */
interface DeckPlan {
  nodes: readonly CityRoadNode[];
  decks: readonly CityRoadEdge[];
  groundRoads: readonly CityRoadEdge[];
  pads: ReadonlyMap<number, ReadonlyArray<Point>>;
  slabs: ReadonlyMap<number, SlabSurface>;
  ribbons: DeckRibbons;
  /** The raised roads out of town: each goes on from its last point to the map edge. */
  exits: readonly ElevatedEdgeExit[];
}

/** Walls round every space under the raised roads that is too low for a vehicle. A street that runs through it stays open. */
export function* bakeDeckWalls({ nodes, decks, groundRoads, pads, slabs, ribbons, exits }: DeckPlan): Steps<DeckWall[]> {
  const walls: DeckWall[] = [];
  const lowPad = (id: number) => pads.has(id) && nodeY(nodes[id]) < DECK_OPEN_FROM_M;
  /** Whether the space below (x, z) is closed by a road that a car could cross over to from one at `y`. */
  const closed = (x: number, z: number, y: number): boolean =>
    edgesNear(nodes, decks, x, z).some((e) => {
      if ([e.a, e.b].some((id) => lowPad(id) && nodeY(nodes[id]) > y - LEVEL_M && insideOutline(pads.get(id), x - nodes[id].x, z - nodes[id].z))) return true;
      const roadY = edgeHeightAt(nodes, e, x, z);
      if (roadY >= DECK_OPEN_FROM_M || roadY < y - LEVEL_M) return false;
      return insideRibbon(ribbons.get(e), x, z);
    });
  /** Whether (x, z) is past the end of a street that goes no further. */
  const pastEnd = (e: CityRoadEdge, x: number, z: number): boolean =>
    [[e.a, e.b], [e.b, e.a]].some(([end, other]) => {
      const [n, o] = [nodes[end], nodes[other]];
      return n.neighbors.length === 1 && (x - n.x) * (n.x - o.x) + (z - n.z) * (n.z - o.z) > 0;
    });
  /** Whether a wall at (x, z) would stand in a road that passes below one at `y`. */
  const inRoad = (x: number, z: number, y: number): boolean =>
    edgesNear(nodes, groundRoads, x, z).some((e) => isWithin(nodes, e, x, z, e.halfWidth + WALL_THICKNESS_M) && !pastEnd(e, x, z)) ||
    edgesNear(nodes, decks, x, z).some((e) => isWithin(nodes, e, x, z, e.halfWidth - WALL_THICKNESS_M) && edgeHeightAt(nodes, e, x, z) < y - LEVEL_M);

  const add = (from: Point, to: Point, outX: number, outZ: number, y0: number, y1: number): void => {
    const len = Math.hypot(to.x - from.x, to.z - from.z);
    if (len < SHORT_M) return;
    const box = createBoxCollider(
      (from.x + to.x) * 0.5 - outX * WALL_THICKNESS_M * 0.5,
      0,
      (from.z + to.z) * 0.5 - outZ * WALL_THICKNESS_M * 0.5,
      len + JOINT_M,
      wallTop(Math.min(y0, y1)),
      WALL_THICKNESS_M,
      Math.atan2(outX, outZ),
    );
    // Like a barrier, it holds cars off and never lifts them.
    walls.push({ from, to, outX, outZ, y0, y1, collider: { ...box, barrier: { x: outX, z: outZ } } });
  };
  /** Walls along one edge of a road or slab, wherever the closed space ends there. */
  const walk = (from: Point, to: Point, outX: number, outZ: number, roadY: (x: number, z: number) => number): void => {
    const steps = Math.max(1, Math.round(Math.hypot(to.x - from.x, to.z - from.z) / STEP_M));
    const on = (i: number): Point => ({ x: from.x + ((to.x - from.x) * i) / steps, z: from.z + ((to.z - from.z) * i) / steps });
    const top = (i: number) => roadY(on(i).x, on(i).z);
    const stepM = Math.hypot(to.x - from.x, to.z - from.z) / steps;
    let start = -1;
    for (let i = 0; i <= steps; i++) {
      const { x, z } = on(i + 0.5);
      const ends = i < steps && roadY(x, z) >= WALL_FROM_M && !closed(x + outX * PROBE_M, z + outZ * PROBE_M, roadY(x, z)) && !inRoad(x, z, roadY(x, z));
      const full = start >= 0 && ((i - start) * stepM >= WALL_M || (Math.min(top(start), top(i)) < HIGH_ENOUGH_M && Math.abs(top(i) - top(start)) >= WALL_RISE_M));
      if (start >= 0 && (!ends || full)) {
        add(on(start), on(i), outX, outZ, top(start), top(i));
        start = -1;
      }
      if (ends && start < 0) start = i;
    }
  };

  let done = 0;
  for (const e of decks) {
    yield { part: 'walls', done: 0.5 + (done++ / decks.length) * 0.4 };
    const ribbon = ribbons.get(e);
    const [ya, yb] = [nodeY(nodes[e.a]), nodeY(nodes[e.b])];
    const [lowY, highY] = [Math.min(ya, yb), Math.max(ya, yb)];
    if (!ribbon || lowY >= DECK_OPEN_FROM_M) continue;
    // Closed from its low end up to where there is room below.
    const share = highY > DECK_OPEN_FROM_M ? (DECK_OPEN_FROM_M - lowY) / (highY - lowY) : 1;
    const [t0, t1] = ya <= yb ? [0, share] : [1 - share, 1];
    const roadY = (x: number, z: number) => edgeHeightAt(nodes, e, x, z);
    // Where it opens the wall across is square to the road, whichever way its ends slant.
    const cutAt = (side: -1 | 1, t: number) => (t === 0 || t === 1 ? t : ribbonShareAt(ribbon, side, t * ribbon.length));
    const cutsOf = (side: -1 | 1) => {
      const [from, to] = [cutAt(side, t0), cutAt(side, t1)];
      return [from, ...ribbon.sections.map((s) => s.t).filter((t) => t > from + 1e-6 && t < to - 1e-6), to];
    };
    /** Along the shape, facing left of the way from one point to the other. */
    const face = (from: Point, to: Point) => {
      const len = Math.hypot(to.x - from.x, to.z - from.z);
      if (len > 0.05) walk(from, to, (from.z - to.z) / len, (to.x - from.x) / len, roadY);
    };
    cutsOf(-1).forEach((t, i, cuts) => i > 0 && face(ribbonPoint(ribbon, -1, cuts[i - 1]), ribbonPoint(ribbon, -1, t)));
    cutsOf(1).forEach((t, i, cuts) => i > 0 && face(ribbonPoint(ribbon, 1, t), ribbonPoint(ribbon, 1, cuts[i - 1])));
    face(ribbonPoint(ribbon, -1, cutAt(-1, t1)), ribbonPoint(ribbon, 1, cutAt(1, t1)));
    face(ribbonPoint(ribbon, 1, cutAt(1, t0)), ribbonPoint(ribbon, -1, cutAt(-1, t0)));
  }
  // The last piece of a road out of town, from its last point on: either side as far as the map goes.
  for (const e of exits.filter(({ y }) => y < DECK_OPEN_FROM_M)) {
    const pieceM = Math.hypot(e.edgeX - e.x, e.edgeZ - e.z);
    for (const side of [-1, 1] as const) {
      const [outX, outZ] = [-e.dirZ * side, e.dirX * side];
      const lengthM = pieceM + sideReachM(e, side);
      if (lengthM < SHORT_M) continue;
      const from = { x: e.x + outX * e.halfWidth, z: e.z + outZ * e.halfWidth };
      walk(from, { x: from.x + e.dirX * lengthM, z: from.z + e.dirZ * lengthM }, outX, outZ, (x, z) => exitHeightAt(e, (x - e.edgeX) * e.dirX + (z - e.edgeZ) * e.dirZ));
    }
  }
  for (const [id, outline] of pads) {
    if (!lowPad(id)) continue;
    yield { part: 'walls', done: 0.9 };
    const n = nodes[id];
    outline.forEach((p, i) => {
      const q = outline[(i + 1) % outline.length];
      const len = Math.hypot(q.x - p.x, q.z - p.z);
      if (len > 0.05) walk({ x: n.x + p.x, z: n.z + p.z }, { x: n.x + q.x, z: n.z + q.z }, (q.z - p.z) / len, (p.x - q.x) / len, (x, z) => slabHeightAt(slabs.get(id)!, x, z));
    });
  }
  return walls;
}

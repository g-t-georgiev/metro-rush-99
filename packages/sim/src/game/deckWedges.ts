import type { Steps } from '../engine/steps';
import { StaticRampCollider } from '../engine/physics';
import { slabHeightAt, SlabSurface } from '../engine/slabSurface';
import type { CityRoadNode } from './cityBake';
import { type DeckRibbons, insideRibbon, ribbonJoinedAt, ribbonPoint } from './deckRibbon';
import { insideOutline } from './padOutline';
import { CityRoadEdge, distanceToEdge, edgeHeightAt, edgesNear, isWithin } from './roadNetwork';

/*
 * Where two raised roads part, the edge of the higher one lies in the lane of
 * the lower one for a while. A wedge along that edge makes it a slope to drive
 * up or down instead of a ledge.
 */

/** Three corners in world terms, with the plane they span. */
export interface DeckWedge {
  corners: ReadonlyArray<{ x: number; y: number; z: number }>;
  collider: StaticRampCollider;
}

/** The edge is looked at every this many metres. */
const STEP_M = 2;
/** Where a wedge starts or ends between two of those is found by halving the way this often. */
const END_HALVINGS = 4;
/** Lower than this nobody feels it. */
const MIN_STEP_M = 0.04;
/** Past a rim a road that simply runs on downhill is already this much lower. */
const MIN_RIM_STEP_M = 0.08;
/** A road further below than this is another level, not a step down (`SLAB_STEP_M` in physics.ts). */
const MAX_STEP_M = 1.75;
/** Metres down per metre across. A car may come at it head on, at a junction: any steeper and it is thrown up. */
const FALL = 0.07;
/** By the lower road's own edge, where no wheel goes, the wedge runs out: this many metres wide per metre in from there. */
const WIDEN = 2;
/** A wedge that has no room to be flatter than this is left out: beside a road that high, a car stays on its own. */
const STEEPEST = 0.18;
/** On a ramp that is steep itself it may be steeper, but no more than this over the ramp. */
const STEEPEST_OVER_ROAD = 0.14;
/** The foot of a wedge lies this far into the lower road. */
const SUNK_M = 0.02;

/** A slab, and the end of a road, carry wheels this far past what is drawn of them; a slab whose roads run on into each other hardly does. */
const RIM_M = 0.62;
const JOINED_RIM_M = 0.1;
/** A road less than this over a wedge leaves no room for a car on it. */
const HEADROOM_M = 3;
/** One no higher than this over it is the next slope up, not a roof. */
const ROOF_FROM_M = 0.3;
/** Whether road goes on past an edge is seen from this far beyond it. */
const PROBE_M = 0.15;

interface Rung {
  /** The edge itself; `top` is a rim further out, if it has one. */
  edge: { x: number; y: number; z: number };
  /** On the edge of the higher road, and at the foot of the wedge. */
  top: { x: number; y: number; z: number };
  foot: { x: number; y: number; z: number };
}

/** What the wedges are baked from: the raised roads, the streets, and the slabs where raised roads meet. */
interface DeckPlan {
  nodes: readonly CityRoadNode[];
  decks: readonly CityRoadEdge[];
  groundRoads: readonly CityRoadEdge[];
  pads: ReadonlyMap<number, ReadonlyArray<{ x: number; z: number }>>;
  slabs: ReadonlyMap<number, SlabSurface>;
  ribbons: DeckRibbons;
}

/** A straight edge of a road or a slab, with nothing of it on the `out` side. */
interface DeckEdgeLine {
  from: { x: number; z: number };
  to: { x: number; z: number };
  outX: number;
  outZ: number;
  height: (x: number, z: number) => number;
  road: CityRoadEdge | null;
  pad: number;
  rimM: number;
}

export function* bakeDeckWedges({ nodes, decks, groundRoads, pads, slabs, ribbons }: DeckPlan): Steps<DeckWedge[]> {
  const out: DeckWedge[] = [];
  /** Whether (x, z) is on a stretch of road, not off one of its ends. */
  const onRoad = (e: CityRoadEdge, x: number, z: number) => {
    const ribbon = ribbons.get(e);
    if (ribbon) return insideRibbon(ribbon, x, z);
    const [a, b] = [nodes[e.a], nodes[e.b]];
    return isWithin(nodes, e, x, z, e.halfWidth) && (x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z) >= 0 && (x - b.x) * (a.x - b.x) + (z - b.z) * (a.z - b.z) >= 0;
  };
  /** Whether a slab (or the ground it carries under its rails) is at (x, z). */
  const onPad = (id: number, x: number, z: number) => insideOutline(pads.get(id), x - nodes[id].x, z - nodes[id].z);
  /** The highest road at (x, z) that is at most a step under `y`, or null. */
  const roadBelow = (x: number, z: number, y: number): number | null => {
    let best: number | null = null;
    for (const roads of [decks, groundRoads]) {
      for (const e of edgesNear(nodes, roads, x, z)) {
        if (!onRoad(e, x, z)) continue;
        const at = edgeHeightAt(nodes, e, x, z);
        if (at < y && at > y - MAX_STEP_M - 0.5 && (best === null || at > best)) best = at;
      }
    }
    return best;
  };
  /** Whether another road runs just over (x, z): a car lifted there would be up in its underside. */
  const roofed = (x: number, z: number, y: number): boolean => {
    for (const e of edgesNear(nodes, decks, x, z)) {
      const over = edgeHeightAt(nodes, e, x, z) - y;
      if (over > ROOF_FROM_M && over < HEADROOM_M && distanceToEdge(nodes, e, x, z) < e.halfWidth) return true;
    }
    return false;
  };
  const rungAt = (line: DeckEdgeLine, edgeX: number, edgeZ: number): Rung | null => {
    const y = line.height(edgeX, edgeZ);
    const least = line.rimM > 0 ? MIN_RIM_STEP_M : MIN_STEP_M;
    const [x, z] = [edgeX + line.outX * line.rimM, edgeZ + line.outZ * line.rimM];
    const [px, pz] = [x + line.outX * PROBE_M, z + line.outZ * PROBE_M];
    let low: CityRoadEdge | null = null;
    let step = Infinity;
    for (const roads of [decks, groundRoads]) {
      for (const other of edgesNear(nodes, roads, x, z)) {
        // A slab as high as this edge goes on here, or a road does.
        for (const id of [other.a, other.b]) if (id !== line.pad && onPad(id, px, pz) && Math.abs(slabHeightAt(slabs.get(id)!, px, pz) - y) < least) return null;
        if (other === line.road || !onRoad(other, px, pz)) continue;
        if (Math.abs(edgeHeightAt(nodes, other, px, pz) - y) < least) return null;
        if (!onRoad(other, x, z)) continue;
        const down = y - edgeHeightAt(nodes, other, x, z);
        if (down < least || down >= MAX_STEP_M) continue;
        if (down < step) [low, step] = [other, down];
      }
    }
    if (!low) return null;
    const inside = low.halfWidth - distanceToEdge(nodes, low, x, z);
    let wide = Math.min(step / FALL, inside * WIDEN);
    // Its foot stays on a road that carries on from the lower one.
    for (; wide > 0.1; wide *= 0.85) {
      const [fx, fz] = [x + line.outX * wide, z + line.outZ * wide];
      const foot = roadBelow(fx, fz, y);
      if (foot === null) continue;
      if (roofed(fx, fz, y) || ((y - foot) / wide > STEEPEST && step / wide > STEEPEST_OVER_ROAD)) return null;
      return { edge: { x: edgeX, y, z: edgeZ }, top: { x, y, z }, foot: { x: fx, y: foot - SUNK_M, z: fz } };
    }
    return null;
  };
  const add = (...facets: Array<DeckWedge['corners']>) => {
    for (const corners of facets) {
      // Nothing is held up over a gap between two roads.
      const [x, y, z] = (['x', 'y', 'z'] as const).map((k) => (corners[0][k] + corners[1][k] + corners[2][k]) / 3);
      if (roadBelow(x, z, y + MIN_STEP_M) === null) continue;
      const wedge = wedgeOf(corners);
      if (wedge) out.push(wedge);
    }
  };
  /** Where wedges stop, the last one runs out along the edge too, the way (ax, az): its end would be a step itself. */
  const runOut = ({ top, foot }: Rung, ax: number, az: number) => {
    const under = roadBelow(top.x, top.z, top.y);
    if (under === null || top.y - under < MIN_RIM_STEP_M) return;
    const step = top.y - under;
    for (let far = step / FALL; far > step / STEEPEST; far *= 0.85) {
      const [x, z] = [top.x + ax * far, top.z + az * far];
      const y = roadBelow(x, z, top.y);
      if (y === null) continue;
      if (!roofed(x, z, top.y)) add([top, foot, { x, y: y - SUNK_M, z }]);
      return;
    }
  };
  /** Wedges along an edge; returns how it starts and ends. */
  const follow = (line: DeckEdgeLine): [Rung | null, Rung | null] => {
    const { from, to } = line;
    const length = Math.hypot(to.x - from.x, to.z - from.z) || 1;
    const [ax, az] = [(to.x - from.x) / length, (to.z - from.z) / length];
    const steps = Math.max(1, Math.round(length / STEP_M));
    const at = (i: number) => rungAt(line, from.x + ((to.x - from.x) * i) / steps, from.z + ((to.z - from.z) * i) / steps);
    const fill = (a: Rung, b: Rung) => {
      add([a.top, b.top, b.foot], [a.top, b.foot, a.foot]);
      if (line.rimM > 0) add([a.edge, b.edge, b.top], [a.edge, b.top, a.top]);
    };
    const first = at(0);
    if (first) runOut(first, -ax, -az);
    let last = first;
    for (let i = 1; i <= steps; i++) {
      const rung = at(i);
      const known = rung ?? last;
      if (rung && last) fill(last, rung);
      else if (known) {
        // The wedge starts or ends somewhere in between: what it left out there would be a step.
        let end = known;
        let [is, not] = rung ? [i, i - 1] : [i - 1, i];
        for (let k = 0; k < END_HALVINGS; k++) {
          const half = (is + not) / 2;
          const found = at(half);
          if (found) [end, is] = [found, half];
          else not = half;
        }
        if (rung) {
          fill(end, rung);
          runOut(end, -ax, -az);
        } else {
          fill(known, end);
          runOut(end, ax, az);
        }
      }
      last = rung;
    }
    if (last) runOut(last, ax, az);
    return [first, last];
  };
  const corners = new Map<string, Rung>();
  /** Slabs with a road that runs on into another there. */
  const joined = new Set<number>();
  let done = 0;
  for (const e of decks) {
    yield { part: 'walls', done: (done++ / decks.length) * 0.4 };
    const [a, b] = [nodes[e.a], nodes[e.b]];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const ribbon = ribbons.get(e);
    if (!ribbon) continue;
    for (const id of [e.a, e.b]) if (ribbonJoinedAt(ribbon, id)) joined.add(id);
    if (length < 0.5) continue;
    for (const side of [-1, 1] as const) {
      ribbon.sections.slice(1).forEach((s, i) => {
        const [from, to] = [ribbonPoint(ribbon, side, ribbon.sections[i].t), ribbonPoint(ribbon, side, s.t)];
        const long = Math.hypot(to.x - from.x, to.z - from.z);
        const rungs = follow({ from, to, outX: (side * (to.z - from.z)) / long, outZ: (side * (from.x - to.x)) / long, height: (x, z) => edgeHeightAt(nodes, e, x, z), road: e, pad: -1, rimM: 0 });
        // Round the corner to the stretch before or after it, whose edge starts at the same point.
        [from, to].forEach((p, end) => {
          const rung = rungs[end];
          if (!rung) return;
          const key = `${p.x.toFixed(2)},${p.z.toFixed(2)}`;
          const other = corners.get(key);
          if (other) add([rung.top, rung.foot, other.foot]);
          else corners.set(key, rung);
        });
      });
    }
    // Its ends, square across.
    for (const [n, end] of [[a, -1], [b, 1]] as const) {
      if (ribbonJoinedAt(ribbon, n.id)) continue;
      const [outX, outZ] = [((b.x - a.x) / length) * end, ((b.z - a.z) / length) * end];
      const corner = (side: -1 | 1) => ribbonPoint(ribbon, side, end < 0 ? 0 : 1);
      follow({ from: corner(end < 0 ? 1 : -1), to: corner(end), outX, outZ, height: () => n.y ?? 0, road: e, pad: n.id, rimM: RIM_M });
    }
  }
  for (const [id, pad] of pads) {
    yield { part: 'walls', done: 0.4 };
    const n = nodes[id];
    const sides = pad.map((p, i): [Rung | null, Rung | null] => {
      const q = pad[(i + 1) % pad.length];
      const length = Math.hypot(q.x - p.x, q.z - p.z);
      if (length < 0.05) return [null, null];
      // The outline runs with its inside on the left.
      const [outX, outZ] = [(q.z - p.z) / length, (p.x - q.x) / length];
      return follow({ from: { x: n.x + p.x, z: n.z + p.z }, to: { x: n.x + q.x, z: n.z + q.z }, outX, outZ, height: (x, z) => slabHeightAt(slabs.get(id)!, x, z), road: null, pad: id, rimM: joined.has(id) ? JOINED_RIM_M : RIM_M });
    });
    // Round its corners.
    sides.forEach(([, end], i) => {
      const start = sides[(i + 1) % sides.length][0];
      if (end && start) add([end.edge, end.top, start.top], [end.top, end.foot, start.foot], [end.top, start.foot, start.top]);
    });
  }
  return out;
}

/** The solid facet over three corners, or null when they span next to nothing. */
function wedgeOf(corners: ReadonlyArray<{ x: number; y: number; z: number }>): DeckWedge | null {
  const [p, q, r] = corners;
  const [qx, qy, qz] = [q.x - p.x, q.y - p.y, q.z - p.z];
  const [rx, ry, rz] = [r.x - p.x, r.y - p.y, r.z - p.z];
  const area = qx * rz - qz * rx;
  if (Math.abs(area) < 0.05) return null;
  // Metres up per metre along x and z.
  const climbX = (qy * rz - ry * qz) / area;
  const climbZ = (ry * qx - qy * rx) / area;
  const slope = Math.hypot(climbX, climbZ);
  const [ux, uz] = slope > 1e-9 ? [climbX / slope, climbZ / slope] : [1, 0];
  const center = { x: (p.x + q.x + r.x) / 3, y: (p.y + q.y + r.y) / 3, z: (p.z + q.z + r.z) / 3 };
  const reach = Math.max(...corners.map((c) => Math.hypot(c.x - center.x, c.z - center.z)));
  // A plane, as a road wide and long enough to cover the facet.
  const surface: SlabSurface = {
    roads: [{ x: center.x - ux * reach, y: center.y - slope * reach, z: center.z - uz * reach, ux, uz, length: reach * 2, slope, halfWidth: reach * 2, fallStart: 0, fallEnd: 0 }],
  };
  return {
    corners,
    collider: {
      kind: 'ramp',
      center,
      width: 2 * Math.max(...corners.map((c) => Math.abs(c.x - center.x))),
      height: 0,
      length: 2 * Math.max(...corners.map((c) => Math.abs(c.z - center.z))),
      yaw: 0,
      cosYaw: 1,
      sinYaw: 0,
      padOutline: corners.map((c) => ({ x: c.x - center.x, z: c.z - center.z })),
      padSurface: surface,
      padRimM: 0,
    },
  };
}

/** The wedges near a place, for whoever asks how high the road is there. */
export class WedgeIndex {
  private readonly cells = new Map<string, DeckWedge[]>();

  constructor(wedges: readonly DeckWedge[]) {
    for (const w of wedges) {
      const xs = w.corners.map((c) => Math.floor(c.x / WEDGE_CELL_M));
      const zs = w.corners.map((c) => Math.floor(c.z / WEDGE_CELL_M));
      for (let ix = Math.min(...xs); ix <= Math.max(...xs); ix++) {
        for (let iz = Math.min(...zs); iz <= Math.max(...zs); iz++) {
          const key = `${ix},${iz}`;
          const cell = this.cells.get(key);
          if (cell) cell.push(w);
          else this.cells.set(key, [w]);
        }
      }
    }
  }

  /** The highest wedge at (x, z) that is no higher than `maxY`, or null. */
  heightAt(x: number, z: number, maxY: number): number | null {
    let best: number | null = null;
    for (const { corners, collider } of this.cells.get(`${Math.floor(x / WEDGE_CELL_M)},${Math.floor(z / WEDGE_CELL_M)}`) ?? []) {
      let sides = 0;
      for (let i = 0; i < 3; i++) {
        const p = corners[i];
        const q = corners[(i + 1) % 3];
        sides += (q.x - p.x) * (z - p.z) - (q.z - p.z) * (x - p.x) >= 0 ? 1 : -1;
      }
      if (Math.abs(sides) !== 3) continue;
      const y = slabHeightAt(collider.padSurface!, x, z);
      if (y <= maxY && (best === null || y > best)) best = y;
    }
    return best;
  }
}
const WEDGE_CELL_M = 16;

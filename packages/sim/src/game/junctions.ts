import type { CityRoadGraph, CityRoadNode } from './cityBake';
import type { CityRoadEdge } from './roadNetwork';
import { approachKey, isSignalized, SignalAxis, STOP_LINE_M, travelAxis } from './trafficRules';

/*
 * The layout of a junction, from the real width and angle of its roads: how far
 * each road's mouth reaches from the middle, where its crossing lies and where
 * cars stop. The paint, the walkers and the drivers all read it here.
 */

/** From a road's mouth (the edge of the road it meets) to the middle of its crossing. */
export const MOUTH_TO_CROSSING_M = 3.5;
/** From a road's mouth to the middle of the painted stop line. */
export const MOUTH_TO_BAR_M = MOUTH_TO_CROSSING_M + 3.2;
/** From a road's mouth to the middle of a car waiting there, its nose short of the crossing. */
export const MOUTH_TO_STOP_M = 8;
/** Roads that meet at a sharp angle share their ground for a long way; past this they count as apart. */
const MOUTH_MAX_M = 22;
/** A crossing is set back by this much more at the most, to keep it off the one beside it. */
const SET_BACK_MOST_M = 24;
/** Across the way people walk. */
export const CROSSWALK_WIDTH_M = 3;
/** Sine of the angle below which two roads run on into each other, or part like a fork. */
const ALONG_SINE = 0.26;
/** A waiting car's tail reaches this far behind its middle. */
const TAIL_M = 2.5;
/** A junction further than this down a bending road is none of the driver's business yet. */
const LOOK_THROUGH_M = 60;

/** One road into a junction, for a car driving towards it. */
export interface Approach {
  /** The junction ahead, past any bends of the road. */
  node: CityRoadNode;
  /** The neighbour of the junction it comes in from: whose light it obeys. */
  from: number;
  /** How the road enters it (unit vector towards the junction) and the way it runs. */
  dirX: number;
  dirZ: number;
  axis: SignalAxis;
  /** Metres of road from the edge's end to the junction (0 unless the road bends first). */
  beyondM: number;
  /** Where the junction's other roads begin, from its middle. */
  mouthM: number;
  /** Where a car stops, from its middle; Infinity when there is no room to wait: it clears the junction behind it instead. */
  stopM: number;
  /** A side road here gives way to the road running through (no lights). */
  givesWay: boolean;
}

/** A spot on the road that leaves a junction, some metres out. */
export interface LegSpot {
  x: number;
  z: number;
  /** Away from the junction. */
  ux: number;
  uz: number;
  edge: CityRoadEdge;
}

/** One road out of a junction, bends included, up to the next junction. */
export interface JunctionLegRoad {
  node: CityRoadNode;
  /** Neighbour it starts towards. */
  to: number;
  /** The junction, or dead end, it leads to. */
  end: number;
  edge: CityRoadEdge;
  ux: number;
  uz: number;
  mouthM: number;
  /** It joins two crossings that work as one: nobody waits on it (`signalPlans.ts`). */
  joins?: boolean;
  /** People cross it at its other end. */
  noWalk?: boolean;
  /** The roads in (`approachKey`) whose traffic drives over its crossing. */
  walkStops?: number[];
  /** Road to the next junction's middle. */
  fullM: number;
  /** Road to the next junction's mouth. */
  lengthM: number;
  /** The piece of it `m` metres out, or null past its end. */
  at(m: number): LegSpot | null;
  /** The stretches of road it is made of, from the junction out. */
  pieces: readonly { edge: CityRoadEdge; from: number; len: number }[];
}

/** Whether a car can wait at the end of this road without standing in the junction behind it. */
export const roomToWait = (road: Readonly<JunctionLegRoad>): boolean => road.lengthM >= road.mouthM + MOUTH_TO_STOP_M + TAIL_M;

export { approachKey };

/** The junction a car driving from `from` to `to` is coming up to; undefined on a graph without the layout (tests). */
export function approachOf(graph: Pick<CityRoadGraph, 'approaches'>, from: number, to: number): Approach | undefined {
  return graph.approaches?.get(approachKey(from, to));
}

const isBend = (n: CityRoadNode): boolean => n.neighbors.length === 2;

/** How far from the middle the road along (ux, uz) is still inside the other roads. */
function mouthM(ux: number, uz: number, halfWidth: number, others: readonly { ux: number; uz: number; halfWidth: number }[]): number {
  let m = 0;
  for (const o of others) {
    const sin = Math.abs(ux * o.uz - uz * o.ux);
    const cos = ux * o.ux + uz * o.uz;
    if (sin < ALONG_SINE) {
      if (cos > 0) m = MOUTH_MAX_M;
      continue;
    }
    m = Math.max(m, (o.halfWidth + halfWidth * cos) / sin);
  }
  return Math.min(m, MOUTH_MAX_M);
}

/** Every road out of every junction (three roads or more). */
export function junctionRoads(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[]): Map<number, JunctionLegRoad[]> {
  const at = new Map<number, { edge: CityRoadEdge; to: number; ux: number; uz: number; len: number; halfWidth: number }[]>();
  const add = (edge: CityRoadEdge, from: number, to: number): void => {
    const len = Math.hypot(nodes[to].x - nodes[from].x, nodes[to].z - nodes[from].z);
    if (len < 0.01) return;
    let list = at.get(from);
    if (!list) at.set(from, (list = []));
    list.push({ edge, to, ux: (nodes[to].x - nodes[from].x) / len, uz: (nodes[to].z - nodes[from].z) / len, len, halfWidth: edge.halfWidth });
  };
  for (const e of edges) {
    add(e, e.a, e.b);
    add(e, e.b, e.a);
  }
  const mouth = (id: number, to: number): number => {
    const legs = at.get(id) ?? [];
    const me = legs.find((l) => l.to === to);
    return me && !isBend(nodes[id]) ? mouthM(me.ux, me.uz, me.halfWidth, legs.filter((l) => l !== me)) : 0;
  };

  const roads = new Map<number, JunctionLegRoad[]>();
  for (const [id, legs] of at) {
    if (nodes[id].neighbors.length < 3) continue;
    roads.set(
      id,
      legs.map((leg) => {
        // Follow the road round its bends to the next junction, or far enough.
        const pieces = [{ ...leg, from: id }];
        let length = leg.len;
        let last = leg;
        let from = id;
        while (isBend(nodes[last.to]) && length < LOOK_THROUGH_M * 2) {
          const on = at.get(last.to)?.find((l) => l.to !== from);
          if (!on || on.to === id) break;
          from = last.to;
          pieces.push({ ...on, from });
          length += on.len;
          last = on;
        }
        return {
          node: nodes[id],
          to: leg.to,
          end: last.to,
          edge: leg.edge,
          ux: leg.ux,
          uz: leg.uz,
          mouthM: mouth(id, leg.to),
          fullM: length,
          lengthM: length - mouth(last.to, from),
          pieces,
          at(m: number): LegSpot | null {
            let left = m;
            for (const p of pieces) {
              if (left <= p.len) return { x: nodes[p.from].x + p.ux * left, z: nodes[p.from].z + p.uz * left, ux: p.ux, uz: p.uz, edge: p.edge };
              left -= p.len;
            }
            return null;
          },
        };
      }),
    );
  }
  setApart(nodes, roads);
  return roads;
}

/** The first `m` metres of a road, stretch by stretch: how much of each. */
export function cutOff(road: Readonly<JunctionLegRoad>, m: number): { edge: CityRoadEdge; from: number; m: number }[] {
  const out: { edge: CityRoadEdge; from: number; m: number }[] = [];
  let left = m;
  for (const { edge, from, len } of road.pieces) {
    if (left <= 0) break;
    out.push({ edge, from, m: Math.min(left, len) });
    left -= len;
  }
  return out;
}

/** The ground a road's crossing takes up, or its stop line, four corners in order. */
function paintedGround(road: Readonly<JunctionLegRoad>, outM: number, wideM: number): { x: number; z: number }[] | null {
  const mid = road.at(road.mouthM + outM);
  if (!mid) return null;
  const [h, w] = [mid.edge.halfWidth, wideM / 2];
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => ({ x: mid.x - mid.uz * h * s + mid.ux * w * t, z: mid.z + mid.ux * h * s + mid.uz * w * t }));
}

/** Whether two outlines without dents lie over each other. */
export function outlinesMeet(p: readonly { x: number; z: number }[], q: readonly { x: number; z: number }[]): boolean {
  return [p, q].every((shape) =>
    shape.every((a, i) => {
      const b = shape[(i + 1) % shape.length];
      const [nx, nz] = [b.z - a.z, a.x - b.x];
      const reach = (r: readonly { x: number; z: number }[]): [number, number] => {
        const along = r.map((o) => o.x * nx + o.z * nz);
        return [Math.min(...along), Math.max(...along)];
      };
      const [[p0, p1], [q0, q1]] = [reach(p), reach(q)];
      return p1 > q0 + 1e-6 && q1 > p0 + 1e-6;
    }),
  );
}

/**
 * Where two roads leave a crossing with lights at a sharp angle, people would
 * cross both on the same ground: the one with more room gets its crossing, and
 * the line cars wait at, further back.
 */
function setApart(nodes: readonly CityRoadNode[], roads: ReadonlyMap<number, JunctionLegRoad[]>): void {
  for (const [id, legs] of roads) {
    if (!isSignalized(nodes[id])) continue;
    for (let i = 0; i < legs.length; i++) {
      for (let j = i + 1; j < legs.length; j++) {
        if (legs[i].ux * legs[j].ux + legs[i].uz * legs[j].uz < 0.5) continue;
        const meet = (): boolean => {
          const [[p, pLine], [q, qLine]] = [legs[i], legs[j]].map((r) => [paintedGround(r, MOUTH_TO_CROSSING_M, CROSSWALK_WIDTH_M), paintedGround(r, MOUTH_TO_BAR_M, 0.6)]);
          const over = (a: typeof p, b: typeof p): boolean => a !== null && b !== null && outlinesMeet(a, b);
          return over(p, q) || over(pLine, q) || over(p, qLine);
        };
        if (!meet()) continue;
        const spare = (r: JunctionLegRoad): number => r.lengthM - r.mouthM;
        const road = spare(legs[i]) >= spare(legs[j]) ? legs[i] : legs[j];
        const before = road.mouthM;
        while (meet() && road.mouthM - before < SET_BACK_MOST_M && roomToWait({ ...road, mouthM: road.mouthM + 1 })) road.mouthM += 1;
        // No room for it: one of the two crossings goes instead (`roadCrosswalks`).
        if (meet()) road.mouthM = before;
        const back = roads.get(road.end)?.find((r) => r !== road && r.end === id && Math.abs(r.fullM - road.fullM) < 0.01);
        if (back) back.lengthM -= road.mouthM - before;
      }
    }
  }
}

/** What each stretch of road leads up to, keyed by `approachKey(from, to)`. */
export function junctionApproaches(nodes: readonly CityRoadNode[], edges: readonly CityRoadEdge[], roads: ReadonlyMap<number, JunctionLegRoad[]>): Map<number, Approach> {
  const out = new Map<number, Approach>();
  const joined = new Map<number, number[]>();
  for (const e of edges) {
    (joined.get(e.a) ?? joined.set(e.a, []).get(e.a)!).push(e.b);
    (joined.get(e.b) ?? joined.set(e.b, []).get(e.b)!).push(e.a);
  }
  for (const legs of roads.values()) {
    for (const leg of legs) {
      const { node } = leg;
      const room = !leg.joins && roomToWait(leg);
      const through = legs.some((o) => o !== leg && o.ux * leg.ux + o.uz * leg.uz < -0.8);
      const approach: Approach = {
        node,
        from: leg.to,
        dirX: -leg.ux,
        dirZ: -leg.uz,
        axis: travelAxis(-leg.ux, -leg.uz, node.axisRad),
        beyondM: 0,
        mouthM: leg.mouthM,
        stopM: room ? leg.mouthM + MOUTH_TO_STOP_M : Infinity,
        givesWay: legs.length === 3 && !through,
      };
      // Every piece of the road back from the junction, round its bends.
      let to = node.id;
      let from = leg.to;
      let beyondM = 0;
      while (beyondM < LOOK_THROUGH_M) {
        out.set(approachKey(from, to), { ...approach, beyondM });
        if (!isBend(nodes[from])) break;
        const back = joined.get(from)?.find((n) => n !== to);
        if (back === undefined || back === node.id) break;
        beyondM += Math.hypot(nodes[from].x - nodes[to].x, nodes[from].z - nodes[to].z);
        to = from;
        from = back;
      }
    }
  }
  return out;
}

/** Where a car stops on a graph without the layout. */
export const DEFAULT_STOP_M = STOP_LINE_M;

import { type Crosswalk, crosswalkGround } from './crosswalks';
import { CROSSWALK_WIDTH_M, cutOff, type JunctionLegRoad, MOUTH_TO_BAR_M, MOUTH_TO_CROSSING_M, outlinesMeet, roomToWait } from './junctions';
import type { CityRoadNode } from './cityBake';
import type { CityRoadEdge } from './roadNetwork';
import { leadsIn } from './signalPlans';
import { isSignalized } from './trafficRules';

/*
 * What is painted on the roads at a junction, as on real streets: the lines
 * along a road end where cars wait, the junction itself is bare, and wherever
 * drivers stop for a light there is a line to stop at.
 */

type Roads = ReadonlyMap<number, JunctionLegRoad[]>;

/** The line cars wait behind, across the lanes that come in. */
export interface StopLine {
  node: CityRoadNode;
  /** The neighbour of the junction the road comes from. */
  from: number;
  a: { x: number; z: number };
  b: { x: number; z: number };
  /** The road's height there: over 0 where a ramp begins. */
  y: number;
}

/** Kept free between the stop line and the curb, and the middle of the road, m. */
const TO_CURB_M = 0.4;
const TO_MIDDLE_M = 0.3;
/** The painted line reaches this far either side of its middle. */
export const STOP_LINE_HALF_M = 0.29;

export function stopLines(nodes: readonly CityRoadNode[], roads: Roads): StopLine[] {
  const out: StopLine[] = [];
  for (const [id, legs] of roads) {
    const node = nodes[id];
    if (!isSignalized(node)) continue;
    for (const road of legs) {
      if (!leadsIn(road) || road.joins || !roomToWait(road)) continue;
      const bar = road.at(road.mouthM + MOUTH_TO_BAR_M);
      if (!bar) continue;
      const [p, q] = [nodes[bar.edge.a], nodes[bar.edge.b]];
      const along = Math.hypot(bar.x - p.x, bar.z - p.z) / (Math.hypot(q.x - p.x, q.z - p.z) || 1);
      const y = (p.y ?? 0) + ((q.y ?? 0) - (p.y ?? 0)) * along;
      // Cars come in on the left of someone looking out from the junction; on a one-way road, all across.
      const w = bar.edge.halfWidth - TO_CURB_M;
      const at = (m: number) => ({ x: bar.x + bar.uz * m, z: bar.z - bar.ux * m });
      out.push({ node, from: road.to, a: at(road.edge.oneWay ? -w : TO_MIDDLE_M), b: at(w), y });
    }
  }
  return out;
}

/** Whether a stop line lies on a crosswalk: cars would wait where people walk. */
export function liesOn({ a, b }: Readonly<StopLine>, walk: Readonly<Crosswalk>): boolean {
  if (Math.hypot(a.x - walk.span.a.x, a.z - walk.span.a.z) > 80) return false;
  const [ux, uz] = [(b.x - a.x) / Math.hypot(b.x - a.x, b.z - a.z), (b.z - a.z) / Math.hypot(b.x - a.x, b.z - a.z)];
  const [nx, nz] = [-uz * STOP_LINE_HALF_M, ux * STOP_LINE_HALF_M];
  return outlinesMeet([{ x: a.x + nx, z: a.z + nz }, { x: b.x + nx, z: b.z + nz }, { x: b.x - nx, z: b.z - nz }, { x: a.x - nx, z: a.z - nz }], crosswalkGround(walk));
}

/** Two legs nearer to straight across from each other than this are one road that runs through (the cosine). */
const THROUGH_COS = -0.8;

/** How far from the junction's middle the lines of this road end, m. */
function linesEndM(road: Readonly<JunctionLegRoad>, legs: readonly JunctionLegRoad[]): number {
  // Where cars stop, or people cross, they end there; else where the other roads begin.
  if (isSignalized(road.node)) return road.mouthM + (road.joins ? MOUTH_TO_CROSSING_M + CROSSWALK_WIDTH_M / 2 : MOUTH_TO_BAR_M + STOP_LINE_HALF_M);
  // Without lights the lines of the road that runs through go on, and only a side road's end.
  const widest = Math.max(...legs.map((l) => l.edge.halfWidth));
  const through = road.edge.halfWidth >= widest && legs.some((o) => o !== road && o.edge.halfWidth >= widest && o.ux * road.ux + o.uz * road.uz < THROUGH_COS);
  return through ? 0 : road.mouthM;
}

/** Of each stretch of road, how many metres at its two ends (`a` first) have no lines. Those not listed are lined all along. */
export function bareEnds(roads: Roads): Map<CityRoadEdge, [number, number]> {
  const out = new Map<CityRoadEdge, [number, number]>();
  for (const legs of roads.values()) {
    for (const road of legs) {
      for (const { edge, from, m } of cutOff(road, linesEndM(road, legs))) {
        const ends = out.get(edge) ?? [0, 0];
        const end = edge.a === from ? 0 : 1;
        ends[end] = Math.max(ends[end], m);
        out.set(edge, ends);
      }
    }
  }
  return out;
}

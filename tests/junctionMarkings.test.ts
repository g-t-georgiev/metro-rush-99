import { describe, expect, test } from 'bun:test';
import { bakeLevel, type SignalHead, SIGNAL_AHEAD_M, SIGNAL_ASIDE, SIGNAL_LAMP_OUT_M } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { CROSSWALK_WIDTH_M, type Crosswalk } from '@metro/sim/game/crosswalks';
import { type JunctionLegRoad, junctionRoads, MOUTH_TO_CROSSING_M, MOUTH_TO_STOP_M, outlinesMeet, roomToWait } from '@metro/sim/game/junctions';
import { crossingGroups, leadsIn } from '@metro/sim/game/signalPlans';
import { approachKey, isSignalized } from '@metro/sim/game/trafficRules';

type Point = { x: number; z: number };
/** A strip from a to b, `halfM` to either side. */
function strip(a: Point, b: Point, halfM: number): Point[] {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const [ux, uz] = [((b.x - a.x) / len) * halfM, ((b.z - a.z) / len) * halfM];
  return [{ x: a.x - uz, z: a.z + ux }, { x: b.x - uz, z: b.z + ux }, { x: b.x + uz, z: b.z - ux }, { x: a.x + uz, z: a.z - ux }];
}
/** The stripes of a crosswalk, without the bit of sidewalk at its ends. */
function zebra({ span: { a, b }, halfWidth }: Crosswalk): Point[] {
  const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const k = halfWidth! / (Math.hypot(b.x - a.x, b.z - a.z) / 2);
  return strip({ x: mid.x + (a.x - mid.x) * k, z: mid.z + (a.z - mid.z) * k }, { x: mid.x + (b.x - mid.x) * k, z: mid.z + (b.z - mid.z) * k }, CROSSWALK_WIDTH_M / 2);
}
const place = (p: Point): string => `(${Math.round(p.x)}, ${Math.round(p.z)})`;

describe.each(['midtown', 'chicago'])('markings and lights at the junctions of %s', (id) => {
  const bake = bakeLevel(getLevel(id), GAME_CONTENT);
  const { nodes, edges = [], crosswalks = [], stopLines = [] } = bake.roadGraph;
  const roads = junctionRoads(nodes, edges);
  crossingGroups(nodes, roads);
  /** Every road whose drivers wait at a light. */
  const waiting = [...roads.values()].flat().filter((r) => isSignalized(r.node) && leadsIn(r) && !r.joins && roomToWait(r));

  test('no lined road runs into a junction with lights or over its crosswalks', () => {
    const wrong: string[] = [];
    for (const r of [...roads.values()].flat()) {
      if (!isSignalized(r.node)) continue;
      // Metres of bare road from the middle of the junction out.
      let bare = 0;
      for (const { edge, from, len } of r.pieces) {
        const ends = bake.bareEnds.get(edge) ?? [0, 0];
        const m = Math.min(len, ends[edge.a === from ? 0 : 1]);
        bare += m;
        if (m < len) break;
      }
      // Past the crosswalk, where there is one.
      const at = r.at(r.mouthM + MOUTH_TO_CROSSING_M);
      const walked = at !== null && crosswalks.some(({ node, span: { a, b } }) => node === r.node && Math.hypot((a.x + b.x) / 2 - at.x, (a.z + b.z) / 2 - at.z) < 0.1);
      if (bare < Math.min(r.mouthM + (walked ? MOUTH_TO_CROSSING_M + CROSSWALK_WIDTH_M / 2 : 0), r.fullM) - 0.01) wrong.push(place(r.node));
    }
    expect(wrong).toEqual([]);
  });

  test('no two crosswalks lie over each other, and no stop line lies on one', () => {
    const stripes = crosswalks.map(zebra);
    const wrong: string[] = [];
    stripes.forEach((s, i) => {
      for (let k = i + 1; k < stripes.length; k++) if (outlinesMeet(s, stripes[k])) wrong.push(`${place(s[0])} twice`);
      for (const { a, b } of stopLines) if (outlinesMeet(s, strip(a, b, 0.29))) wrong.push(`${place(s[0])} line`);
    });
    expect(wrong).toEqual([]);
  });

  test('there is a stop line wherever drivers stop for a light', () => {
    const painted = new Set(stopLines.map((l) => approachKey(l.from, l.node.id)));
    const wrong = waiting.filter((r) => !painted.has(approachKey(r.to, r.node.id)));
    expect(wrong.map((r) => place(r.node))).toEqual([]);
    expect(painted.size).toBe(stopLines.length);
  });

  test('everyone who waits sees a light of their own past the line', () => {
    const sees = (r: JunctionLegRoad, h: SignalHead): boolean => {
      const car = r.at(r.mouthM + MOUTH_TO_STOP_M)!;
      const [dx, dz] = [h.x - car.x, h.z - car.z];
      const ahead = -(dx * car.ux + dz * car.uz);
      const aside = dx * car.uz - dz * car.ux + (h.left ? 1 : -1) * SIGNAL_LAMP_OUT_M - (r.edge.oneWay ? 0 : car.edge.halfWidth / 2);
      return ahead >= SIGNAL_AHEAD_M && Math.abs(aside) <= ahead * SIGNAL_ASIDE && Math.sin(h.yawRad!) * car.ux + Math.cos(h.yawRad!) * car.uz > 0.7;
    };
    const phase = (n: number, from: number): number => nodes[n].signals!.phaseOf[approachKey(from, n)];
    const blind = waiting.filter((r) => !bake.signalHeads.some((h) => h.node === r.node && phase(r.node.id, h.from) === phase(r.node.id, r.to) && sees(r, h)));
    expect(blind.map((r) => `${r.node.id}<${r.to} ${place(r.node)}`)).toEqual([]);
  });

  test('every arm reaches over the road, not away from it', () => {
    const wrong = bake.signalHeads.filter((h) => {
      const r = roads.get(h.node.id)!.find((o) => o.to === h.from)!;
      const right = (h.x - h.node.x) * r.uz - (h.z - h.node.z) * r.ux;
      return right < 0 !== (h.left === true);
    });
    expect(wrong.map(place)).toEqual([]);
  });
});

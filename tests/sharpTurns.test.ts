import { expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { laneFor } from '@metro/sim/game/lanes';
import { trafficWays } from '@metro/sim/game/oneWay';
import { buildEdgeLookup, roadEdgeKey } from '@metro/sim/game/roadNetwork';
import { aimSharpRight, planSharpRight, type SharpTurn } from '@metro/sim/game/sharpTurn';
import { signedTurn } from '@metro/sim/game/trafficRouting';
import { straightRun } from '@metro/sim/game/turnCurve';

const CIRCLE_M = 4.4;
const HALF_CAR_M = 0.95;
const STEP_M = 0.1;
type Point = { x: number; z: number };

/** Drives one turn: how far left of the middle of the road it turns into the car gets, and how far its side goes over the curb inside. */
function drive(turn: SharpTurn, at: Point, lane: number, halfIn: number, halfOut: number): { left: number; cut: number } {
  const { come, go } = turn;
  let [x, z, heading] = [at.x - come.x * 24 - come.z * lane, at.z - come.z * 24 + come.x * lane, Math.atan2(-come.x, -come.z)];
  let [left, cut] = [0, 0];
  for (let driven = 0; driven < 60; driven += STEP_M) {
    const aim = aimSharpRight(turn, { x, z }, 9) ?? (driven < 20 ? { x: x + come.x * 9, z: z + come.z * 9 } : null);
    if (!aim) break;
    const wish = Math.atan2(-(aim.x - x), -(aim.z - z)) - heading;
    heading += Math.max(-STEP_M / CIRCLE_M, Math.min(STEP_M / CIRCLE_M, Math.atan2(Math.sin(wish), Math.cos(wish))));
    x -= Math.sin(heading) * STEP_M;
    z -= Math.cos(heading) * STEP_M;
    const [dx, dz] = [x - at.x, z - at.z];
    const rightIn = dz * come.x - dx * come.z;
    const rightOut = dz * go.x - dx * go.z;
    if (dx * go.x + dz * go.z > halfIn) left = Math.max(left, -rightOut);
    cut = Math.max(cut, Math.min(rightIn - halfIn, rightOut - halfOut) + HALF_CAR_M);
  }
  return { left, cut };
}

for (const city of ['midtown', 'chicago']) {
  test(`${city}: sharp right turns end on the driver's own side and off the curb`, () => {
    const graph = bakeLevel(getLevel(city), GAME_CONTENT).roadGraph;
    const { nodes } = graph;
    const edges = buildEdgeLookup(graph.edges ?? []);
    const wrong: string[] = [];
    let turns = 0;
    for (const at of nodes) {
      if (at.neighbors.length < 3) continue;
      for (const from of at.neighbors) {
        if (!trafficWays(nodes[from]).includes(at.id)) continue;
        for (const to of trafficWays(at)) {
          const angle = signedTurn(nodes[from], at, nodes[to]);
          const [come, go] = [edges.get(roadEdgeKey(from, at.id)), edges.get(roadEdgeKey(at.id, to))];
          if (to === from || angle < 1.75 || angle > 2.6 || !come || !go) continue;
          const [lane, laneOut] = [laneFor(come, 0, 4.8), laneFor(go, 0, 4.8)];
          const turn = planSharpRight(
            nodes[from], at, nodes[to],
            { lane, halfWidth: come.halfWidth, runM: straightRun(nodes, at, nodes[from]) },
            { lane: laneOut, halfWidth: go.halfWidth, runM: straightRun(nodes, at, nodes[to]) },
            { halfWidth: HALF_CAR_M, circleM: CIRCLE_M },
          );
          if (!turn) continue;
          turns++;
          const { left, cut } = drive(turn, at, lane, come.halfWidth, go.halfWidth);
          if ((!go.oneWay && left > 1) || cut > 0.45) wrong.push(`${from}>${at.id}>${to} left ${left.toFixed(1)} cut ${cut.toFixed(1)}`);
        }
      }
    }
    expect(turns).toBeGreaterThan(50);
    expect(wrong).toEqual([]);
  }, 30_000);
}

import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { junctionRoads } from '@metro/sim/game/junctions';
import { distanceToEdge, edgesNear } from '@metro/sim/game/roadNetwork';
import { followSpeedLimit, isSignalized, peopleSpeedLimit, signalSpeedLimit } from '@metro/sim/game/trafficRules';

/** A car's nose is this far ahead of its middle. */
const NOSE_M = 2.4;

describe.each(['midtown', 'chicago'])('junctions of %s', (id) => {
  const bake = bakeLevel(getLevel(id), GAME_CONTENT);
  const { nodes, edges = [], crosswalks = [] } = bake.roadGraph;
  const roads = junctionRoads(nodes, edges);

  test('every light drivers stop for can be seen from their road', () => {
    const seen = new Set(bake.signalHeads.map((h) => `${h.node.id}:${h.node.signals!.phaseOf[h.from * 1_000_003 + h.node.id]}`));
    const unseen: string[] = [];
    let waysIn = 0;
    for (const node of nodes) {
      if (!isSignalized(node)) continue;
      for (const road of roads.get(node.id) ?? []) {
        const approach = bake.roadGraph.approaches!.get(road.to * 1_000_003 + node.id)!;
        if ((road.edge.oneWay && road.edge.a === node.id) || approach.stopM === Infinity) continue;
        waysIn++;
        if (!seen.has(`${node.id}:${node.signals!.phaseOf[road.to * 1_000_003 + node.id]}`)) unseen.push(`(${Math.round(node.x)}, ${Math.round(node.z)})`);
      }
    }
    expect(waysIn).toBeGreaterThan(500);
    expect(unseen).toEqual([]);
  });

  test('every road drivers wait on has a light facing them, and no light faces a road that traffic only leaves by', () => {
    const facing = Math.cos((40 * Math.PI) / 180);
    const unlit: string[] = [];
    const away: string[] = [];
    let lights = 0;
    for (const node of nodes) {
      if (!isSignalized(node)) continue;
      const heads = bake.signalHeads.filter((h) => h.node === node);
      const waysIn = (roads.get(node.id) ?? []).filter((r) => !(r.edge.oneWay && r.edge.a === node.id));
      const faces = (h: (typeof heads)[number], r: (typeof waysIn)[number]) => Math.sin(h.yawRad!) * r.ux + Math.cos(h.yawRad!) * r.uz > facing;
      const at = `(${Math.round(node.x)}, ${Math.round(node.z)})`;
      lights += heads.length;
      for (const h of heads) if (!waysIn.some((r) => faces(h, r))) away.push(at);
      for (const r of waysIn) if (bake.roadGraph.approaches!.get(r.to * 1_000_003 + node.id)!.stopM < Infinity && !heads.some((h) => faces(h, r))) unlit.push(at);
    }
    expect(lights).toBeGreaterThan(900);
    expect(away).toEqual([]);
    expect(unlit).toEqual([]);
  });

  test('crossings are as wide as their road and lie in no other road', () => {
    expect(crosswalks.length).toBeGreaterThan(500);
    const wrong: string[] = [];
    for (const { node, span, halfWidth } of crosswalks) {
      const width = Math.hypot(span.b.x - span.a.x, span.b.z - span.a.z);
      const x = (span.a.x + span.b.x) / 2;
      const z = (span.a.z + span.b.z) / 2;
      const over = edgesNear(nodes, edges, x, z).filter((e) => distanceToEdge(nodes, e, x, z) < e.halfWidth);
      if (Math.abs(width - (halfWidth! * 2 + 5)) > 0.01 || !over.some((e) => e.halfWidth === halfWidth)) wrong.push(`(${Math.round(node.x)}, ${Math.round(node.z)})`);
    }
    expect(wrong).toEqual([]);
  });

  test('cars stop behind the line, the line is before the crossing, and it lies on the road', () => {
    const wrong: string[] = [];
    let bars = 0;
    for (const { node, span, stopBar } of crosswalks) {
      if (!stopBar) continue;
      bars++;
      const mid = (p: { a: { x: number; z: number }; b: { x: number; z: number } }) => ({ x: (p.a.x + p.b.x) / 2, z: (p.a.z + p.b.z) / 2 });
      const bar = mid(stopBar);
      const walk = mid(span);
      const road = (roads.get(node.id) ?? []).find((r) => {
        const at = r.at(r.mouthM + 3.5);
        return at !== null && Math.hypot(at.x - walk.x, at.z - walk.z) < 0.01;
      })!;
      const approach = bake.roadGraph.approaches!.get(road.to * 1_000_003 + node.id)!;
      const line = road.at(road.mouthM + 6.7)!;
      const across = Math.abs((bar.x - line.x) * line.ux + (bar.z - line.z) * line.uz);
      const onRoad = [stopBar.a, stopBar.b].every((p) => edgesNear(nodes, edges, p.x, p.z).some((e) => distanceToEdge(nodes, e, p.x, p.z) <= e.halfWidth));
      if (across > 0.01 || !onRoad || (approach.stopM !== Infinity && approach.stopM - NOSE_M < road.mouthM + 3.5 + 1.5)) wrong.push(`(${Math.round(node.x)}, ${Math.round(node.z)})`);
    }
    expect(bars).toBeGreaterThan(400);
    expect(wrong).toEqual([]);
  });

  test('no stop line where cars only leave', () => {
    const leaving = crosswalks.filter(({ node, span, stopBar }) => {
      if (!stopBar) return false;
      const x = (span.a.x + span.b.x) / 2;
      const z = (span.a.z + span.b.z) / 2;
      return (roads.get(node.id) ?? []).some((r) => r.edge.oneWay && r.edge.a === node.id && distanceToEdge(nodes, r.edge, x, z) < 0.01);
    });
    expect(leaving).toHaveLength(0);
  });
});

test('a car with no room to wait clears the junction instead of stopping in it', () => {
  expect(signalSpeedLimit('red', 5, 14, Infinity)).toBe(14);
  expect(signalSpeedLimit('red', 12, 14, 12)).toBeLessThan(1);
});

test('a driver stops behind the tail of a car standing in its turn', () => {
  // Driving north (-z); a van has turned right and waits, its middle out of the lane and its tail still in it.
  const self = { x: 0, z: 0, headingRad: 0, halfLength: 2.2 };
  const van = { x: 4.5, z: -8, headingRad: -Math.PI / 3, speedMs: 0, halfLength: 3.5 };
  expect(followSpeedLimit(self, [van], 14)).toBeLessThan(6);
  expect(followSpeedLimit(self, [{ ...van, z: -5 }], 14)).toBe(0);
  expect(followSpeedLimit(self, [{ ...van, x: 9 }], 14)).toBe(14);
});

test('a car does not set off with someone at its nose, whichever way it is about to turn', () => {
  const self = { x: 0, z: 0, headingRad: 0 };
  const via = { x: 8, z: -4 };
  const at = (x: number, z: number) => peopleSpeedLimit(self, via, 1, 0, [{ x, z, vx: 0, vz: 0 }], 14, 1.2, 4.3);
  expect(at(-1, -4.5)).toBe(0);
  expect(at(-4, -4.5)).toBe(14);
});

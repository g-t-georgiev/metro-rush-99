import { looksOf } from '@metro/sim/game/cityBake';
import { describe, expect, test } from 'bun:test';
import { insideRibbon } from '@metro/sim/game/deckRibbon';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, resolveAgentStaticCollision, StaticBoxCollider } from '@metro/sim/engine/physics';
import type { Level } from '@metro/content';
import { bakeLevel } from '@metro/sim/game/cityBake';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { drivingRules } from '@metro/sim/game/content/drivingRules';
import { wrongWayCost } from '@metro/sim/game/drivingRules';
import { findRoadPath } from '@metro/sim/game/roadRoute';
import { deckHeightAt } from '@metro/sim/game/roadDecks';
import { distanceToEdge, edgeHeightAt, nodeY } from '@metro/sim/game/roadNetwork';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { LAMP_HEIGHT_M, placeStreetLamps } from '../src/game/streetLights';

/** Two rails along z, `gap` metres apart about x = 0. */
const rails = (gap: number): StaticBoxCollider[] => [
  { kind: 'box', min: { x: -gap / 2 - 0.5, y: 0, z: -40 }, max: { x: -gap / 2, y: 2, z: 40 } },
  { kind: 'box', min: { x: gap / 2, y: 0, z: -40 }, max: { x: gap / 2 + 0.5, y: 2, z: 40 } },
];

const truck = (x: number, headingRad = 0): AgentPhysicsBody => ({
  position: vec3.create(x, 0.7, 0),
  velocity: vec3.create(0, 0, -8),
  mass: 9000,
  radius: (4.32 + 1.23) * 0.52,
  halfWidth: 1.23,
  halfLength: 4.32,
  stunTimer: 0,
  headingRad,
});

describe('single spots where cars got stuck, dropped or clipped things', () => {
  test('a truck fits between the rails of a one-lane ramp', () => {
    const b = truck(0);
    expect(resolveAgentStaticCollision(b, rails(5.1))).toBe(false);
    expect(b.position.x).toBe(0);
    expect(b.velocity.z).toBe(-8);
  });

  test('a truck is still kept out of a wall, nose included', () => {
    const beside = truck(1.5);
    expect(resolveAgentStaticCollision(beside, rails(5.1))).toBe(true);
    expect(beside.position.x).toBeLessThan(1);
    // Across the road, the nose is what meets the rail.
    const across = truck(0, -Math.PI / 2);
    across.position.x = 1;
    expect(resolveAgentStaticCollision(across, rails(7))).toBe(true);
    expect(across.position.x).toBeLessThan(1);
  });

  test('a rival goes round by the legal way instead of turning from one ramp down the next', () => {
    const { roadGraph } = bakeLevel(getLevel('chicago') as Level, GAME_CONTENT);
    const { nodes } = roadGraph;
    // Up the ramp to the bridge at (-480, 807), where a second one-way ramp comes up beside it.
    const near = (x: number, z: number): number => nodes.reduce((best, n) => (Math.hypot(n.x - x, n.z - z) < Math.hypot(nodes[best].x - x, nodes[best].z - z) ? n.id : best), 0);
    const [up, top, down, goal] = [near(-416, 800), near(-480, 807), near(-415, 808), near(-434, 541)];
    const direct = findRoadPath(roadGraph, up, goal);
    expect(direct.filter((id) => id === up || id === top || id === down)).toEqual([up, top, down]);
    const legal = findRoadPath(roadGraph, up, goal, wrongWayCost(drivingRules('racer')));
    expect(legal.at(-1)).toBe(goal);
    expect(legal).not.toContain(down);
  });

  test('a road that slopes down from a level one is down from its first metre', () => {
    const node = (id: number, x: number, y: number, neighbors: number[]): CityRoadNode => ({ id, x, z: 0, y, neighbors }) as unknown as CityRoadNode;
    const nodes = [node(0, -60, 7, [1]), node(1, 0, 7, [0, 2]), node(2, 60, 1, [1])];
    const decks = [
      { a: 0, b: 1, halfWidth: 10 },
      { a: 1, b: 2, halfWidth: 10 },
    ] as CityRoadEdge[];
    expect(deckHeightAt(nodes, decks, -5, 0, 7)).toBeCloseTo(7);
    expect(deckHeightAt(nodes, decks, 8, 0, 7)).toBeCloseTo(6.2);
  });

  for (const id of ['midtown', 'chicago']) {
    test(`${id}: no street lamp stands in a road or goes up through one`, () => {
      const bake = bakeLevel(getLevel(id) as Level, GAME_CONTENT);
      const { nodes, edges = [] } = bake.roadGraph;
      const inRoad = placeStreetLamps(bake, createCitySim(bake)).filter((l) =>
        edges.some((e) => {
          const [a, b] = [nodes[e.a], nodes[e.b]];
          const reach = e.halfWidth;
          if (l.x < Math.min(a.x, b.x) - reach || l.x > Math.max(a.x, b.x) + reach || l.z < Math.min(a.z, b.z) - reach || l.z > Math.max(a.z, b.z) + reach) return false;
          if (Math.max(nodeY(a), nodeY(b)) < l.y - 1 || distanceToEdge(nodes, e, l.x, l.z) > e.halfWidth - 0.05) return false;
          const ribbon = looksOf(bake).deckRibbons.get(e);
          if (ribbon && !insideRibbon(ribbon, l.x, l.z)) return false;
          const y = edgeHeightAt(nodes, e, l.x, l.z);
          return y > l.y - 1 && y < l.y + LAMP_HEIGHT_M;
        }),
      );
      expect(inRoad.map((l) => [Math.round(l.x), Math.round(l.z)])).toEqual([]);
    }, 30_000);
  }
});

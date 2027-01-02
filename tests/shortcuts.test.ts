import { describe, expect, test } from 'bun:test';
import type { Level } from '@metro/content';
import { bakeLevel, type CityRoadGraph, type CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { shortcutFaults } from '@metro/sim/game/shortcutFaults';
import { layShortcuts, onShortcut, type Shortcut, type ShortcutPoint } from '@metro/sim/game/shortcuts';
import { MIDTOWN_LEVEL } from './midtown';

/** Three sides of a square 200 m wide: from (0, 0) north, east and south again. */
const square = (): CityRoadGraph => ({
  nodes: [
    { id: 0, x: 0, z: 0, neighbors: [1], trafficOut: [1] },
    { id: 1, x: 0, z: -200, neighbors: [0, 2], trafficOut: [2] },
    { id: 2, x: 200, z: -200, neighbors: [1, 3], trafficOut: [1, 3] },
    { id: 3, x: 200, z: 0, neighbors: [2], trafficOut: [2] },
  ] as CityRoadNode[],
  edges: [[0, 1], [1, 2], [2, 3]].map(([a, b]) => ({ a, b, halfWidth: 8 })) as CityRoadEdge[],
});
const laid = (graph: CityRoadGraph, ...points: ShortcutPoint[]): Shortcut[] => layShortcuts(graph, [{ points }]).filter((s) => s !== null);
const ACROSS = [{ x: 7, z: -50 }, { x: 100, z: -80 }, { x: 193, z: -50 }];

describe('a way across open ground', () => {
  test('runs in a curve from the middle of one road to that of the other', () => {
    const [{ points, ends }] = laid(square(), ...ACROSS);
    expect(points[0]).toMatchObject({ x: 0, z: -50 });
    expect(points[points.length - 1]).toMatchObject({ x: 200, z: -50 });
    expect(points.some((p) => p.x === 100 && p.z === -80)).toBe(true);
    expect(ends).toMatchObject([{ a: 0, b: 1, t: 0.25 }, { a: 2, b: 3, t: 0.75 }]);
  });

  test('is none with an end off the roads, or on a raised one', () => {
    expect(laid(square(), { x: 40, z: -50 }, { x: 193, z: -50 })).toEqual([]);
    const raised = square();
    raised.nodes[3].y = 6;
    raised.nodes[2].y = 6;
    expect(laid(raised, ...ACROSS)).toEqual([]);
  });

  test('covers the ground it is wide, and no more', () => {
    const ways = laid(square(), { x: 7, z: -50, widthM: 10 }, { x: 193, z: -50, widthM: 10 });
    expect(onShortcut(ways, 100, -54.5)).toBe(true);
    expect(onShortcut(ways, 100, -55.5)).toBe(false);
    expect(onShortcut(ways, 100, -55.5, 1)).toBe(true);
  });
});

describe('in a level', () => {
  const avenues = MIDTOWN_LEVEL.roads.grid!.avenuesX;
  const [west, east] = avenues;
  const street = (MIDTOWN_LEVEL.roads.grid!.streetsZ[0] + MIDTOWN_LEVEL.roads.grid!.streetsZ[1]) / 2;
  const points: ShortcutPoint[] = [{ x: west, z: street }, { x: east, z: street }];
  const withOne = (level: Level): Level => ({ ...level, roads: { ...level.roads, shortcuts: [{ points: points.map((p) => ({ y: 0, widthM: 7, ...p })) }] } });

  test('it changes no road, wall or light', () => {
    const [plain, other] = [bakeLevel(MIDTOWN_LEVEL, GAME_CONTENT), bakeLevel(withOne(MIDTOWN_LEVEL), GAME_CONTENT)];
    expect(plain.shortcuts).toEqual([]);
    expect(other.shortcuts).toHaveLength(1);
    expect(other.roadGraph).toEqual(plain.roadGraph);
    expect(other.walls.list()).toEqual(plain.walls.list());
    expect(other.signalHeads).toEqual(plain.signalHeads);
    expect(other.props).toEqual(plain.props);
  });

  test('what keeps cars off it is told with the place', () => {
    const bake = bakeLevel(MIDTOWN_LEVEL, GAME_CONTENT);
    expect(shortcutFaults(bake, [{ points }, { points: [points[0], { x: west + 30, z: street }] }])).toEqual([
      expect.stringMatching(/^something solid is in the way near \(-?\d+, -?\d+\)$/),
      'both ends have to be on a road at ground level',
    ]);
  });
});

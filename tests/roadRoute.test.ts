import { describe, expect, test } from 'bun:test';
import type { CityRoadGraph } from '../src/game/cityBuilder';
import { bakeMidtown, MIDTOWN_AVENUES_X, MIDTOWN_STREETS_Z, midtownRoadNodes } from './midtown';
import { CITY_MISSIONS } from '../src/game/missions';
import { findRoadPath, nearestRoadNode, planRoadRoute } from '../src/game/roadRoute';

/** A cols x rows grid of intersections 100 m apart, with optional missing links. */
function grid(cols: number, rows: number, cut: Array<[number, number]> = []): CityRoadGraph {
  const cutSet = new Set(cut.flatMap(([a, b]) => [`${a}-${b}`, `${b}-${a}`]));
  const nodes = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = r * cols + c;
      const neighbors = [];
      if (c > 0) neighbors.push(id - 1);
      if (c < cols - 1) neighbors.push(id + 1);
      if (r > 0) neighbors.push(id - cols);
      if (r < rows - 1) neighbors.push(id + cols);
      nodes.push({ id, x: c * 100, z: r * 100, neighbors: neighbors.filter((n) => !cutSet.has(`${id}-${n}`)) });
    }
  }
  return { nodes, loopWaypoints: [] };
}

describe('road routes (bug 3)', () => {
  test('nearest node', () => {
    expect(nearestRoadNode(grid(3, 3), 190, 110)).toBe(5);
    expect(nearestRoadNode({ nodes: [], loopWaypoints: [] }, 0, 0)).toBe(-1);
  });

  test('every step of a path follows a road link', () => {
    const g = grid(4, 4);
    const path = findRoadPath(g, 0, 15);
    expect(path[0]).toBe(0);
    expect(path[path.length - 1]).toBe(15);
    expect(path.length).toBe(7); // 6 blocks, Manhattan distance
    for (let i = 1; i < path.length; i++) expect(g.nodes[path[i - 1]].neighbors).toContain(path[i]);
  });

  test('a path detours around a missing link (like the river gap)', () => {
    // Cut every link between column 0 and column 1 except on the bottom row.
    const g = grid(3, 3, [[0, 1], [3, 4]]);
    const path = findRoadPath(g, 0, 1);
    expect(path).toEqual([0, 3, 6, 7, 4, 1]);
  });

  test('disconnected nodes give no path', () => {
    const g = grid(2, 1, [[0, 1]]);
    expect(findRoadPath(g, 0, 1)).toEqual([]);
  });

  test('a route turns corners instead of cutting across a block', () => {
    const route = planRoadRoute(grid(3, 3), 0, 0, 200, 200);
    expect(route[route.length - 1]).toEqual({ x: 200, z: 200 });
    // Each leg runs along one axis: no diagonal through the buildings.
    let prev = { x: 0, z: 0 };
    for (const p of route) {
      expect(p.x === prev.x || p.z === prev.z).toBe(true);
      prev = p;
    }
  });

  test('a car partway down a street does not double back to the corner behind it', () => {
    // At x=40 the nearest corner is (0,0), but (100,0) is the way forward.
    const route = planRoadRoute(grid(3, 1), 40, 0, 200, 0);
    expect(route[0]).toEqual({ x: 100, z: 0 });
  });

  test('a target between two corners ends the route at the target', () => {
    // Nearest corner to the target is (200,0), past it: the route stops at x=160.
    const route = planRoadRoute(grid(3, 1), 0, 0, 160, 0);
    expect(route).toEqual([{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 160, z: 0 }]);
  });
});

describe('Midtown rival routes', () => {
  const graph: CityRoadGraph = {
    nodes: midtownRoadNodes(),
    loopWaypoints: [],
  };
  const RIVER_X = (MIDTOWN_AVENUES_X[4] + MIDTOWN_AVENUES_X[5]) / 2;
  const BRIDGE_Z = [MIDTOWN_STREETS_Z[1], MIDTOWN_STREETS_Z[3]];

  test.each(CITY_MISSIONS.filter((m) => m.hasRivals).map((m) => [m.id, m] as const))(
    '%s: every leg runs along roads and crosses the river only on a bridge',
    (_id, mission) => {
      let from = { x: mission.spawn.x, z: mission.spawn.z };
      for (const cp of mission.checkpoints) {
        const route = planRoadRoute(graph, from.x, from.z, cp.x, cp.z);
        expect(route[route.length - 1]).toEqual({ x: cp.x, z: cp.z });
        let prev = from;
        for (const p of route) {
          const crossesRiver = (prev.x - RIVER_X) * (p.x - RIVER_X) < 0;
          if (crossesRiver) expect(BRIDGE_Z).toContain(p.z);
          prev = p;
        }
        from = { x: cp.x, z: cp.z };
      }
    },
  );
});

describe('Central Park fountain', () => {
  test('sits clear of every street, so no road or mission start runs into it', () => {
    const roadHalfWidth = 10;
    const { x, z, size } = bakeMidtown().pieces.find((p) => p.builder === 'fountain')!;
    const halfSize = size[0] / 2;
    for (const ax of MIDTOWN_AVENUES_X) expect(Math.abs(x - ax)).toBeGreaterThan(roadHalfWidth + halfSize);
    for (const sz of MIDTOWN_STREETS_Z) expect(Math.abs(z - sz)).toBeGreaterThan(roadHalfWidth + halfSize);
  });
});

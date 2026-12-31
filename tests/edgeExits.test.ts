import { describe, expect, test } from 'bun:test';
import { KinematicBodyComponent, ParkedCarComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { wallRuns } from '../src/game/cityBuilder';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { EDGE_EXIT_MARGIN_M, findEdgeExits, reentryExit } from '@metro/sim/game/edgeExits';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { Simulation } from '@metro/sim/sim/Simulation';

const node = (id: number, x: number, z: number, neighbors: number[], y?: number): CityRoadNode => ({ id, x, z, neighbors, ...(y !== undefined ? { y } : {}) });

describe('roads out of town', () => {
  test('a ground dead end near the edge pointing out is an exit; inward, raised or inland ones are not', () => {
    const nodes = [
      node(0, 0, 0, [1, 2, 3, 4]),
      node(1, 0, -390, [0]), // north, pointing out
      node(2, 300, 0, [0]), // inland
      node(3, 392, 0, [0], 8), // raised
      node(4, -395, 10, [0]), // west, slanted
    ];
    const edges = [1, 2, 3, 4].map((b) => ({ a: 0, b, halfWidth: 6, path: true }));
    const exits = findEdgeExits(nodes, edges, 400);
    expect(exits.map((e) => [e.node, e.side])).toEqual([
      [1, 'north'],
      [4, 'west'],
    ]);
    expect(exits[0].edgeZ).toBe(-400);
    expect(exits[0].dirZ).toBe(-1);
    expect(exits[1].edgeX).toBe(-400);
    expect(EDGE_EXIT_MARGIN_M).toBe(20);
  });

  test('a car comes back in only where the player is far away, never where it left', () => {
    const exits = findEdgeExits(
      [node(0, 0, 0, [1, 2, 3]), node(1, 0, -390, [0]), node(2, 0, 390, [0]), node(3, 390, 0, [0])],
      [1, 2, 3].map((b) => ({ a: 0, b, halfWidth: 6, path: true })),
      400,
    );
    for (let seed = 0; seed < 6; seed++) {
      const back = reentryExit(exits, 1, 0, 380, 160, seed)!;
      expect(back.node).toBe(3);
    }
    expect(reentryExit(exits, 1, 390, 390, 1000, 0)).toBeNull();
  });

  test('the perimeter wall leaves a gap at each road out of town', () => {
    expect(wallRuns(-10, 10, [[-2, 2], [1, 4], [8, 12]])).toEqual([
      [-10, -2],
      [4, 8],
    ]);
  });

  test('Midtown has roads out on every side, and its traffic drives out and back in unseen', () => {
    const level = getLevel('midtown');
    const bake = bakeLevel(level, GAME_CONTENT);
    expect(new Set(bake.edgeExits.map((e) => e.side))).toEqual(new Set(['north', 'south', 'east', 'west']));

    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const ids = sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent).filter((id) => !sim.ecs.hasComponent(id, ParkedCarComponent));
    // The edge is minutes away from where traffic starts, so each car starts on its own road out, heading out.
    const nodes = bake.roadGraph.nodes;
    const waysOut = bake.edgeExits.filter((e) => {
      const from = nodes[e.inner];
      return (from.trafficOut ?? from.neighbors).includes(e.node) && Math.hypot(e.x - from.x, e.z - from.z) > 12;
    });
    expect(waysOut.length).toBeGreaterThan(20);
    waysOut.slice(0, ids.length).forEach((e, i) => {
      const from = nodes[e.inner];
      const { body } = sim.ecs.requireComponent(ids[i], KinematicBodyComponent);
      Object.assign(body.position, { x: from.x, y: (from.y ?? 0) + 0.65, z: from.z });
      body.headingRad = Math.atan2(-e.dirX, -e.dirZ);
      Object.assign(sim.ecs.requireComponent(ids[i], RouteFollowerComponent), { currentNodeId: e.inner, targetNodeId: e.node, nextNodeId: -1, prevNodeId: -1 });
    });
    const last = new Map(ids.map((id) => [id, { ...sim.ecs.requireComponent(id, KinematicBodyComponent).body.position }]));
    const lostSec = new Map(ids.map((id) => [id, 0]));
    const p = sim.vehicle.position;
    let reentries = 0;
    for (let i = 0; i < 60 * 90; i++) {
      sim.step(1 / 60);
      for (const id of ids) {
        const now = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
        const was = last.get(id)!;
        if (Math.hypot(now.x - was.x, now.z - was.z) > 40) {
          reentries++;
          // Out of the player's sight, at a road out of town, but for one that lost its way and is put back on a street.
          expect(Math.hypot(now.x - p.x, now.z - p.z)).toBeGreaterThan(150);
          if (lostSec.get(id)! < 9.9) expect(Math.max(Math.abs(now.x), Math.abs(now.z))).toBeGreaterThan(bake.halfExtent - 40);
        }
        last.set(id, { ...now });
        lostSec.set(id, sim.ecs.requireComponent(id, TrafficBrainComponent).lostSec);
      }
    }
    expect(reentries).toBeGreaterThan(0);
  }, 60000);
});

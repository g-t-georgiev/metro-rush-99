import { describe, expect, test } from 'bun:test';
import { KinematicBodyComponent, ParkedCarComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { raycastWorld } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { CitySim, createCitySim } from '@metro/sim/game/citySim';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { DECK_OPEN_FROM_M } from '@metro/sim/game/deckWalls';
import { distanceToEdge, edgesNear } from '@metro/sim/game/roadNetwork';
import { wallRuns } from '../src/game/cityBuilder';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { EDGE_EXIT_MARGIN_M, type ElevatedEdgeExit, exitHeightAt, findEdgeExits, reentryExit, sideReachM } from '@metro/sim/game/edgeExits';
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

describe('low raised roads out of town', () => {
  const cities = ['midtown', 'chicago'].map((id) => ({ id, city: createCitySim(bakeLevel(getLevel(id), GAME_CONTENT)) }));
  const low = (city: CitySim) => city.bake.elevatedEdgeExits.filter((e) => e.y < DECK_OPEN_FROM_M);

  test('nobody gets in below the last piece before the map edge, from either side', () => {
    for (const { id, city } of cities) {
      const { bake, halfExtent } = city;
      const { nodes, edges } = bake.roadGraph;
      const open: string[] = [];
      let looked = 0;
      const look = (e: ElevatedEdgeExit, side: -1 | 1): void => {
        const [outX, outZ] = [-e.dirZ * side, e.dirX * side];
        const lengthM = Math.hypot(e.edgeX - e.x, e.edgeZ - e.z) + sideReachM(e, side);
        for (let s = 0.5; s < lengthM - 0.5; s += 0.5) {
          const [x, z] = [e.x + e.dirX * s, e.z + e.dirZ * s];
          const from = { x: x + outX * (e.halfWidth + 1), y: 0.3, z: z + outZ * (e.halfWidth + 1) };
          if (Math.max(Math.abs(from.x), Math.abs(from.z)) > halfExtent) continue;
          // A street that runs there stays open, and beside another low road there is no way in.
          if (edgesNear(nodes, edges ?? [], from.x, from.z).some((r) => distanceToEdge(nodes, r, from.x, from.z) < r.halfWidth + 1)) continue;
          if (low(city).some((o) => o !== e && Math.abs((from.z - o.z) * o.dirX - (from.x - o.x) * o.dirZ) < o.halfWidth + 1)) continue;
          looked++;
          const hit = raycastWorld(from, { x: -outX, y: 0, z: -outZ }, 1.3, city.spatialGrid.near(x, z, e.halfWidth + 4, []));
          if (!hit) open.push(`${id} ${e.edgeX.toFixed(0)}/${e.edgeZ.toFixed(0)} side ${side} at ${s} m`);
        }
      };
      for (const e of low(city)) for (const side of [-1, 1] as const) look(e, side);
      expect(open).toEqual([]);
      expect(looked).toBeGreaterThan(40);
    }
  });

  test('they are down on the ground before they come to another way out', () => {
    for (const { id, city } of cities) {
      const { edgeExits } = city.bake;
      const over: string[] = [];
      for (const e of low(city)) {
        expect(exitHeightAt(e, STREET_RULES.exits.raisedOutM)).toBe(0);
        for (const g of edgeExits) {
          for (let out = 0; out < 200; out += 0.5) {
            if (exitHeightAt(e, out) <= 0.35) break;
            const meets = [-1, 0, 1].some((k) => {
              const x = e.edgeX + e.dirX * out - e.dirZ * e.halfWidth * k - g.edgeX;
              const z = e.edgeZ + e.dirZ * out + e.dirX * e.halfWidth * k - g.edgeZ;
              return x * g.dirX + z * g.dirZ > 0 && Math.abs(x * g.dirZ - z * g.dirX) < g.halfWidth;
            });
            if (meets) {
              over.push(`${id} ${e.edgeX.toFixed(0)}/${e.edgeZ.toFixed(0)} over ${g.edgeX.toFixed(0)}/${g.edgeZ.toFixed(0)}, ${out} m out`);
              break;
            }
          }
        }
      }
      expect(over).toEqual([]);
    }
  });

  test('one with room below stays up', () => {
    const high = cities.flatMap(({ city }) => city.bake.elevatedEdgeExits.filter((e) => e.y >= DECK_OPEN_FROM_M));
    expect(high.length).toBeGreaterThan(0);
    for (const e of high) expect(exitHeightAt(e, 190)).toBe(e.y);
  });
});

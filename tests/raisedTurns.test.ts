import { describe, expect, test } from 'bun:test';
import type { StaticCollider } from '@metro/sim/engine/physics';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { trafficProfile } from '@metro/sim/game/content/trafficProfiles';
import { trafficWays } from '@metro/sim/game/oneWay';
import { RailSweep, type SweptCar } from '@metro/sim/game/railSweep';
import { straightRun, turnCurveAim } from '@metro/sim/game/turnCurve';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';

type Nodes = CityRoadGraph['nodes'];

/** A raised crossing at 0,0: roads of 12 m pieces that run 60 m north, south, east and west. */
function crossing(): Nodes {
  const nodes = [{ id: 0, x: 0, z: 0, y: 6, neighbors: [] as number[] }];
  for (const [dx, dz] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
    for (let k = 1; k <= 5; k++) {
      const id = nodes.length;
      const before = k === 1 ? 0 : id - 1;
      nodes.push({ id, x: dx * 12 * k, z: dz * 12 * k, y: 6, neighbors: [before] });
      nodes[before].neighbors.push(id);
    }
  }
  return nodes as unknown as Nodes;
}
/** The first node of the road from the south, and of the ones to the right (east) and to the left (west). */
const [SOUTH, EAST, WEST] = [1, 6, 16];

function driver(id: string, halfWidth: number, lane: number): SweptCar {
  const spec = findVehicleSpec(id)!;
  const { swingM } = trafficProfile(spec.trafficProfile).turning;
  const circleM = Math.max(4, spec.halfLength * 2);
  return { roadTo: () => ({ lane, halfWidth }), halfRoad: halfWidth, carrot: 8, halfWidth: spec.halfWidth, halfLength: spec.halfLength, swingM, radiusM: swingM > 0 ? circleM : 0, circleM };
}

/** Rails along all four roads, and none across them. */
function rails(halfWidth: number): { queryRadius: () => StaticCollider[] } {
  const boxes: StaticCollider[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const [near, far, thick] = [halfWidth, 60, 0.3];
      const box = (x0: number, x1: number, z0: number, z1: number) =>
        boxes.push({ kind: 'box', min: { x: Math.min(sx * x0, sx * x1), y: 5.5, z: Math.min(sz * z0, sz * z1) }, max: { x: Math.max(sx * x0, sx * x1), y: 7.5, z: Math.max(sz * z0, sz * z1) } } as unknown as StaticCollider);
      box(near, near + thick, near, far);
      box(near, far, near, near + thick);
    }
  }
  return { queryRadius: () => boxes };
}

describe('turns on raised roads', () => {
  test('a road drawn in short pieces counts as one, up to a bend', () => {
    const nodes = crossing();
    expect(straightRun(nodes, nodes[0], nodes[EAST])).toBeGreaterThanOrEqual(42);
    nodes[EAST + 1].z = 8;
    expect(straightRun(nodes, nodes[0], nodes[EAST])).toBe(12);
  });

  test('a bus begins its turn at the start of the last short piece of its road, and never swings out before it', () => {
    const nodes = crossing();
    const bus = driver('traffic_bus_green', 6, 3);
    // From 11 m before the junction on it heads for the curve, at first in its lane (3 m right) and then toward the corner.
    let before = 3;
    for (const along of [1, 2, 4, 6, 8]) {
      const aim = turnCurveAim(nodes, { prevNodeId: SOUTH + 1, nextNodeId: EAST }, nodes[SOUTH], nodes[0], along, bus);
      expect(aim).not.toBeNull();
      expect(aim!.x).toBeGreaterThan(before);
      before = aim!.x;
    }
    expect(before).toBeGreaterThan(3.9);
  });

  test('a turn is too tight for a bus where the road is narrow, and fits where it is wide', () => {
    const nodes = crossing();
    const narrow = new RailSweep(nodes, rails(3.2));
    const wide = new RailSweep(nodes, rails(9));
    expect(narrow.touches(driver('traffic_bus_green', 3.2, 1.6), SOUTH, 0, EAST)).toBe(true);
    for (const to of [EAST, WEST]) expect(wide.touches(driver('traffic_bus_green', 9, 4.2), SOUTH, 0, to)).toBe(false);
  });

  test('coming out wide gets a bus through a turn that it would touch the rail in otherwise', () => {
    const sweep = () => new RailSweep(crossing(), rails(4.4));
    const bus = driver('traffic_bus_green', 4.4, 2.2);
    expect(sweep().touches(bus, SOUTH, 0, EAST)).toBe(false);
    expect(sweep().touches({ ...bus, swingM: 0 }, SOUTH, 0, EAST)).toBe(true);
  });

  test('streets on the ground have no rails to touch', () => {
    const nodes = crossing();
    for (const n of nodes) n.y = 0;
    expect(new RailSweep(nodes, rails(3.2)).touches(driver('traffic_bus_green', 3.2, 1.6), SOUTH, 0, EAST)).toBe(false);
  });

  test('in the city most raised turns fit a car, and fewer fit a bus', () => {
    const { city } = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { nodes, edges } = city.roadGraph;
    const roads = new Map(edges!.flatMap((e) => [[`${e.a}:${e.b}`, e], [`${e.b}:${e.a}`, e]] as const));
    const sweep = new RailSweep(nodes, city.spatialGrid);
    const share = (id: string) => {
      let [turns, tight] = [0, 0];
      for (const at of nodes) {
        if ((at.y ?? 0) < 2 || at.neighbors.length < 3) continue;
        for (const from of at.neighbors) {
          if (!trafficWays(nodes[from]).includes(at.id)) continue;
          const car = { ...driver(id, 0, 0), halfRoad: roads.get(`${from}:${at.id}`)!.halfWidth, roadTo: (a: number, b: number) => ({ lane: roads.get(`${a}:${b}`)?.laneOffsetM ?? 4.2, halfWidth: roads.get(`${a}:${b}`)?.halfWidth ?? 8 }) };
          for (const to of trafficWays(at)) {
            if (to === from) continue;
            turns++;
            if (sweep.touches(car, from, at.id, to)) tight++;
          }
        }
      }
      return tight / turns;
    };
    const car = share('traffic_marquis_plum');
    expect(car).toBeLessThan(0.15);
    expect(share('traffic_bus_green')).toBeGreaterThan(car);
  });
});

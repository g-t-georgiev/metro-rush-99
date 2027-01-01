import { looksOf } from '@metro/sim/game/cityBake';
import { describe, expect, test } from 'bun:test';
import type { StaticBoxCollider } from '@metro/sim/engine/physics';
import { restRideHeight } from '@metro/sim/engine/physics';
import { groundHeightAt } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { CAR_CLIMB_M, DECK_HEADROOM_M, DECK_OPEN_FROM_M } from '@metro/sim/game/deckWalls';
import { distanceToEdge, edgeHeightAt, edgesNear } from '@metro/sim/game/roadNetwork';
import { VEHICLE_CATALOG } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';
import { createVehicleBodyMesh, wheelLayoutOf } from '../src/engine/vehicleMesh';

const DT = 1 / 60;
const COAST = { throttle: 0.3, brake: 0, steer: 0, handbrake: false };

function open(id: string) {
  const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const { city } = sim;
  const { bake } = city;
  const { nodes } = bake.roadGraph;
  const covering = (roads: typeof bake.deckEdges, x: number, z: number, beside: number) => edgesNear(nodes, roads, x, z).filter((e) => distanceToEdge(nodes, e, x, z) < e.halfWidth + beside);
  /** Open ground, with no low road over it and nothing solid within a car's reach. */
  const free = (x: number, z: number) =>
    !covering(bake.deckEdges, x, z, 1).some((e) => edgeHeightAt(nodes, e, x, z) < DECK_OPEN_FROM_M + 0.3) &&
    city.getSurfaceAt(x, z, 0.6) !== 'water' &&
    !city.spatialGrid.queryRadius(x, z, 4, []).some((c): c is StaticBoxCollider => {
      if (c.kind !== 'box' || c.min.y > 1.2 || c.max.y < 0.3) return false;
      const reach = c.turn ? Math.hypot(c.max.x - c.min.x, c.max.z - c.min.z) / 2 : 0;
      return c.turn ? Math.hypot(c.turn.cx - x, c.turn.cz - z) < reach + 3 : x > c.min.x - 3 && x < c.max.x + 3 && z > c.min.z - 3 && z < c.max.z + 3;
    });
  /** Sends the car over the ground from (x, z) along (dx, dz): the most a step lifted it. */
  const drive = (x: number, z: number, dx: number, dz: number, speed: number, seconds: number): number => {
    const car = sim.vehicle;
    car.reset(x, 0.65, z, Math.atan2(-dx, -dz));
    car.velocity.x = dx * speed;
    car.velocity.z = dz * speed;
    let lift = 0;
    for (let t = 0; t < seconds; t += DT) {
      const { x: px, y: py, z: pz } = car.position;
      car.step(COAST, city.spatialGrid, [], city.halfExtent, DT, city.getSurfaceAt, city.getSurfaceMaterialAt);
      const p = car.position;
      // Thrown out of a building it started against, it does not count.
      if (Math.hypot(p.x - px, p.z - pz) < 1.2) lift = Math.max(lift, p.y - py);
    }
    return lift;
  };
  return { bake, nodes, free, drive };
}

test('there is room for the tallest vehicle wherever it may pass under a raised road', () => {
  const heights = Object.values(VEHICLE_CATALOG).map((v) => {
    const { positions } = createVehicleBodyMesh(v.bodyStyle, [1, 1, 1], wheelLayoutOf(v));
    let top = 0;
    for (let i = 1; i < positions.length; i += 3) top = Math.max(top, positions[i]);
    return top + restRideHeight(v);
  });
  expect(Math.max(...heights)).toBeGreaterThan(2);
  expect(Math.max(...heights)).toBeLessThan(DECK_HEADROOM_M - 0.1);
});

describe('raised roads are solid from below', () => {
  for (const id of ['midtown', 'chicago']) {
    const { bake, nodes, free, drive } = open(id);

    test(`${id}: what is drawn of a wall is what is solid`, () => {
      expect(looksOf(bake).deckWalls.length).toBeGreaterThan(1000);
      const solid = new Set(bake.walls.list().map((c) => JSON.stringify(c)));
      for (const w of looksOf(bake).deckWalls) {
        const box = w.collider;
        expect(solid.has(JSON.stringify(box))).toBe(true);
        expect(box.min.y).toBe(0);
        // Its top ends inside the slab, where it cannot be driven on.
        expect(box.max.y).toBeLessThan(Math.min(w.y0, w.y1));
      }
    }, 30_000);

    // In parts, or it takes longer than one test may.
    for (const part of [0, 1, 2, 3]) test(`${id}: a car that drives at a low road from below is held off it (${part + 1} of 4)`, () => {
      let tried = 0;
      const lifted: string[] = [];
      const ramps = bake.deckEdges.filter((e) => {
        const y = ((nodes[e.a].y ?? 0) + (nodes[e.b].y ?? 0)) / 2;
        return y > 0.6 && y < DECK_OPEN_FROM_M && Math.hypot(nodes[e.a].x - nodes[e.b].x, nodes[e.a].z - nodes[e.b].z) > 3;
      });
      for (const e of ramps.filter((_, i) => i % 4 === part)) {
        const [lo, hi] = (nodes[e.a].y ?? 0) < (nodes[e.b].y ?? 0) ? [nodes[e.a], nodes[e.b]] : [nodes[e.b], nodes[e.a]];
        const len = Math.hypot(hi.x - lo.x, hi.z - lo.z);
        const [ux, uz] = [(hi.x - lo.x) / len, (hi.z - lo.z) / len];
        const [mx, mz] = [(lo.x + hi.x) / 2, (lo.z + hi.z) / 2];
        // From either side, slantwise, and from under its high end.
        for (const [ox, oz] of [[uz, -ux], [-uz, ux], [(uz + ux) * Math.SQRT1_2, (uz - ux) * Math.SQRT1_2], [ux, uz]]) {
          let far = e.halfWidth + 7;
          while (far < 90 && !free(mx + ox * far, mz + oz * far)) far += 4;
          if (far >= 90) continue;
          tried++;
          const lift = drive(mx + ox * far, mz + oz * far, -ox, -oz, 12, far / 12 + 0.8);
          if (lift > 0.5) lifted.push(`${lift.toFixed(2)} m at road ${e.a}-${e.b} from ${ox.toFixed(1)}, ${oz.toFixed(1)}`);
        }
      }
      expect(tried).toBeGreaterThan(375);
      expect(lifted).toEqual([]);
    }, 60_000);

    if (id === 'chicago') test('a ramp just past the end of a street is closed below', () => {
      // The street from the south ends 5 m short of it.
      for (const x of [-1454, -1451, -1448]) for (const speed of [6, 12, 20]) expect(drive(x, -436, 0, 1, speed, 14 / speed + 0.8)).toBeLessThan(0.5);
    });

    test(`${id}: an AI car stays on its own road under another`, () => {
      // On every street under a raised road: traffic used to jump up onto the low ones.
      let under = 0;
      for (const e of bake.groundEdges) {
        const [a, b] = [nodes[e.a], nodes[e.b]];
        const steps = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.z - a.z) / 4));
        for (let i = 0; i <= steps; i++) {
          const [x, z] = [a.x + ((b.x - a.x) * i) / steps, a.z + ((b.z - a.z) * i) / steps];
          if (!edgesNear(nodes, bake.deckEdges, x, z).some((d) => distanceToEdge(nodes, d, x, z) < d.halfWidth && edgeHeightAt(nodes, d, x, z) > DECK_HEADROOM_M)) continue;
          under++;
          expect(groundHeightAt(bake, x, z, 0, CAR_CLIMB_M)).toBeLessThanOrEqual(CAR_CLIMB_M);
        }
      }
      expect(under).toBeGreaterThan(100);
    });
  }
});

test('Midtown: the ramp at (-516, -442) cannot be driven up through, along or across', () => {
  const { nodes, bake, drive } = open('midtown');
  // From 20 m past its high end towards its low end, and across it at 15 to 60 m from the high end.
  const high = { x: -500, z: -471 };
  const low = { x: -546, z: -412 };
  const len = away(high, low);
  const [ux, uz] = [(low.x - high.x) / len, (low.z - high.z) / len];
  expect(bake.deckEdges.some((e) => distanceToEdge(nodes, e, -522, -442) < e.halfWidth)).toBe(true);
  for (const speed of [5, 10, 20]) expect(drive(high.x - ux * 20, high.z - uz * 20, ux, uz, speed, 120 / speed)).toBeLessThan(CAR_CLIMB_M);
  for (const along of [15, 30, 45, 60]) {
    for (const side of [-1, 1]) {
      const [x, z] = [high.x + ux * along - uz * 14 * side, high.z + uz * along + ux * 14 * side];
      expect(drive(x, z, uz * side, -ux * side, 12, 2.5)).toBeLessThan(CAR_CLIMB_M);
    }
  }
});

function away(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

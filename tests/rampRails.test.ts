import { describe, expect, test } from 'bun:test';
import { boxLocalPoint, createBoxCollider, createRampCollider, RaycastVehicle, StaticBoxCollider, vehicleConfigFromSpec } from '@metro/sim/engine/physics';
import { BoxGrid } from '@metro/sim/game/boxGrid';
import { bakeLevel, CityRoadNode } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { bakeRoadDecks, createRailCollider } from '@metro/sim/game/roadDecks';
import { CityRoadEdge, distanceToEdge, edgeHeightAt, edgesNear, nodeY } from '@metro/sim/game/roadNetwork';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { PlayerCar } from '@metro/sim/sim/playerCar';

const DT = 1 / 60;
const kestrel = () => new RaycastVehicle(0, 0.65, 0, 0, vehicleConfigFromSpec(getVehicleArchetype('kestrel_gt')));

/** Where a rail would close the hole but stand in a lane, so the road stays open. */
const LEFT_OPEN: Record<string, string[]> = { midtown: [], chicago: ['node 1095 from 1088'] };

for (const id of ['midtown', 'chicago']) {
  describe(`the rails of ${id}'s raised roads`, () => {
    const bake = bakeLevel(getLevel(id), GAME_CONTENT);
    const { nodes, edges = [] } = bake.roadGraph;

    test('neither they nor a signal post stand in the way from one road through a junction onto the next', () => {
      const boxes = new BoxGrid(bake.baseColliders.filter((c): c is StaticBoxCollider => c.kind === 'box'), 1);
      const at = { x: 0, z: 0 };
      const blocked = new Set<string>();
      const look = (x: number, z: number, y: number, way: string) => {
        for (const c of boxes.near(x, z)) {
          if (c.max.y < y + 0.35 || c.min.y > y + 1.3) continue;
          if (c.turn) boxLocalPoint(c.turn, x, z, at);
          else [at.x, at.z] = [x, z];
          if (at.x > c.min.x - 0.15 && at.x < c.max.x + 0.15 && at.z > c.min.z - 0.15 && at.z < c.max.z + 0.15) blocked.add(way);
        }
      };
      let ways = 0;
      for (const n of nodes) {
        const here = edgesNear(nodes, edges, n.x, n.z).filter((e) => e.a === n.id || e.b === n.id);
        for (const e of here) {
          for (const f of here) {
            if (e === f || (e.oneWay && e.a === n.id) || (f.oneWay && f.b === n.id)) continue;
            const [from, to] = [nodes[e.a === n.id ? e.b : e.a], nodes[f.a === n.id ? f.b : f.a]];
            const [l1, l2] = [Math.hypot(n.x - from.x, n.z - from.z), Math.hypot(to.x - n.x, to.z - n.z)];
            if (l1 < 0.5 || l2 < 0.5) continue;
            const u = [(n.x - from.x) / l1, (n.z - from.z) / l1];
            const v = [(to.x - n.x) / l2, (to.z - n.z) / l2];
            const turn = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
            if (Math.abs(turn) > 2.2) continue;
            ways++;
            const way = `${from.id}>${n.id}>${to.id}`;
            const reach = Math.min(e.halfWidth, f.halfWidth) - 2.05;
            for (const o of [-reach, 0, reach]) {
              for (let d = Math.min(l1 / 2, 30); d >= 0; d -= 0.6) look(n.x - u[0] * d - u[1] * o, n.z - u[1] * d + u[0] * o, nodeY(n) + ((nodeY(from) - nodeY(n)) * d) / l1, way);
              for (let t = 0; t <= 1; t += 0.1) {
                const [dx, dz] = [u[0] * Math.cos(turn * t) - u[1] * Math.sin(turn * t), u[0] * Math.sin(turn * t) + u[1] * Math.cos(turn * t)];
                look(n.x - dz * o, n.z + dx * o, nodeY(n), way);
              }
              for (let d = 0; d <= Math.min(l2 / 2, 30); d += 0.6) look(n.x + v[0] * d - v[1] * o, n.z + v[1] * d + v[0] * o, nodeY(n) + ((nodeY(to) - nodeY(n)) * d) / l2, way);
            }
          }
        }
      }
      expect(ways).toBeGreaterThan(5000);
      expect([...blocked]).toEqual([]);
    }, 15_000);

    test('a car driven at them at 80 km/h stays up on the road', () => {
      const city = createCitySim(bake);
      const onRoad = (x: number, z: number, y: number) =>
        edgesNear(nodes, edges, x, z).some((e) => distanceToEdge(nodes, e, x, z) <= e.halfWidth + 0.3 && Math.abs(edgeHeightAt(nodes, e, x, z) - y) < 1.6);
      const lost: string[] = [];
      // Junctions, bends and dead ends well off the ground: where the roads' own rails stop.
      const spots = nodes.filter((n) => nodeY(n) > 3 && n.neighbors.length > 0).filter((_, i) => i % 4 === 0);
      expect(spots.length).toBeGreaterThan(30);
      for (const n of spots) {
        for (const nbId of n.neighbors) {
          const nb = nodes[nbId];
          const len = Math.hypot(nb.x - n.x, nb.z - n.z);
          if (len < 8 || nodeY(nb) < 1) continue;
          const back = Math.min(len * 0.8, 18) / len;
          for (const aim of [-0.42, 0.42]) {
            const [x, z] = [n.x + (nb.x - n.x) * back, n.z + (nb.z - n.z) * back];
            const yaw = Math.atan2(nb.x - n.x, nb.z - n.z) + aim;
            const vehicle = kestrel();
            const car = new PlayerCar(vehicle, city);
            vehicle.reset(x, nodeY(n) + (nodeY(nb) - nodeY(n)) * back + 0.62, z, yaw);
            vehicle.velocity.x = -Math.sin(yaw) * 22;
            vehicle.velocity.z = -Math.cos(yaw) * 22;
            let up = vehicle.position.y;
            for (let i = 0; i < 70; i++) {
              car.step({ throttle: 0.8, brake: 0, steer: 0, handbrake: false }, DT);
              const p = vehicle.position;
              if (onRoad(p.x, p.z, p.y - 0.6)) up = p.y;
              else if (p.y < up - 1.2) {
                lost.push(`node ${n.id} from ${nbId}`);
                break;
              }
            }
          }
        }
      }
      expect(lost).toEqual(LEFT_OPEN[id]);
    }, 20_000);
  });
}

describe('a crash barrier', () => {
  test('that ends in the way leads a car round it on the side of its road', () => {
    for (const [side, x] of [[1, 0], [1, -0.4], [-1, 0], [-1, 0.4]]) {
      const v = kestrel();
      v.reset(x, 0.62, 0, 0);
      v.velocity.z = -22;
      // A rail along the way the car goes, its end 6 m ahead; its road lies to `side`.
      const rail = createRailCollider(side, 0, 0, 0, -16, 0.62, 1.6, 20);
      const ground = createRampCollider(0, 0, 0, 80, 0, 80, 0);
      let slowest = Infinity;
      for (let i = 0; i < 60; i++) {
        v.step({ throttle: 0.5, brake: 0, steer: 0, handbrake: false }, [ground, rail], [], 500, DT);
        slowest = Math.min(slowest, Math.hypot(v.velocity.x, v.velocity.z));
      }
      expect(slowest).toBeGreaterThan(10);
      expect(v.position.z).toBeLessThan(-14);
      expect(v.position.x * side).toBeGreaterThan(0.5);
    }
  });

  test('ending in the ramp near (-831, -675) in Chicago does not stop a car', () => {
    const bake = bakeLevel(getLevel('chicago'), GAME_CONTENT);
    const v = kestrel();
    const car = new PlayerCar(v, createCitySim(bake));
    // Coming down past the junction, slanting towards the edge.
    v.reset(-810.5, 7.62, -672.3, Math.atan2(22, 3.0));
    v.velocity.x = -21.8;
    v.velocity.z = -3;
    let slowest = Infinity;
    for (let i = 0; i < 80; i++) {
      car.step({ throttle: 0.8, brake: 0, steer: 0, handbrake: false }, DT);
      if (v.position.x < -826) slowest = Math.min(slowest, Math.hypot(v.velocity.x, v.velocity.z));
    }
    expect(v.position.x).toBeLessThan(-834);
    expect(slowest).toBeGreaterThan(5);
  });

  const drive = (wall: ReturnType<typeof createRailCollider>) => {
    const v = kestrel();
    // Off the ground a little, as after a crest, level with the top of the rail.
    v.reset(0, 1.75, 0, 0);
    v.velocity.z = -20;
    for (let i = 0; i < 20; i++) v.step({ throttle: 0, brake: 0, steer: 0, handbrake: false }, [createRampCollider(0, 0, 0, 40, 0, 40, 0), wall], [], 500, DT);
    return v.position.z;
  };

  test('stops a car in a hop, where a kerb of the same height would lift it over', () => {
    expect(drive(createBoxCollider(0, 0, -5, 20, 1.6, 0.62))).toBeLessThan(-5);
    expect(drive(createRailCollider(0, 1, 0, 0, -5, 20, 1.6, 0.62))).toBeGreaterThan(-5);
  });

  test('goes round a dead end, leaving room to turn, but not where the road goes on out of town', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, y: 6, neighbors: [1] },
      { id: 1, x: 0, z: 60, y: 6, neighbors: [0] },
    ];
    const edges = [{ a: 0, b: 1, halfWidth: 6, path: true }] as CityRoadEdge[];
    const { padRails } = bakeRoadDecks(nodes, edges, new Set([1]));
    expect(padRails.length).toBeGreaterThan(2);
    expect(padRails.every((r) => r.z < 0.5)).toBe(true);
    expect(Math.min(...padRails.map((r) => r.z))).toBeLessThan(-5);
  });
});

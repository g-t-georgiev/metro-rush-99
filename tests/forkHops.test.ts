import { describe, expect, test } from 'bun:test';
import { RaycastVehicle, vehicleConfigFromSpec } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { distanceToEdge, edgeHeightAt, edgesNear } from '@metro/sim/game/roadNetwork';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { PlayerCar } from '@metro/sim/sim/playerCar';

/** Where a car starts (x, y, z, yaw), which one, and how fast (m/s). */
type Push = [x: number, y: number, z: number, yaw: number, car: 'pip_600' | 'metro_bus', speedMs: number];

/** Pushes that made a car hop from one raised road down onto the next (or off a ramp's foot) before the roads met level. */
const PUSHES: Record<string, Push[]> = {
  midtown: [
    [-226.1, 10.33, -1007, 1.639, 'pip_600', 22],
    [-220.2, 10.44, -1005.4, 1.354, 'pip_600', 22],
    [-216.1, 9.93, -1010.2, 1.654, 'metro_bus', 44.4],
    [1420.3, 5.57, -920.3, -2.032, 'metro_bus', 44.4],
  ],
  chicago: [
    [-35.7, 6, 1721.5, -2.338, 'metro_bus', 44.4],
    [-37.7, 6, 1721.5, 2.379, 'metro_bus', 44.4],
    [-338.5, 5.82, -436.6, -2.171, 'metro_bus', 32],
    [-332.3, 6.7, -562.4, 1.856, 'metro_bus', 3],
    [-332.4, 7.7, -549, 0.6, 'pip_600', 32],
    [-458.5, 5.03, -427.8, -1.886, 'pip_600', 44.4],
    [-66.8, 4.4, -433.3, 1.823, 'metro_bus', 44.4],
    [173.9, 5.1, -433, 1.814, 'metro_bus', 44.4],
    [39.7, 5.4, -436.6, 2.371, 'metro_bus', 44.4],
    [286.3, 3.45, -460.6, -1.507, 'pip_600', 32],
    [488.5, 5.55, -867, 0.291, 'pip_600', 44.4],
    [-100.1, 0.81, -687, -1.798, 'metro_bus', 44.4],
  ],
};

describe('where raised roads split or join', () => {
  for (const [id, pushes] of Object.entries(PUSHES)) {
    test(`they meet level enough in ${id} that no car hops off one onto the next`, () => {
      const bake = bakeLevel(getLevel(id), GAME_CONTENT);
      const city = createCitySim(bake);
      const { nodes, edges = [] } = bake.roadGraph;
      /** The road at the car's level that it is on, or nearest to being on. */
      const roadAt = (x: number, z: number, y: number) => {
        let [off, height] = [Infinity, 0];
        for (const e of edgesNear(nodes, edges, x, z)) {
          const h = edgeHeightAt(nodes, e, x, z);
          const d = distanceToEdge(nodes, e, x, z) - e.halfWidth;
          if (Math.abs(h - y) <= 1.7 && d < off) [off, height] = [d, h];
        }
        return { off, height };
      };
      const hops: string[] = [];
      for (const [x, y, z, yaw, car, speed] of pushes) {
        const vehicle = new RaycastVehicle(0, 0.65, 0, 0, vehicleConfigFromSpec(getVehicleArchetype(car)));
        const driven = new PlayerCar(vehicle, city);
        // Put down on the road as it lies now.
        let up = roadAt(x, z, y - 0.7).height;
        vehicle.reset(x, up + 0.7, z, yaw);
        vehicle.velocity.x = -Math.sin(yaw) * speed;
        vehicle.velocity.z = -Math.cos(yaw) * speed;
        for (let i = 0; i < (speed < 5 ? 75 : 34); i++) {
          driven.step({ throttle: speed < 5 ? 0.7 : 0.6, brake: 0, steer: 0, handbrake: false }, 1 / 60);
          const p = vehicle.position;
          const road = roadAt(p.x, p.z, Math.min(p.y - 0.6, up + 1.2));
          if (road.off <= 0.45) up = road.height;
          else if (up > 0.45) {
            hops.push(`${Math.round(p.x)}, ${Math.round(p.z)}`);
            break;
          }
        }
      }
      expect(hops).toEqual([]);
    });
  }
});

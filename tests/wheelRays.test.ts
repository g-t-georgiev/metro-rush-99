import { expect, test } from 'bun:test';
import { RaycastVehicle, raycastWorld, type StaticCollider, vehicleConfigFromSpec } from '@metro/sim/engine/physics';
import { createCitySim } from '@metro/sim/game/citySim';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { VEHICLE_CATALOG } from '@metro/sim/game/vehicles';

test('the wheels find the very same ground among the few colliders gathered for a step as among all of them', () => {
  const city = createCitySim(bakeLevel(getLevel('chicago'), GAME_CONTENT));
  const { nodes } = city.bake.roadGraph;
  const specs = Object.values(VEHICLE_CATALOG);
  const all: StaticCollider[] = [];
  let [few, thrown, onSolid] = [0, 0, 0];
  for (let k = 0; k < 3000; k++) {
    const n = nodes[(k * 37) % nodes.length];
    const v = new RaycastVehicle(n.x, (n.y ?? 0) + 0.8, n.z, k, vehicleConfigFromSpec(specs[k % specs.length]));
    city.spatialGrid.queryRadius(n.x, n.z, 26, all);
    v['gatherUnderWheels'](all);
    // From right under the car to far outside what was gathered, straight down and slanted.
    const off = (k % 40) * 0.5;
    const from = { x: n.x + Math.sin(k) * off, y: (n.y ?? 0) + 1.2, z: n.z + Math.cos(k) * off };
    const tilt = (k % 3) * 0.4;
    const down = { x: Math.sin(tilt) * Math.cos(k), y: -Math.cos(tilt), z: Math.sin(tilt) * Math.sin(k) };
    const list = v['rayColliders'](from, 1.8, all);
    if (list === all) thrown++;
    else if (list.length < all.length) few++;
    const hit = raycastWorld(from, down, 1.8, all);
    if (hit && hit.point.y > 0.01) onSolid++;
    expect(raycastWorld(from, down, 1.8, list)).toEqual(hit);
  }
  expect(few).toBeGreaterThan(500);
  expect(thrown).toBeGreaterThan(500);
  expect(onSolid).toBeGreaterThan(500);
}, 20_000);

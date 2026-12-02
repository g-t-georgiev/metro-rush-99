import { describe, expect, test } from 'bun:test';
import { createWheelMesh, mergeMeshes } from '../src/engine/mesh';
import { RaycastVehicle, restRideHeight, REVERSE_DELAY_SEC, StaticCollider } from '../src/engine/physics';
import { buildRoadNodes, MIDTOWN_AVENUES_X, MIDTOWN_STREETS_Z, splitAroundRoads } from '../src/game/cityBuilder';
import { createAgentVehicleMesh } from '../src/game/prefabs';
import { closeBlockedRoadNodes, findRoadPath, nearestRoadNode } from '../src/game/roadRoute';
import { getVehicleArchetype, VEHICLE_ROSTER } from '../src/game/vehicles';

const DT = 1 / 60;
const NONE = { throttle: 0, brake: 0, steer: 0, handbrake: false };

function drive(car: RaycastVehicle, input: typeof NONE, seconds: number, onStep?: () => void): void {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    car.step(input, [], [], 320, DT);
    onStep?.();
  }
}

describe('stopping without creeping backwards', () => {
  test('braking to a stop pauses before reverse engages', () => {
    const car = new RaycastVehicle(0, 0.85, 0, 0);
    car.applyArchetype(getVehicleArchetype('kestrel_gt'));
    drive(car, NONE, 1);
    drive(car, { ...NONE, throttle: 1 }, 1);
    let t = 0;
    let stoppedAt = -1;
    let reversedAt = -1;
    drive(car, { ...NONE, brake: 1 }, 4, () => {
      t += DT;
      if (stoppedAt < 0 && Math.abs(car.forwardSpeedMs) < 0.3) stoppedAt = t;
      if (reversedAt < 0 && car.forwardSpeedMs < -0.5) reversedAt = t;
    });
    expect(stoppedAt).toBeGreaterThan(0);
    // Holding the brake: a full stop, a pause, then reverse.
    expect(reversedAt - stoppedAt).toBeGreaterThanOrEqual(REVERSE_DELAY_SEC);
    expect(car.forwardSpeedMs).toBeLessThan(-2);
  });

  test('a car rolling slowly settles once the pedals are released', () => {
    const car = new RaycastVehicle(0, 0.85, 0, 0);
    car.applyArchetype(getVehicleArchetype('kestrel_gt'));
    drive(car, NONE, 1);
    drive(car, { ...NONE, brake: 1 }, 0.15); // from rest: straight into reverse
    expect(car.forwardSpeedMs).toBeLessThan(-0.5);
    expect(car.forwardSpeedMs).toBeGreaterThan(-1.5);
    drive(car, NONE, 1);
    const z = car.position.z;
    drive(car, NONE, 3);
    expect(Math.abs(car.forwardSpeedMs)).toBeLessThan(0.02);
    expect(Math.abs(car.position.z - z)).toBeLessThan(0.05);
  });
});

describe('AI cars on wheels', () => {
  test('restRideHeight matches where each car settles', () => {
    for (const spec of VEHICLE_ROSTER) {
      const car = new RaycastVehicle(0, 0.85, 0, 0);
      car.applyArchetype(spec);
      drive(car, NONE, 2);
      expect(Math.abs(car.position.y - restRideHeight(spec))).toBeLessThan(0.01);
    }
  });

  test('every AI car mesh has its wheels touching the ground', () => {
    for (const spec of VEHICLE_ROSTER) {
      const mesh = createAgentVehicleMesh(spec);
      let minY = Infinity;
      for (let i = 1; i < mesh.positions.length; i += 3) minY = Math.min(minY, mesh.positions[i]);
      // The body origin rides at restRideHeight, so the lowest wheel point is the ground.
      expect(minY).toBeCloseTo(-restRideHeight(spec), 2);
    }
  });

  test('mergeMeshes offsets, flips and re-indexes each part', () => {
    const wheel = createWheelMesh(0.4, 0.3);
    const n = wheel.positions.length / 3;
    const merged = mergeMeshes([
      { mesh: wheel, offset: { x: 1, y: 0, z: 0 } },
      { mesh: wheel, offset: { x: -1, y: 0, z: 0 }, flipY: true },
    ]);
    expect(merged.positions.length).toBe(wheel.positions.length * 2);
    expect(merged.colors.length).toBe(wheel.colors.length * 2);
    expect(merged.indices.length).toBe(wheel.indices.length * 2);
    expect(merged.indices[wheel.indices.length]).toBe(wheel.indices[0] + n);
    expect(merged.positions[0]).toBeCloseTo(wheel.positions[0] + 1);
    expect(merged.positions[n * 3]).toBeCloseTo(-wheel.positions[0] - 1);
    expect(merged.normals[n * 3]).toBeCloseTo(-wheel.normals[0]);
  });
});

describe('junctions under the stunt deck', () => {
  const deck: StaticCollider = { kind: 'box', min: { x: -134, y: 0, z: 136 }, max: { x: -106, y: 3, z: 164 } };
  const curb: StaticCollider = { kind: 'box', min: { x: 50, y: 0, z: 50 }, max: { x: 70, y: 0.3, z: 70 } };

  test('a junction inside a tall box is cut out of the graph; low boxes are ignored', () => {
    const nodes = buildRoadNodes(MIDTOWN_AVENUES_X, MIDTOWN_STREETS_Z);
    const closed = closeBlockedRoadNodes(nodes, [deck, curb]);
    expect(closed).toHaveLength(1);
    const node = nodes[closed[0]];
    expect([node.x, node.z]).toEqual([-120, 150]);
    expect(node.neighbors).toEqual([]);
    for (const other of nodes) expect(other.neighbors).not.toContain(node.id);
  });

  test('routes go around the closed junction and nothing snaps onto it', () => {
    const nodes = buildRoadNodes(MIDTOWN_AVENUES_X, MIDTOWN_STREETS_Z);
    const [closedId] = closeBlockedRoadNodes(nodes, [deck]);
    const graph = { nodes, crosswalks: [], loopWaypoints: [] };
    const from = nodes.find((n) => n.x === -210 && n.z === 150)!;
    const to = nodes.find((n) => n.x === -30 && n.z === 150)!;
    const route = findRoadPath(graph, from.id, to.id);
    expect(route.length).toBeGreaterThan(0);
    expect(route).not.toContain(closedId);
    expect(nearestRoadNode(graph, -120, 150)).not.toBe(closedId);
  });
});

describe('roads through the park', () => {
  test('the park lawns leave the avenue and street through it uncovered', () => {
    const park = { x0: -10, x1: 126, z0: -8, z1: 128 };
    const lawns = splitAroundRoads(park, MIDTOWN_AVENUES_X, MIDTOWN_STREETS_Z, 10);
    expect(lawns).toEqual([
      { x0: -10, x1: 50, z0: -8, z1: 50 },
      { x0: -10, x1: 50, z0: 70, z1: 128 },
      { x0: 70, x1: 126, z0: -8, z1: 50 },
      { x0: 70, x1: 126, z0: 70, z1: 128 },
    ]);
  });

  test('a road along the edge only trims the rectangle', () => {
    const lawns = splitAroundRoads({ x0: 0, x1: 100, z0: 0, z1: 100 }, [-5], [200], 10);
    expect(lawns).toEqual([{ x0: 5, x1: 100, z0: 0, z1: 100 }]);
  });
});

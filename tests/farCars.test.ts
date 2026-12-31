import { describe, expect, test } from 'bun:test';
import { VEHICLE_CATALOG } from '@metro/sim/game/vehicles';
import { createPlainWheelMesh, createWheelMesh, type MeshData } from '../src/engine/mesh';
import { type GPUMesh, meshInView } from '../src/engine/renderer';
import { createAgentVehicleMesh } from '../src/game/agentVisuals';

const reach = ({ positions }: MeshData, axis: number): number[] => {
  let [low, high] = [Infinity, -Infinity];
  for (let i = axis; i < positions.length; i += 3) [low, high] = [Math.min(low, positions[i]), Math.max(high, positions[i])];
  return [low, high];
};

describe('cars far away', () => {
  test('have plain wheels, as big and in the same places, and the very same body', () => {
    for (const spec of Object.values(VEHICLE_CATALOG)) {
      const near = createAgentVehicleMesh(spec);
      const far = near.far!;
      expect(far.indices.length).toBeLessThan(near.indices.length * 0.45);
      const body = near.indices.length - 4 * near.wheelIndices!;
      expect(far.indices.length - 4 * far.wheelIndices!).toBe(body);
      expect(far.indices.subarray(0, body)).toEqual(near.indices.subarray(0, body));
      for (const axis of [0, 1, 2]) {
        const [a, b] = [reach(near, axis), reach(far, axis)];
        for (const k of [0, 1]) expect(Math.abs(a[k] - b[k])).toBeLessThan(0.01);
      }
    }
  });

  test('each part of a plain wheel faces the way it does on the full one', () => {
    // Per direction of the given normal (along the axle, or out from it): do the triangles face along it?
    const facing = ({ positions: p, normals: n, colors, indices }: MeshData): Map<string, boolean> => {
      const found = new Map<string, boolean>();
      for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
        const [ux, uy, uz, vx, vy, vz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
        const along = (uy * vz - uz * vy) * n[a] + (uz * vx - ux * vz) * n[a + 1] + (ux * vy - uy * vx) * n[a + 2] > 0;
        const out = Math.max(...[a, b, c].map((k) => Math.hypot(p[k + 1], p[k + 2]))) / 0.35;
        const flat = Math.abs(n[a]) < 0.01;
        const part = flat ? (out > 0.9 ? 'tread' : 'barrel') : out > 0.98 ? 'shoulder' : out > 0.6 ? (colors[a] > 0.5 ? 'lip' : 'wall') : 'inside';
        const known = found.get(part);
        if (known !== undefined && known !== along) throw new Error(`${part} faces both ways`);
        found.set(part, along);
      }
      return found;
    };
    const full = facing(createWheelMesh(0.35, 0.26));
    expect(full.size).toBe(6);
    expect(Object.fromEntries(facing(createPlainWheelMesh(0.35, 0.26)))).toEqual(Object.fromEntries(full));
  });

  test('are told by how big they look: a camera that zooms in needs the full ones for longer', () => {
    const far = {} as GPUMesh;
    const mesh = { far } as GPUMesh;
    const pick = (z: number, fovDeg = 62) => meshInView({ mesh, boundingCenter: { x: 0, y: 0, z } }, { position: { x: 0, y: 0, z: 0 }, fovDeg }, 70);
    expect(pick(69)).toBe(mesh);
    expect(pick(71)).toBe(far);
    expect(pick(120, 31)).toBe(mesh);
    expect(pick(160, 31)).toBe(far);
    // One without a simpler one is itself at any distance.
    expect(meshInView({ mesh: far, boundingCenter: { x: 0, y: 0, z: 500 } }, { position: { x: 0, y: 0, z: 0 }, fovDeg: 62 }, 70)).toBe(far);
  });
});

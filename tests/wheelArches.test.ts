import { describe, expect, test } from 'bun:test';
import { restRideHeight } from '@metro/sim/engine/physics';
import { VEHICLE_CATALOG } from '@metro/sim/game/vehicles';
import type { MeshData } from '../src/engine/mesh';
import { createVehicleBodyMesh, createVehicleBodyMeshes, wheelLayoutOf } from '../src/engine/vehicleMesh';
import { buildModularVehicleRig } from '../src/engine/modularVehicleRig';
import { WHEEL_RISE_M } from '../src/engine/wheelArches';
import { createAgentVehicleMesh } from '../src/game/agentVisuals';

type P = [number, number, number];
const SPECS = Object.values(VEHICLE_CATALOG);

/** Points where the segment p-q goes through a triangle of the mesh. */
function crossings(m: MeshData, p: P, q: P): number {
  const d: P = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const v = m.positions;
  let hits = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [m.indices[i] * 3, m.indices[i + 1] * 3, m.indices[i + 2] * 3];
    if (Math.max(v[a], v[b], v[c]) < Math.min(p[0], q[0]) || Math.min(v[a], v[b], v[c]) > Math.max(p[0], q[0])) continue;
    if (Math.max(v[a + 2], v[b + 2], v[c + 2]) < Math.min(p[2], q[2]) || Math.min(v[a + 2], v[b + 2], v[c + 2]) > Math.max(p[2], q[2])) continue;
    const e1: P = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]];
    const e2: P = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]];
    const h: P = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-10) continue;
    const s: P = [p[0] - v[a], p[1] - v[a + 1], p[2] - v[a + 2]];
    const u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det;
    const k: P = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const w = (d[0] * k[0] + d[1] * k[1] + d[2] * k[2]) / det;
    const t = (e2[0] * k[0] + e2[1] * k[1] + e2[2] * k[2]) / det;
    if (u >= 0 && w >= 0 && u + w <= 1 && t >= 0 && t <= 1) hits++;
  }
  return hits;
}

/** The lines a tyre is made of (rims, tread, spokes), turned by `steer` and lifted by `rise`. */
function tyreLines(spec: (typeof SPECS)[number], front: boolean, side: number, steer: number, rise: number): Array<[P, P]> {
  const w = wheelLayoutOf(spec);
  const at = (x: number, a: number, r: number): P => {
    const y = r * Math.cos(a);
    const z = r * Math.sin(a);
    return [side * w.trackX + x * Math.cos(steer) + z * Math.sin(steer), w.centerY + rise + y, (front ? w.frontZ : w.rearZ) - x * Math.sin(steer) + z * Math.cos(steer)];
  };
  const lines: Array<[P, P]> = [];
  const half = w.width / 2;
  for (let i = 0; i < 24; i++) {
    const [a, b] = [(i * Math.PI) / 12, ((i + 1) * Math.PI) / 12];
    for (const x of [-half, half]) lines.push([at(x, a, w.radius), at(x, b, w.radius)], [at(x, a, 0), at(x, a, w.radius)]);
    lines.push([at(-half, a, w.radius), at(half, a, w.radius)]);
  }
  return lines;
}

describe('wheels and bodies', () => {
  test.each(SPECS.map((s) => [s.id, s] as const))('%s: no tyre goes through the body, at any lock and spring travel', (_id, spec) => {
    const rig = buildModularVehicleRig(spec, { separateGlass: true });
    const kits = Object.values(rig.swappableParts).map((k) => k.mesh);
    const bodies = [createVehicleBodyMesh(spec.bodyStyle, [1, 1, 1], wheelLayoutOf(spec)), ...Object.values(createVehicleBodyMeshes(spec.bodyStyle, [1, 1, 1], wheelLayoutOf(spec))), ...kits];
    let through = 0;
    for (const front of [true, false]) {
      for (const side of [1, -1]) {
        for (const steer of front ? [-1, -0.5, 0, 0.5, 1].map((k) => k * spec.maxSteerRad) : [0]) {
          for (const rise of [-spec.suspensionRestLength / 2, 0, WHEEL_RISE_M]) {
            for (const [p, q] of tyreLines(spec, front, side, steer, rise)) for (const m of bodies) through += crossings(m, p, q);
          }
        }
      }
    }
    expect(through).toBe(0);
  });

  test.each(SPECS.map((s) => [s.id, s] as const))('%s: straight wheels stand inside the fenders, on the ground', (_id, spec) => {
    const w = wheelLayoutOf(spec);
    const body = createVehicleBodyMesh(spec.bodyStyle, [1, 1, 1], w);
    let widest = 0;
    for (let i = 0; i < body.positions.length; i += 3) {
      if (Math.abs(body.positions[i + 2] - w.frontZ) < w.radius && body.positions[i + 1] < w.centerY + w.radius + 0.15) widest = Math.max(widest, Math.abs(body.positions[i]));
    }
    expect(w.trackX + w.width / 2).toBeLessThan(widest);
    expect(w.trackX).toBeLessThanOrEqual(spec.wheelTrackX);
    // The car rides as high as its physics does.
    expect(w.centerY - w.radius).toBeCloseTo(-restRideHeight(spec), 6);
    // An AI car's body and wheels go in one mesh of 16-bit indices.
    expect(createAgentVehicleMesh(spec).positions.length / 3).toBeLessThan(65536);
  });
});

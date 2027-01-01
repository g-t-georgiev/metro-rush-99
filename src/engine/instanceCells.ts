import type { FrustumPlane, Vec3 } from '@metro/sim/engine/math';

/*
 * The things of one kind that stand all over the city (trees, lamps, signs)
 * are one batch, sorted by squares of the map. Each view then draws only the
 * squares it can see, as runs of the one buffer.
 */

/** Floats of one instance: its matrix and its tint. */
export const INSTANCE_FLOATS = 20;

/** The instances `from` to `from + count` of a batch, and the box around what they draw. */
export interface InstanceCell {
  from: number;
  count: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/**
 * Sorts the first `count` instances by square and says which are where. Those
 * of one square keep their order. `radius` is how far the mesh reaches from
 * its own middle, so a square's box holds all that reaches out of it.
 */
export function sortIntoCells(data: Float32Array, count: number, radius: number, cellM: number): InstanceCell[] {
  const keyed: Array<{ i: number; cx: number; cz: number }> = [];
  for (let i = 0; i < count; i++) {
    const o = i * INSTANCE_FLOATS;
    keyed.push({ i, cx: Math.floor(data[o + 12] / cellM), cz: Math.floor(data[o + 14] / cellM) });
  }
  keyed.sort((a, b) => a.cz - b.cz || a.cx - b.cx || a.i - b.i);

  const old = data.slice(0, count * INSTANCE_FLOATS);
  const cells: InstanceCell[] = [];
  keyed.forEach(({ i, cx, cz }, at) => {
    const o = i * INSTANCE_FLOATS;
    data.set(old.subarray(o, o + INSTANCE_FLOATS), at * INSTANCE_FLOATS);
    const before = keyed[at - 1];
    if (!before || before.cx !== cx || before.cz !== cz) {
      cells.push({ from: at, count: 0, minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity });
    }
    const cell = cells[cells.length - 1];
    cell.count++;
    const size = Math.max(
      Math.hypot(old[o], old[o + 1], old[o + 2]),
      Math.hypot(old[o + 4], old[o + 5], old[o + 6]),
      Math.hypot(old[o + 8], old[o + 9], old[o + 10]),
    );
    const r = radius * size;
    const [x, y, z] = [old[o + 12], old[o + 13], old[o + 14]];
    cell.minX = Math.min(cell.minX, x - r);
    cell.minY = Math.min(cell.minY, y - r);
    cell.minZ = Math.min(cell.minZ, z - r);
    cell.maxX = Math.max(cell.maxX, x + r);
    cell.maxY = Math.max(cell.maxY, y + r);
    cell.maxZ = Math.max(cell.maxZ, z + r);
  });
  return cells;
}

function inView(planes: readonly FrustumPlane[], c: Readonly<InstanceCell>): boolean {
  for (let i = 0; i < planes.length; i++) {
    const p = planes[i];
    // The corner furthest along the plane's normal.
    if (p.nx * (p.nx > 0 ? c.maxX : c.minX) + p.ny * (p.ny > 0 ? c.maxY : c.minY) + p.nz * (p.nz > 0 ? c.maxZ : c.minZ) + p.d < 0) return false;
  }
  return true;
}

function within(c: Readonly<InstanceCell>, eye: Readonly<Vec3>, farM: number): boolean {
  const dx = Math.max(c.minX - eye.x, 0, eye.x - c.maxX);
  const dy = Math.max(c.minY - eye.y, 0, eye.y - c.maxY);
  const dz = Math.max(c.minZ - eye.z, 0, eye.z - c.maxZ);
  return dx * dx + dy * dy + dz * dz <= farM * farM;
}

/**
 * Which instances to draw, as pairs of first and count in `out`: the squares
 * inside `planes` and, with an `eye`, within `farM` of it. Runs with at most
 * `joinCount` instances between them become one. Returns how many runs.
 */
export function visibleRuns(cells: readonly InstanceCell[], planes: readonly FrustumPlane[], eye: Readonly<Vec3> | null, farM: number, joinCount: number, out: number[]): number {
  let n = 0;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (eye && !within(c, eye, farM)) continue;
    if (!inView(planes, c)) continue;
    const last = (n - 1) * 2;
    if (n > 0 && c.from - (out[last] + out[last + 1]) <= joinCount) {
      out[last + 1] = c.from + c.count - out[last];
    } else {
      out[n * 2] = c.from;
      out[n * 2 + 1] = c.count;
      n++;
    }
  }
  return n;
}

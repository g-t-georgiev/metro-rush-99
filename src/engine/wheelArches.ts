import type { Vec3 } from '@metro/sim/engine/math';
import type { MeshBuilder, RGB } from './mesh';
import type { WheelLayout } from './vehicleMesh';

/*
 * Wheel arches: openings cut into a car's body, as big as the space its wheels
 * sweep at full steering lock and full spring travel, lined in the dark and
 * edged with a fender. Everything is in the body mesh's own frame.
 */

/** How far a wheel is drawn above where it rests; past this the tyre sinks into the road, not the bonnet. */
export const WHEEL_RISE_M = 0.07;
/** Air between the tyre and the arch. */
const CLEARANCE_M = 0.025;
/** How thick the fender round the opening is, and how far it stands out from the body. */
const FENDER_M = 0.05;
/** A wheel standing straight ends this far inside the body's side. */
const WHEEL_INSET_M = 0.03;
/** Directions (from straight up) of the flat pieces an arch is made of. */
const ARCH_ANGLES = [-90, -62, -34, 0, 34, 62, 90].map((d) => (d * Math.PI) / 180);

/** A point of an arch, seen from the side of the car. */
interface ArchPoint {
  y: number;
  z: number;
}

/** The space one wheel needs, on the right-hand side of the car (mirrored for the left). */
export interface WheelHousing {
  /** Inner wall and the fender's outer edge, metres from the middle of the car. */
  innerX: number;
  outerX: number;
  /** From the front bottom corner over the top to the rear bottom corner; convex. */
  arch: ArchPoint[];
}

/** Where the wheels are drawn: `trackX`, moved in where the body is narrower than its wheels. */
export function drawnTrackX(trackX: number, wheelWidth: number, bodyHalfWidth: number): number {
  return Math.min(trackX, bodyHalfWidth - WHEEL_INSET_M - wheelWidth * 0.5);
}

/** The housing of a front (steered) or rear wheel; `bottomY` is the lower edge of the body. */
export function wheelHousing(w: WheelLayout, front: boolean, bodyHalfWidth: number, bottomY: number): WheelHousing {
  const lock = front ? w.lockRad : 0;
  const cos = Math.cos(lock);
  const sin = Math.sin(lock);
  const z0 = front ? w.frontZ : w.rearZ;
  const half = w.width * 0.5;
  const top = w.centerY + WHEEL_RISE_M;
  // The tyre reaches this far along each direction, turned either way, low or high on its spring.
  const reach = (angle: number) => {
    const along = Math.abs(Math.sin(angle));
    return Math.hypot(w.radius * Math.cos(angle), w.radius * cos * along) + half * sin * along + CLEARANCE_M;
  };
  // Cut a big block down by the flat pieces.
  let arch: ArchPoint[] = [
    { y: bottomY, z: z0 - 9 },
    { y: top + 9, z: z0 - 9 },
    { y: top + 9, z: z0 + 9 },
    { y: bottomY, z: z0 + 9 },
  ];
  for (const angle of ARCH_ANGLES) {
    const ny = Math.cos(angle);
    const nz = Math.sin(angle);
    const past = (p: ArchPoint) => (p.y - top) * ny + (p.z - z0) * nz - reach(angle);
    arch = arch.flatMap((p, i) => {
      const q = arch[(i + 1) % arch.length];
      const a = past(p);
      const b = past(q);
      const keep = a <= 0 ? [p] : [];
      return a <= 0 !== b <= 0 ? [...keep, { y: p.y + ((q.y - p.y) * a) / (a - b), z: p.z + ((q.z - p.z) * a) / (a - b) }] : keep;
    });
  }
  // Start at the front bottom corner.
  const first = arch.findIndex((p, i) => Math.abs(p.y - bottomY) < 1e-6 && Math.abs(arch[(i + arch.length - 1) % arch.length].y - bottomY) < 1e-6);
  arch = [...arch.slice(first), ...arch.slice(0, first)];
  return {
    innerX: Math.max(0.05, w.trackX - half * cos - w.radius * sin - CLEARANCE_M),
    outerX: Math.max(bodyHalfWidth, w.trackX + half) + FENDER_M,
    arch,
  };
}

/** Vertex attributes in one row: position, normal, uv, colour, lamp. */
type Vertex = number[];

/** Takes everything inside the housings out of what `b` holds so far. */
export function cutWheelHousings(b: MeshBuilder, housings: readonly WheelHousing[]): void {
  const vertex = (i: number): Vertex => [
    ...b.pos.slice(i * 3, i * 3 + 3),
    ...b.norm.slice(i * 3, i * 3 + 3),
    ...b.uv.slice(i * 2, i * 2 + 2),
    ...b.col.slice(i * 3, i * 3 + 3),
    b.lamps[i],
  ];
  const add = (v: Vertex): number => {
    b.pos.push(v[0], v[1], v[2]);
    b.norm.push(v[3], v[4], v[5]);
    b.uv.push(v[6], v[7]);
    b.col.push(v[8], v[9], v[10]);
    b.lamps.push(v[11]);
    return b.pos.length / 3 - 1;
  };
  for (const h of housings) {
    for (const side of [1, -1]) {
      // How far a vertex is outside each face of the housing (it is open at the bottom).
      const faces = [(v: Vertex) => h.innerX - v[0] * side, ...h.arch.slice(1).map((q, i) => {
        const p = h.arch[i];
        const len = Math.hypot(q.y - p.y, q.z - p.z);
        const ny = (q.z - p.z) / len;
        const nz = -(q.y - p.y) / len;
        return (v: Vertex) => (v[1] - p.y) * ny + (v[2] - p.z) * nz;
      })];
      const kept: number[] = [];
      for (let t = 0; t < b.idx.length; t += 3) {
        const tri = [b.idx[t], b.idx[t + 1], b.idx[t + 2]];
        const corners = tri.map((i) => [b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2]]);
        if (faces.some((f) => corners.every((c) => f(c) >= -1e-6))) {
          kept.push(...tri);
          continue;
        }
        let inside = tri.map(vertex);
        for (const f of faces) {
          const outside: Vertex[] = [];
          const rest: Vertex[] = [];
          inside.forEach((p, i) => {
            const q = inside[(i + 1) % inside.length];
            const a = f(p);
            const c = f(q);
            (a > 0 ? outside : rest).push(p);
            if (a > 0 !== c > 0) {
              const cut = p.map((x, k) => x + ((q[k] - x) * a) / (a - c));
              outside.push(cut);
              rest.push(cut);
            }
          });
          if (outside.length >= 3) {
            const ids = outside.map(add);
            for (let i = 2; i < ids.length; i++) kept.push(ids[0], ids[i - 1], ids[i]);
          }
          inside = rest;
          if (inside.length < 3) break;
        }
      }
      b.idx.length = 0;
      for (const i of kept) b.idx.push(i);
    }
  }
}

/** Lines the housings (inner wall and roof) and edges them with a fender. */
export function addWheelHousings(b: MeshBuilder, housings: readonly WheelHousing[], paint: RGB, dark: RGB): void {
  const quad = (p: Vec3[], n: Vec3, c: RGB) => {
    const u = [p[1].x - p[0].x, p[1].y - p[0].y, p[1].z - p[0].z];
    const v = [p[2].x - p[0].x, p[2].y - p[0].y, p[2].z - p[0].z];
    const facing = (u[1] * v[2] - u[2] * v[1]) * n.x + (u[2] * v[0] - u[0] * v[2]) * n.y + (u[0] * v[1] - u[1] * v[0]) * n.z;
    if (facing >= 0) b.addQuad(p[0], p[1], p[2], p[3], n, c);
    else b.addQuad(p[3], p[2], p[1], p[0], n, c);
  };
  for (const { innerX, outerX, arch } of housings) {
    // The fender's outside runs along the arch, one thickness out.
    const normals = arch.slice(1).map((q, i) => {
      const len = Math.hypot(q.y - arch[i].y, q.z - arch[i].z);
      return { y: (q.z - arch[i].z) / len, z: -(q.y - arch[i].y) / len };
    });
    const rim = arch.map((p, i) => {
      const n0 = normals[Math.max(0, i - 1)];
      const n1 = normals[Math.min(normals.length - 1, i)];
      const k = FENDER_M / (1 + n0.y * n1.y + n0.z * n1.z);
      return { y: p.y + (n0.y + n1.y) * k, z: p.z + (n0.z + n1.z) * k };
    });
    const bottomY = arch[0].y;
    for (const side of [1, -1]) {
      const at = (x: number, p: ArchPoint): Vec3 => ({ x: x * side, y: p.y, z: p.z });
      for (let i = 0; i + 1 < arch.length; i++) {
        const [p, q, rp, rq] = [arch[i], arch[i + 1], rim[i], rim[i + 1]];
        const n = normals[i];
        quad([at(innerX, p), at(outerX, p), at(outerX, q), at(innerX, q)], { x: 0, y: -n.y, z: -n.z }, dark);
        quad([at(innerX, rp), at(outerX, rp), at(outerX, rq), at(innerX, rq)], { x: 0, y: n.y, z: n.z }, paint);
        quad([at(outerX, p), at(outerX, rp), at(outerX, rq), at(outerX, q)], { x: side, y: 0, z: 0 }, paint);
        quad([at(innerX, p), at(innerX, rp), at(innerX, rq), at(innerX, q)], { x: -side, y: 0, z: 0 }, paint);
        // The inner wall, in slices up from the bottom.
        const foot = (z: number): ArchPoint => ({ y: bottomY, z });
        if (Math.abs(q.z - p.z) > 1e-4) quad([at(innerX, foot(p.z)), at(innerX, p), at(innerX, q), at(innerX, foot(q.z))], { x: side, y: 0, z: 0 }, dark);
      }
    }
  }
}

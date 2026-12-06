import type { Mat4 } from '@metro/sim/engine/math';

/**
 * The 3D preview's camera: it orbits a point on the ground. `yaw` 0 looks
 * north (towards -z) like the plan, `pitch` is the angle above the ground,
 * `distance` the metres from the eye to the target.
 */
export interface OrbitView {
  x: number;
  z: number;
  yaw: number;
  pitch: number;
  distance: number;
}

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface Ray {
  origin: Point3;
  dir: Point3;
}

export const MIN_PITCH = 0.08;
export const MAX_PITCH = 1.52;
export const MIN_DISTANCE = 6;
export const MAX_DISTANCE = 2400;

/** The whole level in view, from the south, looking down at a slant. */
export function fitOrbit(halfExtent: number, fovDeg: number): OrbitView {
  const half = Math.tan((fovDeg * Math.PI) / 360);
  return { x: 0, z: 0, yaw: 0, pitch: 0.82, distance: clampDistance((halfExtent * 1.25) / half) };
}

export function orbitEye(v: OrbitView): Point3 {
  const flat = Math.cos(v.pitch) * v.distance;
  return { x: v.x + Math.sin(v.yaw) * flat, y: Math.sin(v.pitch) * v.distance, z: v.z + Math.cos(v.yaw) * flat };
}

/** Turns the view; dragging right turns the camera right (the city slides left). */
export function orbitBy(v: OrbitView, dYaw: number, dPitch: number): OrbitView {
  return { ...v, yaw: wrap(v.yaw + dYaw), pitch: Math.min(MAX_PITCH, Math.max(MIN_PITCH, v.pitch + dPitch)) };
}

/** `factor` < 1 moves in. */
export function zoomOrbit(v: OrbitView, factor: number): OrbitView {
  return { ...v, distance: clampDistance(v.distance * factor) };
}

/**
 * Slides the target over the ground so the city follows the pointer: a drag
 * of `dxPx, dyPx` on a viewport `heightPx` tall.
 */
export function panOrbit(v: OrbitView, dxPx: number, dyPx: number, heightPx: number, fovDeg: number): OrbitView {
  const mPerPx = (2 * v.distance * Math.tan((fovDeg * Math.PI) / 360)) / Math.max(1, heightPx);
  // Screen right and screen "up" projected on the ground.
  const rx = Math.cos(v.yaw);
  const rz = -Math.sin(v.yaw);
  const fx = -Math.sin(v.yaw);
  const fz = -Math.cos(v.yaw);
  const up = mPerPx / Math.max(0.2, Math.sin(v.pitch));
  return { ...v, x: v.x - rx * dxPx * mPerPx + fx * dyPx * up, z: v.z - rz * dxPx * mPerPx + fz * dyPx * up };
}

/** The ray from the eye through a point of the viewport (`ndc` -1..1, y up). */
export function viewRay(v: OrbitView, fovDeg: number, aspect: number, ndcX: number, ndcY: number): Ray {
  const eye = orbitEye(v);
  const f = normalize({ x: v.x - eye.x, y: -eye.y, z: v.z - eye.z });
  const r = normalize(cross(f, { x: 0, y: 1, z: 0 }));
  const u = cross(r, f);
  const t = Math.tan((fovDeg * Math.PI) / 360);
  const dir = normalize({
    x: f.x + ndcX * t * aspect * r.x + ndcY * t * u.x,
    y: f.y + ndcX * t * aspect * r.y + ndcY * t * u.y,
    z: f.z + ndcX * t * aspect * r.z + ndcY * t * u.z,
  });
  return { origin: eye, dir };
}

/** Where a ray meets the plane y = `height`; null when it points away from it. */
export function rayGround(ray: Ray, height = 0): { x: number; z: number; t: number } | null {
  if (Math.abs(ray.dir.y) < 1e-6) return null;
  const t = (height - ray.origin.y) / ray.dir.y;
  if (t <= 0) return null;
  return { x: ray.origin.x + ray.dir.x * t, z: ray.origin.z + ray.dir.z * t, t };
}

/** A world point in viewport pixels (y down); null behind the eye. */
export function projectPoint(viewProj: Mat4, p: Point3, width: number, height: number): { x: number; y: number } | null {
  const m = viewProj;
  const cx = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12];
  const cy = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13];
  const cw = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
  if (cw <= 1e-6) return null;
  return { x: ((cx / cw + 1) / 2) * width, y: ((1 - cy / cw) / 2) * height };
}

/** Pixels per metre at a distance from the eye, for picking things a few pixels wide. */
export function pxPerMetreAt(distance: number, heightPx: number, fovDeg: number): number {
  return heightPx / (2 * Math.max(0.01, distance) * Math.tan((fovDeg * Math.PI) / 360));
}

function clampDistance(d: number): number {
  return Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, d));
}

function wrap(a: number): number {
  const t = Math.PI * 2;
  return ((((a + Math.PI) % t) + t) % t) - Math.PI;
}

function cross(a: Point3, b: Point3): Point3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

function normalize(a: Point3): Point3 {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

import type { Point3 } from './orbit';

/**
 * The 3D preview's gizmo on the selected entity: an arrow along x (east),
 * an arrow along z (south), a ring to turn it (only for entities that turn),
 * and the centre square to drag it freely over the ground.
 */
export type GizmoPart = 'x' | 'z' | 'rotate' | 'free';

export interface GizmoLayout {
  center: Point3;
  /** Arrow length and ring radius, in metres. */
  size: number;
  canRotate: boolean;
}

/** Arrows are about this share of the camera distance, so the gizmo keeps its size on screen. */
export const GIZMO_SCALE = 0.11;
/** How close the pointer must come to a handle, in pixels. */
export const GIZMO_PICK_PX = 10;
const RING_SEGMENTS = 48;

export function gizmoLayout(x: number, z: number, cameraDistance: number, canRotate: boolean): GizmoLayout {
  return { center: { x, y: 0.4, z }, size: Math.max(2, cameraDistance * GIZMO_SCALE), canRotate };
}

/** Points along the ring, in order, closing back on the first. */
export function ringPoints(g: GizmoLayout): Point3[] {
  const r = g.size * 0.8;
  return Array.from({ length: RING_SEGMENTS + 1 }, (_, i) => {
    const a = (i / RING_SEGMENTS) * Math.PI * 2;
    return { x: g.center.x + Math.cos(a) * r, y: g.center.y, z: g.center.z + Math.sin(a) * r };
  });
}

export function arrowEnd(g: GizmoLayout, axis: 'x' | 'z'): Point3 {
  return axis === 'x' ? { x: g.center.x + g.size, y: g.center.y, z: g.center.z } : { x: g.center.x, y: g.center.y, z: g.center.z + g.size };
}

type Project = (p: Point3) => { x: number; y: number } | null;

/** The part of the gizmo under the pointer, if any. The centre wins, then the arrows, then the ring. */
export function hitGizmo(g: GizmoLayout, project: Project, px: number, py: number): GizmoPart | null {
  const c = project(g.center);
  if (!c) return null;
  if (Math.hypot(px - c.x, py - c.y) <= GIZMO_PICK_PX * 1.4) return 'free';
  let best: { part: GizmoPart; d: number } | null = null;
  for (const axis of ['x', 'z'] as const) {
    const e = project(arrowEnd(g, axis));
    if (!e) continue;
    const d = segmentDistance(px, py, c, e);
    if (d <= GIZMO_PICK_PX && (!best || d < best.d)) best = { part: axis, d };
  }
  if (best) return best.part;
  if (g.canRotate) {
    const pts = ringPoints(g).map(project);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a && b && segmentDistance(px, py, a, b) <= GIZMO_PICK_PX) return 'rotate';
    }
  }
  return null;
}

/** Where a drag of a part puts the entity's anchor, from the ground point under the pointer. */
export function dragTarget(
  part: 'x' | 'z' | 'free',
  start: { x: number; z: number },
  grab: { x: number; z: number },
  ground: { x: number; z: number },
): { x: number; z: number } {
  const dx = ground.x - grab.x;
  const dz = ground.z - grab.z;
  return {
    x: start.x + (part === 'z' ? 0 : dx),
    z: start.z + (part === 'x' ? 0 : dz),
  };
}

function segmentDistance(px: number, py: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / len2)) : 0;
  return Math.hypot(px - (a.x + vx * t), py - (a.y + vy * t));
}

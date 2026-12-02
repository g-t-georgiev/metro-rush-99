/**
 * The editor's 2D plan camera: a centre in world metres and a scale. Screen
 * x follows world x and screen y follows world z, so north (-z) is up, as on
 * the minimap.
 */
export interface PlanView {
  /** World point at the middle of the canvas. */
  cx: number;
  cz: number;
  /** Screen pixels per metre. */
  pxPerM: number;
  /** Canvas size in CSS pixels. */
  width: number;
  height: number;
}

export interface WorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export const MIN_PX_PER_M = 0.05;
export const MAX_PX_PER_M = 40;

export function worldToScreen(v: PlanView, x: number, z: number): { x: number; y: number } {
  return { x: v.width / 2 + (x - v.cx) * v.pxPerM, y: v.height / 2 + (z - v.cz) * v.pxPerM };
}

export function screenToWorld(v: PlanView, sx: number, sy: number): { x: number; z: number } {
  return { x: v.cx + (sx - v.width / 2) / v.pxPerM, z: v.cz + (sy - v.height / 2) / v.pxPerM };
}

/** Moves the view by a drag of `dx`, `dy` screen pixels: the world follows the pointer. */
export function panBy(v: PlanView, dx: number, dy: number): PlanView {
  return { ...v, cx: v.cx - dx / v.pxPerM, cz: v.cz - dy / v.pxPerM };
}

/** Zooms by `factor` keeping the world point under (`sx`, `sy`) where it is. */
export function zoomAt(v: PlanView, sx: number, sy: number, factor: number): PlanView {
  const pxPerM = clamp(v.pxPerM * factor, MIN_PX_PER_M, MAX_PX_PER_M);
  const anchor = screenToWorld(v, sx, sy);
  return {
    ...v,
    pxPerM,
    cx: anchor.x - (sx - v.width / 2) / pxPerM,
    cz: anchor.z - (sy - v.height / 2) / pxPerM,
  };
}

/** A view of `width`×`height` pixels showing all of `b` with `paddingPx` to spare. */
export function fitView(width: number, height: number, b: WorldBounds, paddingPx = 24): PlanView {
  const w = Math.max(b.maxX - b.minX, 1);
  const d = Math.max(b.maxZ - b.minZ, 1);
  const pxPerM = clamp(
    Math.min((width - paddingPx * 2) / w, (height - paddingPx * 2) / d),
    MIN_PX_PER_M,
    MAX_PX_PER_M,
  );
  return { cx: (b.minX + b.maxX) / 2, cz: (b.minZ + b.maxZ) / 2, pxPerM, width, height };
}

/** Same view, new canvas size: the centre and scale stay. */
export function resizeView(v: PlanView, width: number, height: number): PlanView {
  return { ...v, width, height };
}

/** The world rectangle the view shows. */
export function visibleBounds(v: PlanView): WorldBounds {
  const a = screenToWorld(v, 0, 0);
  const b = screenToWorld(v, v.width, v.height);
  return { minX: a.x, maxX: b.x, minZ: a.z, maxZ: b.z };
}

/** A round grid spacing in metres (1, 2 or 5 × 10ⁿ) whose lines are at least `minPx` apart. */
export function gridStep(pxPerM: number, minPx = 48): number {
  const raw = minPx / pxPerM;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

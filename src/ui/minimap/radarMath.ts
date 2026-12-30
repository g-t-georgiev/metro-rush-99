/**
 * Heading-up radar projection for the minimap. World X/Z (metres) map to
 * screen pixels with the player at the centre and their forward direction
 * pointing up, so the map turns around the player instead of the arrow.
 *
 * Heading follows the telemetry convention: 0 = facing -Z (map north),
 * increasing clockwise when seen from above.
 */
export interface RadarView {
  /** Player position in world metres. */
  centerX: number;
  centerZ: number;
  headingRad: number;
  /** Screen centre and radius of the radar disc, in pixels. */
  cx: number;
  cy: number;
  radiusPx: number;
  pxPerMeter: number;
}

export interface RadarPoint {
  x: number;
  y: number;
}

/** World point → screen pixel. */
export function projectToRadar(view: RadarView, wx: number, wz: number): RadarPoint {
  const dx = wx - view.centerX;
  const dz = wz - view.centerZ;
  const c = Math.cos(view.headingRad);
  const s = Math.sin(view.headingRad);
  // Rotate by -heading so the player's forward (sin h, -cos h) lands on screen up (0, -1).
  return {
    x: view.cx + (dx * c + dz * s) * view.pxPerMeter,
    y: view.cy + (-dx * s + dz * c) * view.pxPerMeter,
  };
}

export function isInsideRadar(view: RadarView, p: RadarPoint, marginPx = 0): boolean {
  return Math.hypot(p.x - view.cx, p.y - view.cy) <= view.radiusPx - marginPx;
}

/**
 * Pull a point that falls outside the disc back onto its rim (inset by
 * `insetPx`), keeping its direction from the centre. `angleRad` is that
 * direction in screen space (0 = right, clockwise positive) for drawing an
 * arrow that points toward the off-map target.
 */
export function pinToRim(view: RadarView, p: RadarPoint, insetPx: number): RadarPoint & { angleRad: number; pinned: boolean } {
  const dx = p.x - view.cx;
  const dy = p.y - view.cy;
  const dist = Math.hypot(dx, dy);
  const angleRad = Math.atan2(dy, dx);
  const limit = view.radiusPx - insetPx;
  if (dist <= limit) return { x: p.x, y: p.y, angleRad, pinned: false };
  return { x: view.cx + Math.cos(angleRad) * limit, y: view.cy + Math.sin(angleRad) * limit, angleRad, pinned: true };
}

/** Where map north sits on the rim. */
export function northOnRim(view: RadarView, insetPx: number): RadarPoint {
  const r = view.radiusPx - insetPx;
  return { x: view.cx - Math.sin(view.headingRad) * r, y: view.cy - Math.cos(view.headingRad) * r };
}

/** Shortest signed turn from `from` to `to`, in (-π, π]. */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

/** From the center to the rim, m: standing, and at speed. */
export const RADAR_RANGE_M = { near: 110, far: 200 } as const;

/** Metres from centre to rim: zooms out with speed so you see further ahead when fast. */
export function radarRangeMeters(speedKmh: number): number {
  const t = Math.min(1, Math.max(0, speedKmh / 160));
  return RADAR_RANGE_M.near + t * (RADAR_RANGE_M.far - RADAR_RANGE_M.near);
}

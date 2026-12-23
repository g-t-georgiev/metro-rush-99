/**
 * Where the rear-view mirror sits, in fractions of the game canvas from its
 * top-left: centred, just under the header row. Shared by the renderer (which
 * draws the view) and the HUD (which draws the frame around it).
 */
export const MIRROR_RECT = { x: 0.38, y: 0.088, w: 0.24, h: 0.11 } as const;

/** Exact inner glass cutout inside the tapered SVG housing (10..390, 7..92 of 400x100). */
export const MIRROR_INNER_RECT = {
  x: MIRROR_RECT.x + (MIRROR_RECT.w * 10) / 400,
  y: MIRROR_RECT.y + (MIRROR_RECT.h * 7) / 100,
  w: (MIRROR_RECT.w * 380) / 400,
  h: (MIRROR_RECT.h * 85) / 100,
} as const;

/** Below this canvas width (CSS px) the mirror is skipped: the HUD needs the room. */
export const MIRROR_MIN_CSS_WIDTH = 640;

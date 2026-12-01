/**
 * Where the rear-view mirror sits, in fractions of the game canvas from its
 * top-left: centred, just under the header row. Shared by the renderer (which
 * draws the view) and the HUD (which draws the frame around it).
 */
export const MIRROR_RECT = { x: 0.37, y: 0.105, w: 0.26, h: 0.11 } as const;

/** Below this canvas width (CSS px) the mirror is skipped: the HUD needs the room. */
export const MIRROR_MIN_CSS_WIDTH = 640;

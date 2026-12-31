/**
 * Where the rear-view mirror sits. The HUD draws its frame in the place that
 * `hudLayout` gives it and publishes the glass as fractions of the canvas in `mirrorView`, where the
 * renderer draws the view.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The glass keeps this far off the frame's edge, as the frame has round corners and the glass has not, px. */
const EDGE_PX = 3;

/** The glass inside the frame, as fractions of the canvas. */
export function mirrorGlass(frame: Readonly<Rect>, width: number, height: number): Rect {
  return {
    x: (frame.x + EDGE_PX) / width,
    y: (frame.y + EDGE_PX) / height,
    w: (frame.w - 2 * EDGE_PX) / width,
    h: (frame.h - 2 * EDGE_PX) / height,
  };
}

/** The glass on screen now; null while the HUD shows no mirror (then the view isn't drawn either). */
export const mirrorView: { glass: Rect | null } = { glass: null };

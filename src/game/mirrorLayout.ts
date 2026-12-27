/**
 * Where the rear-view mirror sits. The HUD measures the room it has (below the
 * header, between the minimap and the mission card), draws the frame there and
 * publishes the glass as fractions of the canvas in `mirrorView`, where the
 * renderer draws the view.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Everything in CSS pixels from the canvas' top-left. */
export interface MirrorRoom {
  width: number;
  height: number;
  /** Bottom of the header row. */
  top: number;
  /** Right edge of what stands left of the mirror, and left edge of what stands right of it. */
  left: number;
  right: number;
}

const GAP_PX = 10;
const MAX_WIDTH_PX = 460;
/** Narrower than this shows nothing useful: no mirror. */
const MIN_WIDTH_PX = 170;
const ASPECT = 4;
/** Most of the screen's height the mirror may take. */
const MAX_HEIGHT_SHARE = 0.13;

/** The mirror's housing, centred on the screen, or null when there is no room for one. */
export function mirrorFrame(room: Readonly<MirrorRoom>): Rect | null {
  const mid = room.width / 2;
  const half = Math.min(mid - room.left, room.right - mid) - GAP_PX;
  const w = Math.floor(Math.min(MAX_WIDTH_PX, half * 2, room.height * MAX_HEIGHT_SHARE * ASPECT));
  if (w < MIN_WIDTH_PX) return null;
  return { x: mid - w / 2, y: room.top + GAP_PX, w, h: w / ASPECT };
}

/** The glass inside the housing (10..390 by 7..92 of its 400x100 drawing), as fractions of the canvas. */
export function mirrorGlass(frame: Readonly<Rect>, width: number, height: number): Rect {
  return {
    x: (frame.x + frame.w * 0.025) / width,
    y: (frame.y + frame.h * 0.07) / height,
    w: (frame.w * 0.95) / width,
    h: (frame.h * 0.85) / height,
  };
}

/** The glass on screen now; null while the HUD shows no mirror (then the view isn't drawn either). */
export const mirrorView: { glass: Rect | null } = { glass: null };

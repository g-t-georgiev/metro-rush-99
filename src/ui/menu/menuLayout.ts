import type { Stage } from '../stage';

type Screen = Readonly<Pick<Stage, 'width' | 'height' | 'safe'>>;

/** A screen lower than this is a phone's: slimmer header, less room round things. */
const PHONE_HEIGHT_PX = 520;
/** Most of the width the map takes beside the events, and most of the height above them. */
const MAP_WIDTH_SHARE = 0.6;
const MAP_HEIGHT_SHARE = 0.55;

export const isLowScreen = (s: Screen) => s.height < PHONE_HEIGHT_PX;
export const menuHeaderPx = (s: Screen) => (isLowScreen(s) ? 48 : 60);

/** The map page: a square map with the events beside it, or under it on a screen that is taller than wide. */
export function mapPageLayout(s: Screen): { beside: boolean; pad: number; mapPx: number } {
  const pad = isLowScreen(s) ? 6 : 16;
  const w = s.width - s.safe.left - s.safe.right - 2 * pad;
  const h = s.height - s.safe.top - s.safe.bottom - menuHeaderPx(s) - 2 * pad;
  const beside = s.width >= s.height;
  return { beside, pad, mapPx: Math.floor(beside ? Math.min(h, w * MAP_WIDTH_SHARE) : Math.min(w, h * MAP_HEIGHT_SHARE)) };
}

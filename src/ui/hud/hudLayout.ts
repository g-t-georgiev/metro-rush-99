import { mirrorFrame, type Rect } from '../../game/mirrorLayout';

/**
 * Where everything on the driving screen goes, in CSS pixels. One pure
 * calculation for every screen: the canvas painter, the map, the mirror, the
 * touch buttons and the notices all take their place from it, so nothing can
 * end up on top of something else. Drawn for 1280x720 (desktop) and 844x390
 * (touch, landscape) and scaled from there.
 */
export interface HudScreen {
  width: number;
  height: number;
  touch: boolean;
  /** Parts of the screen under a notch, rounded corner or system bar. */
  safe: { top: number; right: number; bottom: number; left: number };
}

export type HudButton = 'steerLeft' | 'steerRight' | 'brake' | 'gas' | 'slide' | 'nitro' | 'horn' | 'rewind' | 'shiftDown' | 'shiftUp' | 'signalLeft' | 'signalRight';

export interface HudLayout {
  touch: boolean;
  scale: number;
  /** Place, lap, checkpoint: labels over values, left to right. */
  stats: Rect;
  /** The next checkpoint's name and distance, and a warning line under it unless that has a place of its own. */
  target: Rect;
  /** Phones: the warning, centered under the target line. */
  warning: Rect | null;
  time: Rect;
  /** Seconds to the cars beside the player and to the run to beat: in a line, or one over the other where it is narrow. */
  gaps: Rect;
  map: Rect;
  /** The map data credit. */
  credit: Rect;
  mirror: Rect | null;
  /** Rev curve, gear and speed. */
  drive: Rect;
  /** Damage, N2O and engine trouble. */
  bars: Rect;
  /** The buttons for the map and the menu, top right. */
  mapButton: Rect;
  menu: Rect;
  /** Touch screens: the button for the race standings. */
  rivals: Rect | null;
  /** The race standings, with room for a full grid. On touch screens they open over the rest, until the next touch. */
  standings: Rect;
  standingsRow: { h: number; gap: number; font: number };
  /** Mission messages with buttons and the online race; on touch screens they share `notices`. */
  events: Rect | null;
  /** Phones: a street racer's offer, a line over a button, above the horn. */
  offer: Rect | null;
  notices: Rect;
  /** Phones: the messages' room while there is no offer, down to the goals. */
  tallNotices: Rect | null;
  buttons: Record<HudButton, Rect> | null;
  /** What the frames cost, for who has switched it on. */
  frames: Rect;
  /** Text sizes, px. */
  font: { label: number; value: number; gear: number; speed: number; unit: number; small: number };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** A full race grid (the server's `MAX_ROOM_PEERS`). */
export const MAX_RACERS = 8;
const STANDINGS_GAP = 2;
/** On wider screens than this the HUD keeps to the middle, where the eyes are. */
const MAX_ASPECT = 2.2;

const right = (r: Rect) => r.x + r.w;
const bottom = (r: Rect) => r.y + r.h;

export function hudLayout(screen: Readonly<HudScreen>): HudLayout {
  if (!screen.touch) return desktop(screen);
  return screen.width >= screen.height ? landscapeTouch(screen) : uprightTouch(screen);
}

/** The usable area: inside the safe insets, and not wider than `MAX_ASPECT`. */
function area({ width, height, safe }: Readonly<HudScreen>): { l: number; r: number; t: number; b: number } {
  const spare = Math.max(0, width - height * MAX_ASPECT) / 2;
  return { l: Math.max(safe.left, spare), r: width - Math.max(safe.right, spare), t: safe.top, b: height - safe.bottom };
}

function desktop(screen: Readonly<HudScreen>): HudLayout {
  const { width: W, height: H } = screen;
  const s = clamp(Math.min(W / 1280, H / 720), 0.6, 2.5);
  const a = area(screen);
  const x0 = a.l + 36 * s;
  const x1 = a.r - 36 * s;
  const top = a.t + 30 * s;
  const base = a.b - 32 * s;

  const menu: Rect = { x: x1 - 116 * s, y: top, w: 116 * s, h: 36 * s };
  const mapButton: Rect = { x: menu.x - 8 * s - 98 * s, y: top, w: 98 * s, h: 36 * s };
  const time: Rect = { x: x1 - 170 * s, y: top + 46 * s, w: 170 * s, h: 78 * s };
  // The mirror goes between the read-outs, or under them where that leaves too little room.
  const beside = mirrorFrame({ width: W, height: H, top: top - 10, left: x0 + 330 * s, right: mapButton.x });
  const target: Rect = { x: x0, y: top + 84 * s, w: 0, h: 52 * s };
  const gaps: Rect = { x: x0, y: bottom(target), w: 0, h: 24 * s };
  const mirror = beside ?? mirrorFrame({ width: W, height: H, top: bottom(gaps), left: x0, right: x1 });
  const stats: Rect = { x: x0, y: top, w: (beside ? beside.x : mapButton.x) - 12 * s - x0, h: 78 * s };
  target.w = gaps.w = stats.w;

  const map: Rect = { x: x0, y: base - 200 * s, w: 200 * s, h: 200 * s };
  const drive: Rect = { x: x1 - 300 * s, y: base - 176 * s, w: 300 * s, h: 176 * s };
  const barsH = 106 * s;
  const bars: Rect = { x: a.r - 372 * s - 110 * s, y: a.b - 34 * s - barsH, w: 110 * s, h: barsH };
  if (bars.x < right(map) + 12 * s) {
    bars.x = x1 - bars.w;
    bars.y = drive.y - 8 * s - barsH;
  }
  const credit: Rect = { x: x0, y: base + 4, w: Math.min(bars.x, drive.x) - 12 * s - x0, h: 32 * s - 5 };

  // Under the checkpoint, or under the mirror where that is under the checkpoint.
  const standingsTop = (beside ? bottom(gaps) : bottom(mirror ?? gaps)) + 10 * s;
  const rowH = Math.min(26 * s, (map.y - 10 * s - standingsTop) / MAX_RACERS - STANDINGS_GAP);
  const standings: Rect = { x: x0, y: standingsTop, w: 220 * s, h: MAX_RACERS * (rowH + STANDINGS_GAP) };
  const standingsRow = { h: rowH, gap: STANDINGS_GAP, font: Math.min(17 * s, rowH * 0.68) };

  const lowest = Math.min(map.y, drive.y, bars.y) - 10 * s;
  const eventsTop = beside ? bottom(time) + 10 * s : bottom(mirror ?? gaps) + 10 * s;
  const events: Rect = { x: x1 - 300 * s, y: eventsTop, w: 300 * s, h: Math.max(0, (beside ? Math.min(drive.y, bars.y) - 10 * s : (eventsTop + lowest) / 2) - eventsTop) };
  const mid = W / 2;
  const half = Math.min(280 * s, events.x - mid - 12 * s, mid - right(standings) - 12 * s);
  const noticesTop = Math.max(bottom(gaps), mirror ? bottom(mirror) : 0) + 12 * s;
  const notices: Rect =
    beside && half >= 110
      ? { x: mid - half, y: noticesTop, w: half * 2, h: lowest - noticesTop }
      : { x: right(standings) + 12 * s, y: bottom(events) + 8 * s, w: x1 - right(standings) - 12 * s, h: lowest - bottom(events) - 8 * s };

  const frames: Rect = { x: right(map) + 12 * s, y: base - Math.max(56, 60 * s), w: Math.min(220 * s, bars.x - 24 * s - right(map)), h: Math.max(56, 60 * s) };
  const font = { label: 20 * s, value: 52 * s, gear: 44 * s, speed: 116 * s, unit: 24 * s, small: 20 * s };
  return { touch: false, scale: s, stats, target, warning: null, offer: null, tallNotices: null, time, gaps, map, credit, mirror, drive, bars, mapButton, menu, rivals: null, standings, standingsRow, events, notices, buttons: null, frames, font };
}

/** A square measured from the usable area's right (or left) and bottom (or top) edges. */
type Corner = { size: number; left?: number; right?: number; top?: number; bottom?: number };

/** The smallest square a finger hits without looking. */
export const MIN_TOUCH_PX = 44;

/** A touch button: never smaller than a finger needs, growing away from its edge and evenly to both sides. */
function place(a: ReturnType<typeof area>, s: number, c: Corner): Rect {
  const w = Math.max(MIN_TOUCH_PX, c.size * s);
  const more = (w - c.size * s) / 2;
  return {
    x: c.left !== undefined ? a.l + c.left * s - more : a.r - c.right! * s - w + more,
    y: c.top !== undefined ? a.t + c.top * s : a.b - c.bottom! * s - w,
    w,
    h: w,
  };
}

const PEDALS: Record<HudButton, Corner> = {
  steerLeft: { size: 72, left: 24, bottom: 20 },
  steerRight: { size: 72, left: 108, bottom: 20 },
  shiftDown: { size: 44, left: 38, bottom: 102 },
  shiftUp: { size: 44, left: 122, bottom: 102 },
  gas: { size: 84, right: 20, bottom: 20 },
  brake: { size: 64, right: 116, bottom: 20 },
  slide: { size: 52, right: 116, bottom: 102 },
  nitro: { size: 64, right: 30, bottom: 112 },
  horn: { size: 44, right: 192, bottom: 20 },
  rewind: { size: 44, right: 20, top: 72 },
  signalLeft: { size: 44, left: 38, bottom: 156 },
  signalRight: { size: 44, left: 122, bottom: 156 },
};

function touchButtons(a: ReturnType<typeof area>, s: number, corners: Record<HudButton, Corner>): Record<HudButton, Rect> {
  const buttons = Object.fromEntries(Object.entries(corners).map(([k, c]) => [k, place(a, s, c)])) as Record<HudButton, Rect>;
  // Over the gears, which grow upward on small screens.
  for (const b of [buttons.signalLeft, buttons.signalRight]) b.y = Math.min(b.y, buttons.shiftUp.y - 8 * s - b.h);
  return buttons;
}

const touchFont = (s: number) => ({ label: 15 * s, value: 30 * s, gear: 26 * s, speed: 52 * s, unit: 14 * s, small: 14 * s });

/** To the left of its button, over whatever is there: it is only up for a glance. */
function touchStandings(a: ReturnType<typeof area>, s: number, button: Rect): Pick<HudLayout, 'standings' | 'standingsRow'> {
  const w = 186 * s;
  const row = { h: 22 * s, gap: STANDINGS_GAP, font: 14 * s };
  return { standings: { x: Math.max(a.l, button.x - 8 * s - w), y: button.y, w, h: MAX_RACERS * (row.h + STANDINGS_GAP) }, standingsRow: row };
}

function landscapeTouch(screen: Readonly<HudScreen>): HudLayout {
  const { width: W, height: H } = screen;
  const s = clamp(Math.min(W / 844, H / 390), 0.67, 1.6);
  const a = area(screen);
  const x0 = a.l + 24 * s;
  const map: Rect = { x: x0, y: a.t + 14 * s, w: 96 * s, h: 96 * s };
  const menu = place(a, s, { size: 44, right: 20, top: 14 });
  const mapButton: Rect = { ...menu, x: menu.x - 8 * s - menu.w };
  const rivals: Rect = { ...menu, x: mapButton.x - 8 * s - menu.w };
  const drive: Rect = { x: a.r - 234 * s, y: bottom(menu) + 4 * s, w: 152 * s, h: 98 * s };
  const buttons = touchButtons(a, s, PEDALS);
  buttons.rewind.y = Math.max(buttons.rewind.y, bottom(menu) + 4);

  const gaps: Rect = { x: x0, y: bottom(map) + 3 * s, w: map.w, h: 51 * s };

  // Along the bottom edge, between the arrows and the horn: the goals, then the clock.
  const time: Rect = { x: buttons.horn.x - 100 * s, y: a.b - 70 * s, w: 92 * s, h: 48 * s };
  const goalsX = right(buttons.steerRight) + 20 * s;
  const stats: Rect = { x: goalsX, y: time.y, w: time.x - 12 * s - goalsX, h: 48 * s };
  const credit: Rect = { x: x0, y: a.b - 17 * s, w: buttons.horn.x - x0, h: 14 * s };

  // From the top edge down the middle: the mirror, where to go, what to look out for, then messages.
  const mirror = mirrorFrame({ width: W, height: H, top: a.t - 2, left: right(map), right: drive.x });
  const mid = W / 2;
  const line = 19 * s;
  const targetX = mirror ? mirror.x + 8 : right(map) + 12 * s;
  const target: Rect = { x: targetX, y: (mirror ? bottom(mirror) : a.t + 8 * s) + 6 * s, w: drive.x - 12 * s - targetX, h: line };
  const half = Math.min(drive.x - 12 * s - mid, mid - right(buttons.signalRight) - 12 * s);
  const warning: Rect = { x: mid - half, y: bottom(target), w: half * 2, h: line };

  const offerTop = buttons.horn.y - 8 * s - MIN_TOUCH_PX - 24 * s;
  const offerW = Math.min(260 * s, right(buttons.horn) - right(buttons.signalRight) - 12 * s);
  const offer: Rect = { x: right(buttons.horn) - offerW, y: offerTop, w: offerW, h: MIN_TOUCH_PX + 24 * s };
  const ny = bottom(warning) + 6 * s;
  const notices: Rect = { x: warning.x, y: ny, w: warning.w, h: offer.y - 6 * s - ny };
  const tallNotices: Rect = { ...notices, h: Math.min(stats.y, buttons.horn.y) - 6 * s - ny };
  const bars: Rect = { x: drive.x, y: bottom(drive) + 4 * s, w: Math.min(drive.w, buttons.nitro.x - 8 * s - drive.x), h: 46 * s };
  // Beside the map, or on small phones without a mirror under it.
  const frames: Rect = mirror
    ? { x: right(map) + 6 * s, y: map.y, w: Math.min(190 * s, mirror.x - right(map) - 12 * s), h: Math.min(60 * s, warning.y - map.y - 2) }
    : { x: x0, y: bottom(gaps), w: right(buttons.shiftUp) - x0, h: buttons.signalLeft.y - bottom(gaps) - 2 };
  return { touch: true, scale: s, stats, target, warning, time, gaps, map, credit, mirror, drive, bars, mapButton, menu, rivals, ...touchStandings(a, s, rivals), events: null, offer, notices, tallNotices, buttons, frames, font: touchFont(s) };
}

/** A phone or tablet held upright: the read-outs in rows, the pedals in the corners. */
function uprightTouch(screen: Readonly<HudScreen>): HudLayout {
  const { width: W, height: H } = screen;
  const s = clamp(Math.min(W / 390, H / 844), 0.67, 1.6);
  const a = area(screen);
  const x0 = a.l + 16 * s;
  const x1 = a.r - 16 * s;
  const map: Rect = { x: x0, y: a.t + 14 * s, w: 96 * s, h: 96 * s };
  const small = Math.max(MIN_TOUCH_PX, 44 * s);
  const menu: Rect = { x: x1 - small, y: a.t + 14 * s, w: small, h: small };
  const mapButton: Rect = { ...menu, x: menu.x - 8 * s - small };
  const rivals: Rect = { ...menu, x: mapButton.x - 8 * s - small };
  const drive: Rect = { x: x1 - 152 * s, y: bottom(menu) + 8 * s, w: 152 * s, h: 98 * s };
  const row = Math.max(bottom(map), bottom(drive)) + 8 * s;
  const time: Rect = { x: x1 - 110 * s, y: row, w: 110 * s, h: 48 * s };
  const stats: Rect = { x: x0, y: row, w: time.x - 12 * s - x0, h: 48 * s };
  const target: Rect = { x: x0, y: bottom(stats) + 4 * s, w: x1 - x0, h: 38 * s };
  const gaps: Rect = { x: x0, y: bottom(target), w: target.w, h: 19 * s };
  const mirror = mirrorFrame({ width: W, height: H, top: bottom(gaps) - 4, left: x0, right: x1 });
  const bars: Rect = { x: x1 - 152 * s, y: (mirror ? bottom(mirror) : bottom(gaps)) + 8 * s, w: 152 * s, h: 58 * s };
  const buttons = touchButtons(a, s, { ...PEDALS, steerLeft: { size: 72, left: 16, bottom: 24 }, steerRight: { size: 72, left: 96, bottom: 24 }, horn: { size: 44, right: 176, bottom: 116 } });
  buttons.horn.x = Math.min(buttons.horn.x, buttons.slide.x - buttons.horn.w - 4);
  buttons.rewind = { x: (right(map) + drive.x - small) / 2, y: drive.y, w: small, h: small };
  const frames: Rect = { x: x0, y: bottom(map) + 3 * s, w: buttons.rewind.x - 6 * s - x0, h: row - bottom(map) - 5 * s };
  const ny = bottom(bars) + 8 * s;
  const notices: Rect = { x: x0, y: ny, w: x1 - x0, h: Math.min(buttons.nitro.y, buttons.signalRight.y) - 8 * s - ny };
  const credit: Rect = { x: x0, y: a.b - 17 * s, w: x1 - x0, h: 14 * s };
  return { touch: true, scale: s, stats, target, warning: null, offer: null, tallNotices: null, time, gaps, map, credit, mirror, drive, bars, mapButton, menu, rivals, ...touchStandings(a, s, rivals), events: null, notices, buttons, frames, font: touchFont(s) };
}

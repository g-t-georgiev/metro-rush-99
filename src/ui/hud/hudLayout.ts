import type { Rect } from '../../game/mirrorLayout';

/**
 * Where everything on the driving screen goes, in CSS pixels. One pure
 * calculation for every screen: the canvas painter, the map, the mirror, the
 * touch buttons and the notices all take their place from it, so nothing can
 * end up on top of something else. Each element keeps its place whether it
 * shows or not. Drawn for 1280x720 (desktop), 1180x820 (tablet) and 956x440
 * (phone) and scaled from there, texts between a smallest and a largest size.
 */
export interface HudScreen {
  width: number;
  height: number;
  touch: boolean;
  /** Parts of the screen under a notch, rounded corner or system bar. */
  safe: { top: number; right: number; bottom: number; left: number };
  /** The touch buttons for gears or signals are in use; without them small phones have more room in the middle. */
  gears?: boolean;
}

export type HudButton = 'steerLeft' | 'steerRight' | 'brake' | 'gas' | 'slide' | 'nitro' | 'horn' | 'rewind' | 'shiftDown' | 'shiftUp' | 'signalLeft' | 'signalRight';

export interface HudLayout {
  touch: boolean;
  scale: number;
  /** Place, lap, checkpoint: labels over values. */
  stats: Rect;
  /** The next checkpoint's name and distance. */
  target: Rect;
  /** The run to beat. */
  gaps: Rect;
  /** The side those three are lined up on. */
  infoAlign: 'left' | 'right';
  /** One line over the messages: police, wrong way. */
  warning: Rect;
  /** The event's clock, at the bottom center. */
  time: Rect;
  map: Rect;
  mirror: Rect;
  /** The gauge: revs with N2O over them, gear and speed. */
  drive: Rect;
  /** Damage and engine trouble, one row. */
  bars: Rect;
  /** The buttons for the map and the menu, top right. */
  mapButton: Rect;
  menu: Rect;
  /** The race standings: `rows` of them, round the player if not everybody fits. */
  standings: Rect;
  standingsRow: { h: number; gap: number; font: number; rows: number };
  /** Mission messages with buttons, the online race and whoever can be raced; phones show those in `notices`. */
  events: Rect | null;
  /** Phones: whoever can be raced, in the place of the clock, as there are none during an event. */
  offer: Rect | null;
  notices: Rect;
  buttons: Record<HudButton, Rect> | null;
  /** Touch screens: the bar of switches over the steering. */
  tools: Rect | null;
  /** What the frames cost, for who has switched it on. */
  frames: Rect;
  /** Where the camera sits in the screen. */
  cameras: Rect[];
  /** Text sizes, px. */
  font: { label: number; value: number; line: number; msg: number; clock: number };
}

type Font = HudLayout['font'] & { row: number };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** A full race grid (the server's `MAX_ROOM_PEERS`). */
export const MAX_RACERS = 8;
/** Where not everybody fits, this many are enough: the player with two ahead and two behind. */
const FEW_RACERS = 5;
const ROW_GAP = 2;
/** On wider screens than this the HUD keeps to the middle, where the eyes are. */
const MAX_ASPECT = 2.2;
/** A touch screen with a shorter side than this is a phone's. */
const TABLET_MIN_SIDE_PX = 600;
/** The smallest button drawn; a finger may miss it by a little (`.hud-touch`). */
export const MIN_TOUCH_PX = 30;
/** Buttons the player moves keep this far from a phone's edge. */
const PHONE_EDGE_PX = 6;

const right = (r: Rect) => r.x + r.w;
const bottom = (r: Rect) => r.y + r.h;
/** Label over value. */
const readoutH = (f: Readonly<Font>, value = f.value) => f.label * 1.15 + value * 1.12;
const LINE = 1.4;

export function hudLayout(screen: Readonly<HudScreen>): HudLayout {
  if (!screen.touch) return desktop(screen);
  if (screen.width < screen.height) return uprightTouch(screen);
  return isPhoneScreen(screen) ? phone(screen) : tablet(screen);
}

const isPhoneScreen = ({ width, height, touch }: Readonly<HudScreen>) => touch && width >= height && height < TABLET_MIN_SIDE_PX;

/** Where touch buttons may be put: phones use the strips beside the camera too, all but the camera itself. */
export function buttonArea(screen: Readonly<HudScreen>): { l: number; r: number; t: number; b: number } {
  const { width, height, safe } = screen;
  if (isPhoneScreen(screen)) return { l: PHONE_EDGE_PX, r: width - PHONE_EDGE_PX, t: safe.top, b: height - PHONE_EDGE_PX };
  return { l: safe.left, r: width - safe.right, t: safe.top, b: height - safe.bottom };
}

/** Which rows of the standings show where only `room` of them fit: the player with as many ahead as behind. */
export function rowsAround(count: number, me: number, room: number): [from: number, to: number] {
  const shown = Math.min(count, room);
  const from = clamp(Math.max(0, me) - Math.floor(shown / 2), 0, count - shown);
  return [from, from + shown];
}

/** Stats, next stop and best run under one another. */
function info(x: number, y: number, w: number, f: Readonly<Font>, gap: number): Pick<HudLayout, 'stats' | 'target' | 'gaps'> {
  const stats: Rect = { x, y, w, h: readoutH(f) };
  const target: Rect = { x, y: bottom(stats) + gap, w, h: f.line * LINE };
  return { stats, target, gaps: { ...target, y: bottom(target) } };
}

/** The whole grid where it fits, else a few; from `y` down to `to` at most. */
function standings(x: number, y: number, w: number, to: number, f: Readonly<Font>): Pick<HudLayout, 'standings' | 'standingsRow'> {
  const h = f.row * 1.5;
  const all = Math.floor((to - y + ROW_GAP) / (h + ROW_GAP));
  const rows = all >= MAX_RACERS ? MAX_RACERS : Math.max(1, Math.min(FEW_RACERS, all));
  return { standings: { x, y, w, h: rows * (h + ROW_GAP) - ROW_GAP }, standingsRow: { h, gap: ROW_GAP, font: f.row, rows } };
}

/** The warning's line on top of the messages' room. */
function messages(x: number, y: number, w: number, to: number, f: Readonly<Font>): Pick<HudLayout, 'warning' | 'notices'> {
  const warning: Rect = { x, y, w, h: f.msg * 1.66 };
  const top = bottom(warning) + 5;
  return { warning, notices: { x, y: top, w, h: to - top } };
}

const sizes = (s: number) => (px: number, lo: number, hi: number) => clamp(px * s, lo, hi);

function desktop({ width: W, height: H, safe }: Readonly<HudScreen>): HudLayout {
  // A window narrower than a small one shrinks on, or the map, the clock and the gauge would not fit beside each other.
  const s = Math.min(clamp(Math.min(W / 1280, H / 720), 0.78, 2.4), (0.78 * W) / 600);
  const spare = Math.max(0, W - H * MAX_ASPECT) / 2;
  const g = 8 * s;
  const l = Math.max(spare, safe.left) + 18 * s;
  const r = W - Math.max(spare, safe.right) - 18 * s;
  const t = safe.top + 16 * s;
  const b = H - safe.bottom - 16 * s;
  const mid = W / 2;
  const f = sizes(s);
  const font: Font = { label: f(15, 12, 36), value: f(31, 24, 75), line: f(16.5, 13, 40), row: f(15.5, 12.5, 37), msg: f(16, 13, 38), clock: Math.min(f(54, 40, 130), W / 17.4) };

  const bh = f(36, 30, 86);
  const menuW = Math.max(114 * s, 88);
  const mapW = Math.max(96 * s, 74);
  const menu: Rect = { x: r - menuW, y: t, w: menuW, h: bh };
  const mapButton: Rect = { x: menu.x - g - mapW, y: t, w: mapW, h: bh };
  const mirror: Rect = { x: mid - 160 * s, y: t, w: 320 * s, h: 80 * s };
  // In a narrow window the mirror goes under the rest of the top row.
  const narrow = right(mirror) + g > mapButton.x;
  const lines = info(l, t, Math.min(330 * s, (narrow ? mapButton.x : mirror.x) - g - l), font, 4 * s);
  if (narrow) mirror.y = bottom(lines.gaps) + g;
  const under = narrow ? bottom(mirror) + g : 0;

  // The bottom edge is one line: the small map, the clock, and the gauge with the damage row on top of it.
  const map: Rect = { x: l, y: b - 200 * s, w: 200 * s, h: 200 * s };
  const drive: Rect = { x: r - 288.5 * s, y: b - 179 * s, w: 288.5 * s, h: 179 * s };
  const bars: Rect = { ...drive, y: drive.y - 21 * s, h: 17 * s };
  const half = Math.min(115 * s, mid - right(map) - g, drive.x - g - mid);
  const clockH = readoutH(font, font.clock);
  const time: Rect = { x: mid - half, y: b - clockH, w: half * 2, h: clockH };

  const rivals = standings(l, Math.max(bottom(lines.gaps) + g, under), Math.max(230 * s, 150), map.y - g * 2, font);
  const eventsW = Math.max((W < 1100 ? 290 : 350) * s, 200);
  const eventsTop = Math.max(t + bh + g * 1.5, under);
  const eventsBottom = narrow ? (eventsTop + bars.y) / 2 : bars.y - g * 1.5;
  const events: Rect = { x: r - eventsW, y: eventsTop, w: eventsW, h: eventsBottom - eventsTop };
  const wordsTop = bottom(mirror) + g;
  const reach = bottom(lines.gaps) > wordsTop ? Math.min(190 * s, mid - right(lines.gaps) - g) : 190 * s;
  const words = narrow
    ? messages(right(rivals.standings) + g, bottom(events) + g, r - right(rivals.standings) - g, bars.y - g, font)
    : messages(mid - reach, wordsTop, reach * 2, Math.min(time.y, map.y) - g, font);

  const framesH = Math.max(56, 60 * s);
  const frames: Rect = narrow
    ? { x: right(map) + g, y: time.y - g - framesH, w: drive.x - g * 2 - right(map), h: framesH }
    : { x: right(map) + g, y: b - framesH, w: Math.min(220 * s, time.x - g * 2 - right(map)), h: framesH };
  return { touch: false, scale: s, ...lines, infoAlign: 'left', ...words, time, map, mirror, drive, bars, mapButton, menu, ...rivals, events, offer: null, buttons: null, tools: null, frames, cameras: [], font };
}

/**
 * A tablet held sideways: the desktop's columns with the touch buttons in the
 * bottom corners, so the small map stands on the switches and the gauge on the
 * pedals.
 */
function tablet({ width: W, height: H, safe }: Readonly<HudScreen>): HudLayout {
  const s = clamp(Math.min(W / 1180, H / 820), 0.72, 1.4);
  const g = 8 * s;
  const l = Math.max(18 * s, safe.left);
  const r = W - Math.max(18 * s, safe.right);
  const t = safe.top + 16 * s;
  const b = H - Math.max(16 * s, safe.bottom);
  const mid = W / 2;
  const f = sizes(s);
  const font: Font = { label: f(15, 11, 20), value: f(30, 21, 41), line: f(16.5, 12.5, 23), row: f(15.5, 12, 21.5), msg: f(16, 12.5, 22), clock: f(42, 30, 58) };

  const bh = Math.max(40 * s, 36);
  const menu: Rect = { x: r - 104 * s, y: t, w: 104 * s, h: bh };
  const mapButton: Rect = { x: menu.x - g * 1.5 - 92 * s, y: t, w: 92 * s, h: bh };
  const mirror: Rect = { x: mid - 160 * s, y: t, w: 320 * s, h: 80 * s };
  const lines = info(l, t, Math.min(320 * s, mirror.x - g - l), font, 4 * s);

  const small = Math.max(54 * s, 40);
  const steer = 90 * s;
  const x2 = l + 2 * steer + 34 * s;
  const step = small + 8 * s;
  const square = (x: number, base: number, size: number): Rect => ({ x, y: base - size, w: size, h: size });
  const brake = square(r - 203 * s, b, 78 * s);
  const buttons: Record<HudButton, Rect> = {
    steerLeft: square(l, b, steer),
    steerRight: square(l + steer + 20 * s, b, steer),
    rewind: square(x2, b, small),
    signalLeft: square(x2 + step, b, small),
    signalRight: square(x2 + 2 * step, b, small),
    shiftDown: square(x2 + step, b - step, small),
    shiftUp: square(x2 + 2 * step, b - step, small),
    gas: square(r - 104 * s, b, 104 * s),
    nitro: square(r - 144 * s, b - 104 * s, 80 * s),
    slide: square(r - 234 * s, b - 89 * s, 74 * s),
    brake,
    horn: square(brake.x - 10 * s - small, b, small),
  };
  const toolsH = Math.max(44 * s, 36);
  const tools: Rect = { x: l, y: buttons.steerLeft.y - 14 * s - toolsH, w: 176 * s, h: toolsH };

  const drive: Rect = { x: r - 268.7 * s, y: buttons.nitro.y - 179 * s, w: 268.7 * s, h: 167 * s };
  const bars: Rect = { ...drive, y: drive.y - 19 * s, h: 16 * s };
  // As tall as from the damage row's top edge down to the switches.
  const mapSize = tools.y - 14 * s - bars.y;
  const map: Rect = { x: l, y: bars.y, w: mapSize, h: mapSize };
  const clockH = readoutH(font, font.clock);
  const time: Rect = { x: mid - 95 * s, y: b - clockH, w: 190 * s, h: clockH };

  const framesH = Math.max(50, 60 * s);
  const frames: Rect = { x: r - 220 * s, y: bars.y - g - framesH, w: 220 * s, h: framesH };
  const eventsTop = t + bh + g * 1.5;
  const events: Rect = { x: r - 330 * s, y: eventsTop, w: 330 * s, h: frames.y - g - eventsTop };
  const words = messages(mid - 190 * s, bottom(mirror) + g, 380 * s, Math.min(time.y, buttons.shiftUp.y) - g, font);
  return { touch: true, scale: s, ...lines, infoAlign: 'left', ...words, time, map, mirror, drive, bars, mapButton, menu, ...standings(l, bottom(lines.gaps) + g, 230 * s, map.y - g * 1.5, font), events, offer: null, buttons, tools, frames, cameras: [], font };
}

/**
 * A phone held sideways, drawn on 956x440. Everything keeps its distance to its
 * own edge; only what stands beside the camera makes way for it.
 */
function phone({ width: W, height: H, safe, gears }: Readonly<HudScreen>): HudLayout {
  const k = clamp(Math.min(H / 870, W / 1650), 0.36, 0.62);
  /** Times the size on 956x440. */
  const f = k / 0.5057;
  const at = sizes(k);
  const value = at(37, 16, 24);
  const font: Font = { label: at(21, 10, 14), value, line: at(23, 11, 15), row: at(22, 11, 15), msg: at(22, 11, 15), clock: value };
  const m = Math.max(17 * f, 10);
  const l = m;
  const r = W - m;
  const t = safe.top;
  const b = H - 10 * f;
  const mid = W / 2;

  const map: Rect = { x: l, y: t + 13 * f, w: 114 * f, h: 114 * f };
  const bh = Math.max(27.2 * f, 27);
  const menuW = Math.max(80.7 * f, 68);
  const mapW = Math.max(63 * f, 58);
  const menu: Rect = { x: r - menuW, y: t + 14 * f, w: menuW, h: bh };
  const mapButton: Rect = { x: menu.x - 14 * f - mapW, y: menu.y, w: mapW, h: bh };
  const infoW = Math.max(173 * f, 150);
  const lines = info(r - infoW, Math.max(t + 65 * f, bottom(menu) + 6), infoW, font, 2);
  const mirror: Rect = { x: mid - 113.5 * f, y: t + 14 * f, w: 227 * f, h: 51.4 * f };

  const tight = W < 620;
  const steer = 67.1 * f;
  const small = Math.max(40.3 * f, tight ? 31 : 34);
  const step = Math.max(45 * f, small + (tight ? 2 : 3));
  const square = (x: number, base: number, size: number): Rect => ({ x, y: base - size, w: size, h: size });
  const steerRight = square(l + 84 * f, b, steer);
  const x2 = right(steerRight) + 9 * f;
  const brake = square(r - 151 * f, b, 57.5 * f);
  const buttons: Record<HudButton, Rect> = {
    steerLeft: square(l, b, steer),
    steerRight,
    rewind: square(x2, b, small),
    signalLeft: square(x2 + step, b, small),
    signalRight: square(x2 + 2 * step, b, small),
    shiftDown: square(x2 + step, b - step, small),
    shiftUp: square(x2 + 2 * step, b - step, small),
    gas: square(r - 77.7 * f, b, 77.7 * f),
    nitro: square(r - 109 * f, b - 78 * f, 60.5 * f),
    slide: square(r - 176 * f, b - 66.5 * f, 55.5 * f),
    brake,
    horn: square(brake.x - 6 * f - small, b, small),
  };
  const slotW = Math.max(178 * f, 178);
  const slotH = Math.max(45.4 * f, 40);
  // Clear of the home bar, which lies along the middle of the bottom edge.
  const slotBottom = b - (safe.bottom > 0 ? 8 : 0);
  const offer: Rect = { x: Math.max(mid - slotW / 2, gears ? right(buttons.signalRight) + 6 : 0), y: slotBottom - slotH, w: slotW, h: slotH };
  const toolsH = Math.max(28 * f, 27);
  const tools: Rect = { x: l, y: buttons.steerLeft.y - 10 * f - toolsH, w: Math.max(127.5 * f, 114), h: toolsH };

  // An iPhone's camera is a long pill, others are a hole; only what is as high up makes way.
  const pill = safe.bottom > 0;
  const half = pill ? 66 : 12;
  const reach = (inset: number) => Math.min(inset, pill ? 54 : 32);
  const beside = (y: number, h: number) => y < H / 2 + half && y + h > H / 2 - half;
  const clear = (inset: number, y: number, h: number) => (beside(y, h) ? Math.max(m, reach(inset)) : m);
  const cameras: Rect[] = [];
  if (safe.left > 0) cameras.push({ x: 0, y: H / 2 - half, w: reach(safe.left) - 4, h: half * 2 });
  if (safe.right > 0) cameras.push({ x: W - reach(safe.right) + 4, y: H / 2 - half, w: reach(safe.right) - 4, h: half * 2 });

  const gaugeY = Math.max(t + 144 * f, bottom(lines.gaps) + 6);
  const gaugeR = W - clear(safe.right, gaugeY, 113 * f);
  const drive: Rect = { x: gaugeR - 152.7 * f, y: gaugeY, w: 152.7 * f, h: 94.8 * f };
  const bars: Rect = { x: gaugeR - 158.7 * f, y: gaugeY + 97 * f, w: 158.7 * f, h: Math.max(14 * f, 12) };
  const rivalsY = Math.max(t + 144 * f, bottom(map) + 8);
  const rivalsTo = tools.y - 10 * f;
  const rivals = standings(clear(safe.left, rivalsY, rivalsTo - rivalsY), rivalsY, Math.max(151 * f, 128), rivalsTo, font);

  const wide = Math.min(mid - right(rivals.standings) - 8 * f, lines.stats.x - 8 * f - mid, Math.max(163.7 * f, 140));
  const wordsTop = Math.max(t + 98 * f, bottom(mirror) + 4);
  const overGears = mid - wide < right(buttons.shiftUp);
  const words = messages(mid - wide, wordsTop, wide * 2, (overGears ? Math.min(offer.y, buttons.shiftUp.y) : offer.y) - 6, font);
  const frames: Rect = { x: right(map) + 6 * f, y: map.y, w: mirror.x - right(map) - 12 * f, h: words.warning.y - map.y - 2 };
  return { touch: true, scale: f, ...lines, infoAlign: 'right', ...words, time: { ...offer }, map, mirror, drive, bars, mapButton, menu, ...rivals, events: null, offer, buttons, tools, frames, cameras, font };
}

/** A touch screen that is higher than wide and was not turned, such as half a tablet: the read-outs in rows, the pedals in the corners. */
function uprightTouch({ width: W, height: H, safe }: Readonly<HudScreen>): HudLayout {
  const s = clamp(Math.min(W / 390, H / 800), 0.7, 1.5);
  const g = 8 * s;
  const l = safe.left + 12 * s;
  const r = W - safe.right - 12 * s;
  const t = safe.top + 10 * s;
  const b = H - safe.bottom - 12 * s;
  const at = sizes(s);
  const value = at(25, 18, 38);
  const font: Font = { label: at(13, 10, 20), value, line: at(14, 11, 21), row: at(13.5, 11, 21), msg: at(14, 11.5, 21), clock: value };

  const map: Rect = { x: l, y: t, w: 110 * s, h: 110 * s };
  const menu: Rect = { x: r - 84 * s, y: t, w: 84 * s, h: 36 * s };
  const mapButton: Rect = { x: menu.x - g - 74 * s, y: t, w: 74 * s, h: 36 * s };
  const mirrorW = Math.min(r - right(map) - g, 256 * s);
  const mirror: Rect = { x: r - mirrorW, y: bottom(menu) + g, w: mirrorW, h: mirrorW / 4 };
  const lines = info(l, bottom(map) + g, r - l - 164 * s, font, 4 * s);
  const drive: Rect = { x: r - 154.2 * s, y: lines.stats.y, w: 154.2 * s, h: 96 * s };
  const bars: Rect = { x: r - 180 * s, y: bottom(drive) + 4 * s, w: 180 * s, h: 15 * s };
  const clockH = readoutH(font);
  const time: Rect = { x: r - 120 * s, y: bottom(bars) + g, w: 120 * s, h: clockH };

  const square = (x: number, base: number, size: number): Rect => ({ x, y: base - size, w: size, h: size });
  const steer = 68 * s;
  const small = Math.max(MIN_TOUCH_PX, 38 * s);
  const step = small + 5 * s;
  const row = b - steer - g;
  const buttons: Record<HudButton, Rect> = {
    steerLeft: square(l, b, steer),
    steerRight: square(l + steer + 8 * s, b, steer),
    rewind: square(l + 2 * steer + 16 * s, b, small),
    shiftDown: square(l, row, small),
    shiftUp: square(l + step, row, small),
    signalLeft: square(l + 2 * step, row, small),
    signalRight: square(l + 3 * step, row, small),
    horn: square(l + 4 * step, row, small),
    gas: square(r - 82 * s, b, 82 * s),
    nitro: square(r - 72 * s, b - 90 * s, 62 * s),
    brake: square(r - 150 * s, b, 60 * s),
    slide: square(r - 140 * s, b - 68 * s, 50 * s),
  };
  const toolsH = Math.max(40 * s, 32);
  const tools: Rect = { x: l, y: row - small - g - toolsH, w: 160 * s, h: toolsH };
  const offer: Rect = { x: W / 2 - 140 * s, y: Math.min(tools.y, buttons.nitro.y) - g - 48 * s, w: 280 * s, h: 48 * s };
  const rivals = standings(l, bottom(lines.gaps) + g, 176 * s, offer.y - g, font);
  const x = right(rivals.standings) + g;
  const framesH = 50 * s;
  const frames: Rect = { x, y: offer.y - g - framesH, w: r - x, h: framesH };
  const words = messages(x, bottom(time) + g, r - x, frames.y - g, font);
  return { touch: true, scale: s, ...lines, infoAlign: 'left', ...words, time, map, mirror, drive, bars, mapButton, menu, ...rivals, events: null, offer, buttons, tools, frames, cameras: [], font };
}

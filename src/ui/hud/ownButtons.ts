import type { Rect } from '../../game/mirrorLayout';
import { TOUCH_BUTTONS } from '../../game/content/touchButtons';
import { type HudButton, type HudLayout, type HudScreen, MIN_TOUCH_PX } from './hudLayout';

/**
 * Touch buttons where the player put them. `hudLayout` gives the usual places;
 * these go over it, and only where nothing else is: the read-outs, the messages
 * and the map and menu buttons keep theirs. Pure, like the layout itself.
 */

/** Where a button's middle is, in shares of the usable screen, so that it fits another screen too. */
export interface OwnButton {
  /** The side it is measured from: the nearer one, where the thumb comes from. */
  side: 'left' | 'right';
  /** From that side, times the usable width. */
  x: number;
  /** From the bottom, times the usable height. */
  y: number;
  /** Times its usual size. */
  size: number;
}
export type OwnButtons = Partial<Record<HudButton, OwnButton>>;

type Area = { l: number; r: number; t: number; b: number };
type Buttons = Record<HudButton, Rect>;

const { gapPx, size: SIZE } = TOUCH_BUTTONS;
/** Shares are rounded by the way they are kept: that much is no overlap. */
const SLACK = 0.05;

const usable = ({ width, height, safe }: Readonly<HudScreen>): Area => ({ l: safe.left, r: width - safe.right, t: safe.top, b: height - safe.bottom });

/** Everything on the driving screen that a button may not cover. The standings only open for a glance. */
function readouts(l: HudLayout): Rect[] {
  const { stats, target, warning, time, gaps, map, credit, mirror, drive, bars, mapButton, menu, rivals, events, offer, notices, tallNotices, frames } = l;
  return [stats, target, warning, time, gaps, map, credit, mirror, drive, bars, mapButton, menu, rivals, events, offer, notices, tallNotices, frames].filter((r) => r !== null);
}

const near = (a: Rect, b: Rect, gap: number): boolean => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

function free(r: Rect, taken: readonly Rect[], a: Area): boolean {
  if (r.x < a.l - SLACK || r.y < a.t - SLACK || r.x + r.w > a.r + SLACK || r.y + r.h > a.b + SLACK) return false;
  return !taken.some((t) => near(r, t, gapPx - SLACK));
}

/** The free place nearest to where a button is wanted, or null if there is none for its size. */
function nearestFree(r: Rect, taken: readonly Rect[], a: Area): Rect | null {
  if (free(r, taken, a)) return r;
  // The nearest one touches something on each side it is held off, so only those lines can hold it.
  const inside = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const xs = [inside(r.x, a.l, a.r - r.w), a.l, a.r - r.w];
  const ys = [inside(r.y, a.t, a.b - r.h), a.t, a.b - r.h];
  for (const t of taken) {
    xs.push(t.x - gapPx - r.w, t.x + t.w + gapPx);
    ys.push(t.y - gapPx - r.h, t.y + t.h + gapPx);
  }
  let best: Rect | null = null;
  let bestD = Infinity;
  for (const x of xs) {
    for (const y of ys) {
      const d = (x - r.x) ** 2 + (y - r.y) ** 2;
      const at = { ...r, x, y };
      if (d < bestD && free(at, taken, a)) {
        best = at;
        bestD = d;
      }
    }
  }
  return best;
}

const sized = (usual: Rect, factor: number): number => Math.max(MIN_TOUCH_PX, usual.w * Math.max(SIZE.least, Math.min(SIZE.most, factor)));
const round = (v: number): number => Math.round(v * 1e5) / 1e5;

function toShares(r: Rect, usual: Rect, a: Area): OwnButton {
  const x = (r.x + r.w / 2 - a.l) / (a.r - a.l);
  const side = x <= 0.5 ? 'left' : 'right';
  return { side, x: round(side === 'left' ? x : 1 - x), y: round((a.b - r.y - r.h / 2) / (a.b - a.t)), size: round(r.w / usual.w) };
}

function fromShares(own: Readonly<OwnButton>, usual: Rect, a: Area): Rect {
  const w = sized(usual, own.size);
  const x = own.side === 'left' ? a.l + own.x * (a.r - a.l) : a.r - own.x * (a.r - a.l);
  return { x: x - w / 2, y: a.b - own.y * (a.b - a.t) - w / 2, w, h: w };
}

const names = (buttons: Buttons): HudButton[] => Object.keys(buttons) as HudButton[];

/** The layout with the player's own places. One that is taken on this screen gives way to the nearest free one. */
export function withOwnButtons(layout: HudLayout, screen: Readonly<HudScreen>, own: Readonly<OwnButtons>): HudLayout {
  const usual = layout.buttons;
  if (!usual) return layout;
  const moved = names(usual).filter((b) => own[b]);
  if (moved.length === 0) return layout;
  const a = usable(screen);
  const buttons = { ...usual };
  const taken = [...readouts(layout), ...names(usual).filter((b) => !own[b]).map((b) => usual[b])];
  for (const b of moved) {
    const wanted = fromShares(own[b]!, usual[b], a);
    const at = nearestFree(wanted, taken, a) ?? nearestFree({ ...wanted, w: MIN_TOUCH_PX, h: MIN_TOUCH_PX }, taken, a);
    // No room for them all on this screen: better the usual places than one on top of the other.
    if (!at) return layout;
    buttons[b] = at;
    taken.push(at);
  }
  return { ...layout, buttons };
}

/** What a change on the screen is measured against. `usual` is the layout with no button moved. */
export interface ButtonBoard {
  usual: HudLayout;
  screen: Readonly<HudScreen>;
  own: Readonly<OwnButtons>;
}

/** Where a button would end up if it were let go with its corner at (x, y); null if there is no room. */
export function dropPlace({ usual, screen, own }: ButtonBoard, button: HudButton, x: number, y: number, size?: number): Rect | null {
  const now = withOwnButtons(usual, screen, own).buttons;
  if (!now || !usual.buttons) return null;
  const w = size === undefined ? now[button].w : sized(usual.buttons[button], size);
  // N2O comes along with the gas.
  const others = names(now).filter((b) => b !== button && !(button === 'gas' && b === 'nitro'));
  return nearestFree({ x, y, w, h: w }, [...readouts(usual), ...others.map((b) => now[b])], usable(screen));
}

/** The player's buttons with one put down at (x, y). The gas takes N2O along, as one thumb slides between them. */
export function moveButton(board: ButtonBoard, button: HudButton, x: number, y: number): OwnButtons {
  const { usual, screen, own } = board;
  const now = withOwnButtons(usual, screen, own).buttons;
  const at = dropPlace(board, button, x, y);
  if (!now || !at || !usual.buttons) return { ...own };
  const a = usable(screen);
  const next: OwnButtons = { ...own, [button]: toShares(at, usual.buttons[button], a) };
  if (button === 'gas') {
    const taken = [...readouts(usual), ...names(now).filter((b) => b !== 'nitro').map((b) => (b === 'gas' ? at : now[b]))];
    const { nitro, gas } = now;
    const along = nearestFree({ ...nitro, x: nitro.x + at.x - gas.x, y: nitro.y + at.y - gas.y }, taken, a);
    // No room left for N2O anywhere: the gas stays where it was.
    if (!along) return { ...own };
    next.nitro = toShares(along, usual.buttons.nitro, a);
  }
  return next;
}

/** One press on smaller (-1) or larger (1): about its middle, or beside what is in the way. */
export function resizeButton(board: ButtonBoard, button: HudButton, steps: -1 | 1): OwnButtons {
  const { usual, screen, own } = board;
  const now = withOwnButtons(usual, screen, own).buttons;
  if (!now || !usual.buttons) return { ...own };
  const r = now[button];
  const size = r.w / usual.buttons[button].w + steps * SIZE.step;
  const w = sized(usual.buttons[button], size);
  const a = usable(screen);
  const others = names(now).filter((b) => b !== button);
  const at = nearestFree({ x: r.x + (r.w - w) / 2, y: r.y + (r.h - w) / 2, w, h: w }, [...readouts(usual), ...others.map((b) => now[b])], a);
  return at ? { ...own, [button]: toShares(at, usual.buttons[button], a) } : { ...own };
}

/** Whether one more press on smaller or larger would change anything. */
export function canResize({ usual, screen, own }: ButtonBoard, button: HudButton, steps: -1 | 1): boolean {
  const now = withOwnButtons(usual, screen, own).buttons;
  if (!now || !usual.buttons) return false;
  const r = usual.buttons[button];
  return Math.abs(sized(r, now[button].w / r.w + steps * SIZE.step) - now[button].w) > 0.5;
}

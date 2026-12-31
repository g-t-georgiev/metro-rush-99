import { describe, expect, test } from 'bun:test';
import { TOUCH_BUTTONS } from '../src/game/content/touchButtons';
import { BUTTONS_STORAGE_KEY, ButtonPreference } from '../src/game/services/ButtonPreference';
import type { Rect } from '../src/game/mirrorLayout';
import { buttonArea, type HudButton, hudLayout, type HudLayout, type HudScreen, MIN_TOUCH_PX } from '../src/ui/hud/hudLayout';
import { overlaps } from '../src/ui/hud/hudPainter';
import { type ButtonBoard, canResize, dropPlace, moveButton, type OwnButtons, resizeButton, withOwnButtons } from '../src/ui/hud/ownButtons';

const NOTCH = { top: 0, right: 47, bottom: 21, left: 47 };
const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
const screen = (width: number, height: number, safe = NONE): HudScreen => ({ width, height, touch: true, safe, gears: true });
const PHONE = screen(844, 390);
const SCREENS = [PHONE, screen(844, 390, NOTCH), screen(915, 412), screen(667, 375), screen(568, 320), screen(932, 430, NOTCH), screen(1024, 768), screen(390, 844), screen(360, 640), screen(768, 1024)];
const BUTTONS = Object.keys(hudLayout(PHONE).buttons!) as HudButton[];

const board = (s: HudScreen, own: OwnButtons = {}): ButtonBoard => ({ usual: hudLayout(s), screen: s, own });
const laid = ({ usual, screen: s, own }: ButtonBoard) => withOwnButtons(usual, s, own);

/** As the layout's own test: nothing on top of anything, nothing off the screen, no button too small for a finger. */
function faults(l: HudLayout, s: HudScreen): string[] {
  const { touch: _, scale: __, infoAlign: ___, standingsRow: ____, font: _____, buttons: ______, cameras, ...rest } = l;
  const still: Record<string, Rect | null> = { ...rest, ...Object.fromEntries(cameras.map((c, i) => [`camera ${i}`, c])) };
  const area = buttonArea(s);
  const out: string[] = [];
  for (const b of BUTTONS) {
    const r = l.buttons![b];
    if (r.w < MIN_TOUCH_PX - 0.01 || r.w !== r.h) out.push(`${b} is ${r.w} by ${r.h}`);
    if (r.x < area.l - 0.1 || r.y < area.t - 0.1 || r.x + r.w > area.r + 0.1 || r.y + r.h > area.b + 0.1) out.push(`${b} leaves the screen`);
    for (const [name, q] of Object.entries(still)) if (q && overlaps(r, q)) out.push(`${b} is on ${name}`);
    for (const c of BUTTONS) if (b < c && overlaps(r, l.buttons![c])) out.push(`${b} is on ${c}`);
  }
  return out;
}

/** The same numbers every time. */
function dice(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

describe('buttons where the player wants them', () => {
  test('whoever moved none has the usual layout, the very same', () => {
    for (const s of SCREENS) {
      const usual = hudLayout(s);
      expect(withOwnButtons(usual, s, {})).toBe(usual);
    }
    const desktop = hudLayout({ ...screen(1280, 720), touch: false });
    expect(withOwnButtons(desktop, screen(1280, 720), { gas: { side: 'left', x: 0.5, y: 0.5, size: 1 } })).toBe(desktop);
  });

  test('wherever they are dropped and however large, nothing overlaps, here or on another screen', () => {
    const roll = dice(99);
    let changed = 0;
    for (const s of SCREENS) {
      let own: OwnButtons = {};
      for (let i = 0; i < 60; i++) {
        const button = BUTTONS[Math.floor(roll() * BUTTONS.length)];
        const before = JSON.stringify(own);
        const now = board(s, own);
        own = roll() < 0.6 ? moveButton(now, button, roll() * s.width - 20, roll() * s.height - 20) : resizeButton(now, button, roll() < 0.6 ? 1 : -1);
        if (JSON.stringify(own) !== before) changed++;
        expect(faults(laid(board(s, own)), s)).toEqual([]);
      }
      for (const other of SCREENS) expect(faults(laid(board(other, own)), other)).toEqual([]);
    }
    expect(changed).toBeGreaterThan(400);
  });

  test('a button stays exactly where it was put, and moving another does not shift it', () => {
    let own = moveButton(board(PHONE), 'horn', 640, 170);
    const at = laid(board(PHONE, own)).buttons!.horn;
    own = moveButton(board(PHONE, own), 'steerLeft', 30, 200);
    own = resizeButton(board(PHONE, own), 'gas', -1);
    const later = laid(board(PHONE, own)).buttons!.horn;
    expect(Math.hypot(later.x - at.x, later.y - at.y)).toBeLessThan(0.1);
  });

  test('dropped on something it slides beside it, no further than it has to', () => {
    const { menu, buttons } = hudLayout(PHONE);
    const at = dropPlace(board(PHONE), 'horn', menu.x, menu.y)!;
    expect(overlaps(at, menu)).toBe(false);
    expect(Math.hypot(at.x - menu.x, at.y - menu.y)).toBeLessThan(260);
    const free = dropPlace(board(PHONE), 'rewind', buttons!.rewind.x - 1, buttons!.rewind.y + 2)!;
    expect([free.x, free.y]).toEqual([buttons!.rewind.x - 1, buttons!.rewind.y + 2]);
  });

  test('the gas takes N2O along; N2O goes alone', () => {
    const tablet = screen(1180, 820);
    const { gas, nitro } = hudLayout(tablet).buttons!;
    const b = laid(board(tablet, moveButton(board(tablet), 'gas', gas.x - 5, gas.y - 6))).buttons!;
    expect(b.gas.y).toBeCloseTo(gas.y - 6, 0);
    expect(b.nitro.y - b.gas.y).toBeCloseTo(nitro.y - gas.y, 0);
    const alone = laid(board(tablet, moveButton(board(tablet), 'nitro', nitro.x, nitro.y - 6))).buttons!;
    expect(alone.gas).toEqual(gas);
    expect(alone.nitro.y).toBeCloseTo(nitro.y - 6, 0);
  });

  test('sizes stop at their limits', () => {
    const tablet = screen(1180, 820);
    const usual = hudLayout(tablet).buttons!.brake.w;
    let own: OwnButtons = {};
    for (let i = 0; i < 30 && canResize(board(tablet, own), 'brake', -1); i++) own = resizeButton(board(tablet, own), 'brake', -1);
    expect(laid(board(tablet, own)).buttons!.brake.w).toBeCloseTo(Math.max(MIN_TOUCH_PX, usual * TOUCH_BUTTONS.size.least), 1);
    // On a small phone the horn is soon as small as a finger allows.
    const small = screen(568, 320);
    expect(canResize(board(small, resizeButton(board(small), 'horn', -1)), 'horn', -1)).toBe(false);
  });
});

describe('what is remembered about them', () => {
  const store = (saved?: string) => {
    const kept = new Map<string, string>(saved === undefined ? [] : [[BUTTONS_STORAGE_KEY, saved]]);
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  };

  test('comes back at the next start, upright apart from sideways', () => {
    const device = store();
    const prefs = new ButtonPreference(device);
    expect(prefs.get()).toEqual({ opacity: 1, own: { wide: {}, tall: {} } });
    let told = 0;
    prefs.subscribe(() => told++);
    const own = moveButton(board(PHONE), 'horn', 640, 170);
    prefs.setOwn('wide', own);
    prefs.setOpacity(TOUCH_BUTTONS.opacities[2]);
    expect(told).toBe(2);
    expect(new ButtonPreference(device).get()).toEqual({ opacity: TOUCH_BUTTONS.opacities[2], own: { wide: own, tall: {} } });
  });

  test('anything broken is left out, and the rest is kept', () => {
    const good = { side: 'left', x: 0.2, y: 0.3, size: 1 };
    const saved = { opacity: 0.01, own: { wide: { horn: good, gas: { ...good, x: 'far' }, brake: { ...good, y: 7 }, slide: { ...good, size: 1e9 }, wings: good, nitro: null }, tall: 'none' } };
    expect(new ButtonPreference(store(JSON.stringify(saved))).get()).toEqual({ opacity: 1, own: { wide: { horn: good }, tall: {} } } as never);
    for (const broken of ['', '{', '[]', '7', 'null']) expect(new ButtonPreference(store(broken)).get()).toEqual({ opacity: 1, own: { wide: {}, tall: {} } });
  });
});

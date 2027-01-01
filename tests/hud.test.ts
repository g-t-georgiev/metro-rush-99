import { describe, expect, test } from 'bun:test';
import type { RaceStateDTO } from '@metro/shared';
import { INITIAL_TELEMETRY } from '../src/ui/initialState';
import type { TelemetrySnapshot } from '../src/game/telemetry';
import { type HudLayout, hudLayout, type HudScreen, MAX_RACERS, MIN_TOUCH_PX, rowsAround } from '../src/ui/hud/hudLayout';
import type { Rect } from '../src/game/mirrorLayout';
import { HUD_COLORS, HudPainter, outlinePx, overlaps } from '../src/ui/hud/hudPainter';
import { HUD_TUNING } from '../src/game/content/hudTuning';
import { formatClock, hudReadouts, hudText, onlinePlace } from '../src/ui/hud/hudReadouts';

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const screen = (width: number, height: number, touch = false, safe = NO_INSETS): HudScreen => ({ width, height, touch, safe });
/** A phone with a camera in the screen and a home bar, which says so on both sides. */
const NOTCH = { top: 0, right: 47, bottom: 21, left: 47 };
/** With the camera on the left only. */
const ISLAND = { top: 0, right: 0, bottom: 20, left: 62 };

const SCREENS: Array<[string, HudScreen]> = [
  ['desktop 1280x720', screen(1280, 720)],
  ['desktop 1920x1080', screen(1920, 1080)],
  ['ultrawide 2560x1080', screen(2560, 1080)],
  ['ultrawide 3440x1440', screen(3440, 1440)],
  ['desktop 1024x768', screen(1024, 768)],
  ['desktop window 800x600', screen(800, 600)],
  ['tall desktop window 600x900', screen(600, 900)],
  ['narrow desktop window 500x900', screen(500, 900)],
  ['narrow desktop window 420x800', screen(420, 800)],
  ['desktop window 800x1000', screen(800, 1000)],
  ['phone 844x390', screen(844, 390, true)],
  ['phone with a notch 844x390', screen(844, 390, true, NOTCH)],
  ['phone 915x412', screen(915, 412, true)],
  ['phone with a notch 915x412', screen(915, 412, true, NOTCH)],
  ['phone 667x375', screen(667, 375, true)],
  ['phone 956x440', screen(956, 440, true, ISLAND)],
  ['phone 956x440, camera on the right', screen(956, 440, true, { ...ISLAND, left: 0, right: 62 })],
  ['phone 874x402', screen(874, 402, true, ISLAND)],
  ['phone with a hole 780x360', screen(780, 360, true, { ...NO_INSETS, left: 30 })],
  ['small phone 568x320', screen(568, 320, true)],
  ['long phone 932x430', screen(932, 430, true, NOTCH)],
  ['tablet 1024x768', screen(1024, 768, true)],
  ['tablet 1133x744', screen(1133, 744, true, { ...NO_INSETS, bottom: 20 })],
  ['tablet 1280x800', screen(1280, 800, true)],
  ['tablet 1366x1024', screen(1366, 1024, true)],
  ['small tablet 960x600', screen(960, 600, true)],
  ['tablet 1180x820', screen(1180, 820, true)],
  ['upright phone 390x844', screen(390, 844, true, { top: 47, right: 0, bottom: 34, left: 0 })],
  ['upright phone 360x640', screen(360, 640, true)],
  ['upright tablet 768x1024', screen(768, 1024, true)],
];

/** Every element with a place of its own. The clock and the racer's card share theirs on phones, as no race is offered during an event. */
function parts(l: HudLayout, gears = true) {
  const { touch: _, scale: __, infoAlign: ___, standingsRow: ____, font: _____, buttons, cameras, time, offer, ...rest } = l;
  const all = { ...rest, time, offer: offer && overlaps(offer, time) ? null : offer, ...Object.fromEntries(cameras.map((c, i) => [`camera ${i}`, c])), ...buttons };
  return Object.entries(all).filter((e): e is [string, Rect] => e[1] !== null && (gears || !/^(shift|signal)/.test(e[0])));
}

describe('HUD layout', () => {
  for (const [name, s] of SCREENS) {
    test(`${name}: nothing overlaps or leaves the screen`, () => {
      for (const gears of [true, false]) {
        const all = parts(hudLayout({ ...s, gears }), gears);
        for (const [a, r] of all) {
          expect([a, r.w > 0 && r.h > 0]).toEqual([a, true]);
          const inside = r.x >= 0 && r.y >= s.safe.top && r.x + r.w <= s.width + 0.01 && r.y + r.h <= s.height + 0.01;
          expect([a, inside]).toEqual([a, true]);
          for (const [b, q] of all) if (a < b) expect([a, b, overlaps(r, q)]).toEqual([a, b, false]);
        }
      }
    });
  }

  test('phones use the strips beside the camera, all others keep off the edges they are told to', () => {
    for (const [name, s] of SCREENS) {
      const l = hudLayout(s);
      if (l.cameras.length > 0) continue;
      for (const [a, r] of parts(l)) expect([name, a, r.x >= s.safe.left && r.x + r.w <= s.width - s.safe.right + 0.01 && r.y + r.h <= s.height - s.safe.bottom + 0.01]).toEqual([name, a, true]);
    }
    const camera = hudLayout(screen(956, 440, true, ISLAND));
    const without = hudLayout(screen(956, 440, true));
    // Only what is as high up as the camera makes way for it.
    expect(camera.standings.x).toBeGreaterThan(without.standings.x + 30);
    expect([camera.map.x, camera.tools!.x, camera.drive.x, camera.buttons!.steerLeft.x]).toEqual([without.map.x, without.tools!.x, without.drive.x, without.buttons!.steerLeft.x]);
  });

  test('no button is too small for a finger', () => {
    for (const [name, s] of SCREENS) {
      const l = hudLayout(s);
      if (!l.buttons) continue;
      for (const [b, r] of Object.entries(l.buttons)) expect([name, b, r.w === r.h && r.w >= MIN_TOUCH_PX]).toEqual([name, b, true]);
      for (const b of ['steerLeft', 'steerRight', 'gas', 'brake'] as const) expect([name, b, l.buttons[b].w >= 40]).toEqual([name, b, true]);
      // Drawn lower than a finger, but wide, and with nothing right under them.
      for (const r of [l.menu, l.mapButton]) expect([name, r.h >= 27 && r.w >= 50]).toEqual([name, true]);
      expect([name, l.tools!.h >= 27 && l.tools!.w / 3 >= 38]).toEqual([name, true]);
    }
  });

  test('matches the drawn design at its own three sizes', () => {
    const at = (r: { x: number; y: number; w: number; h: number }) => [r.x, r.y, r.w, r.h].map((v) => Math.round(v));
    const d = hudLayout(screen(1280, 720));
    expect([at(d.stats), at(d.map), at(d.drive), at(d.mirror)]).toEqual([[18, 16, 330, 52], [18, 504, 200, 200], [974, 525, 289, 179], [480, 16, 320, 80]]);
    expect(d.font).toMatchObject({ label: 15, value: 31, line: 16.5, msg: 16, clock: 54 });
    // Map, clock and gauge end on one line; the damage row lies on the gauge, level with the map's top edge.
    expect(new Set([d.map, d.time, d.drive].map((r) => Math.round(r.y + r.h)))).toEqual(new Set([704]));
    expect(Math.round(d.bars.y)).toBe(Math.round(d.map.y));

    const t = hudLayout(screen(1180, 820, true));
    expect([at(t.map), at(t.drive), at(t.tools!)]).toEqual([[18, 422, 220, 220], [893, 441, 269, 167], [18, 656, 176, 44]]);
    expect(t.map.y).toBeCloseTo(t.bars.y, 5);

    const p = hudLayout(screen(956, 440, true));
    expect([at(p.map), at(p.mirror), at(p.tools!)]).toEqual([[17, 13, 114, 114], [364, 14, 227, 51], [17, 325, 128, 28]]);
    // The goals at the top right under the buttons, the gauge under them with the damage under it, the clock at the bottom.
    expect([p.infoAlign, p.stats.y > p.menu.y + p.menu.h, p.drive.y > p.gaps.y + p.gaps.h, p.bars.y > p.drive.y + p.drive.h]).toEqual(['right', true, true, true]);
    expect([p.time, p.time.x + p.time.w / 2]).toEqual([p.offer!, 478]);
    const b = p.buttons!;
    expect([b.steerLeft, b.steerRight, b.gas, b.nitro, b.slide, b.brake].map((r) => at(r).slice(0, 3))).toEqual([[17, 363, 67], [101, 363, 67], [861, 352, 78], [830, 291, 61], [763, 308, 56], [788, 372, 58]]);
  });

  test('the standings have room for a few cars everywhere and for a full grid on most screens, readable', () => {
    const few: string[] = [];
    for (const [name, s] of SCREENS) {
      const { standings: box, standingsRow: row } = hudLayout(s);
      expect([name, box.h]).toEqual([name, expect.closeTo(row.rows * (row.h + row.gap) - row.gap, 5)]);
      expect([name, row.rows >= 5, row.font >= 11, row.font < row.h]).toEqual([name, true, true, true]);
      if (row.rows < MAX_RACERS) few.push(name);
    }
    expect(few).toEqual(['phone with a hole 780x360', 'small phone 568x320']);
  });

  test('where not everybody fits, the player has as many ahead as behind', () => {
    expect(rowsAround(8, 3, 8)).toEqual([0, 8]);
    expect([rowsAround(8, 0, 5), rowsAround(8, 3, 5), rowsAround(8, 7, 5)]).toEqual([[0, 5], [1, 6], [3, 8]]);
    expect([rowsAround(3, 2, 5), rowsAround(8, -1, 5), rowsAround(0, -1, 5)]).toEqual([[0, 3], [0, 5], [0, 0]]);
  });

  test('grows smoothly, with no jump from one width to the next', () => {
    let last = hudLayout(screen(900, 700)).scale;
    for (let w = 901; w <= 2600; w++) {
      const { scale } = hudLayout(screen(w, Math.round(w * 0.6)));
      expect(Math.abs(scale - last)).toBeLessThan(0.02);
      last = scale;
    }
  });
});

describe('HUD read-outs', () => {
  const t = (over: Partial<TelemetrySnapshot>, mission: Partial<TelemetrySnapshot['mission']> = {}): TelemetrySnapshot => ({
    ...INITIAL_TELEMETRY,
    ...over,
    mission: { ...INITIAL_TELEMETRY.mission, status: 'active', ...mission },
  });
  const labels = (s: TelemetrySnapshot) => hudReadouts(s).stats.map((x) => `${x.label} ${x.value}`);

  test('a race shows place, lap and checkpoint; cruising shows none of them, nor a clock', () => {
    expect(labels(t({}, { kind: 'circuit', totalRacers: 6, racePosition: 2, totalLaps: 3, lap: 2, totalCheckpoints: 7, checkpointIndex: 2 }))).toEqual(['Place 2/6', 'Lap 2/3', 'Checkpoint 3/7']);
    const cruise = hudReadouts(t({}, { kind: 'cruise', totalCheckpoints: 0 }));
    expect([cruise.stats, cruise.time, cruise.target]).toEqual([[], null, null]);
  });

  test('in an online race the place is the room\'s, not the local mission\'s', () => {
    const racer = (peerId: string, slot: number) => ({ peerId, name: peerId, color: [1, 1, 1] as [number, number, number], slot, ready: true, lap: 1, checkpointIndex: 0, place: null, finishMs: null, dnf: false, flags: 0, role: null });
    const race = { phase: 'racing', mode: 'race', racers: [racer('b', 1), racer('me', 0), racer('watching', -1)] } as unknown as RaceStateDTO;
    expect(onlinePlace(race, 'me')).toEqual({ place: 2, of: 2 });
    expect(onlinePlace(race, 'watching')).toBeNull();
    expect(onlinePlace({ ...race, mode: 'pursuit' }, 'me')).toBeNull();
    expect(onlinePlace({ ...race, phase: 'lobby' }, 'me')).toBeNull();
    const alone = t({}, { kind: 'circuit', totalRacers: 1, totalCheckpoints: 4 });
    expect(hudReadouts(alone, onlinePlace(race, 'me')).stats[0]).toEqual({ label: 'Place', value: '2/2' });
    expect(labels(alone)).toEqual(['Checkpoint 1/4']);
  });

  test('each other mission shows its own numbers', () => {
    const objective = { label: 'Cargo', value: '34%', meter: 0.34, danger: true };
    expect(labels(t({}, { kind: 'delivery', totalCheckpoints: 2, checkpointIndex: 1, objective }))).toEqual(['Drop 2/2', 'Cargo 34%']);
    expect(hudReadouts(t({}, { kind: 'delivery', totalCheckpoints: 2, objective })).stats[1].warn).toBe(true);
    expect(labels(t({}, { kind: 'rampage', smashGoal: 20, smashProgress: 7 }))).toEqual(['Smashed 7/20']);
    expect(labels(t({}, { kind: 'stunt', objective: { label: 'Stunt score', value: '900 / 5000', meter: 0.2, danger: false } }))).toEqual(['Stunt score 900 / 5000']);
    expect(labels(t({}, { kind: 'escape', objective: { label: 'Busted in', value: '1.2s', meter: 0.6, danger: true } }))).toEqual(['Busted in 1.2s']);
    expect(labels(t({}, { kind: 'tail', totalCheckpoints: 2, objective: { label: 'Distance', value: '42 m (20-60)', meter: null, danger: false } }))).toEqual(['Stop 1/2', 'Distance 42 m (20-60)']);
  });

  test('the clock counts down where there is a limit and up where there is none', () => {
    expect(hudReadouts(t({}, { kind: 'blitz', timeRemainingSec: 84.63 })).time).toEqual({ label: 'Time left', value: '1:24.6', warn: false });
    expect(hudReadouts(t({}, { kind: 'blitz', timeRemainingSec: 9.2 })).time?.warn).toBe(true);
    expect(hudReadouts(t({}, { kind: 'circuit', timeRemainingSec: 0, elapsedSec: 61 })).time).toEqual({ label: 'Time', value: '1:01.0' });
    expect(hudReadouts(t({}, { kind: 'circuit', timeRemainingSec: 0, elapsedSec: 61, setup: { practice: true }, totalRacers: 1 })).time).toEqual({ label: 'Practice', value: '1:01.0' });
    expect([formatClock(0), formatClock(59.99), formatClock(600)]).toEqual(['0:00.0', '0:59.9', '10:00.0']);
  });

  test('damage and engine trouble appear only when there is something to say', () => {
    const fine = hudReadouts(t({ health: 100, engineHealth: 100, nitro: 1 }));
    expect([fine.damage, fine.nitro, fine.trouble, fine.warning]).toEqual([null, 1, null, null]);
    const hurt = hudReadouts(t({ health: 70, engineHealth: 40, nitro: 0.5, policeChasing: true }));
    expect(hurt.damage).toBeCloseTo(0.6);
    expect([hurt.nitro, hurt.trouble, hurt.warning]).toEqual([0.5, 'Engine failing', 'Police chasing you']);
    expect(hudReadouts(t({ policeChasing: true, policeSearching: true })).warning).toBe('Police lost you. Stay hidden');
    expect(labels(t({ bustLeftSec: 1.24 }, { kind: 'cruise' }))).toEqual(['Busted in 1.2s']);
    expect(hudReadouts(t({ engineTempC: 120 })).trouble).toBe('Overheating');
  });

  test('a manual gearbox says when to change up, an automatic does not', () => {
    const sign = (gear: string, rpmNorm: number, transmissionMode: 'manual' | 'auto' = 'manual') => hudReadouts(t({ transmissionMode, gear, rpmNorm })).shift;
    expect([sign('M2', 0.5), sign('M2', HUD_TUNING.shiftFromRpm), sign('M2', 0.95)]).toEqual([null, 'soon', 'now']);
    expect(['manual', 'auto'].map((m) => hudReadouts(t({ transmissionMode: m as 'manual' | 'auto' })).box)).toEqual(['MT', 'AT']);
    // Nothing to change up to.
    expect([sign('M5', 0.95), sign('R', 0.95), sign('N', 0.9)]).toEqual([null, null, null]);
    expect(sign('3', 0.95, 'auto')).toBeNull();
  });

  test('the run to beat: its time until the first gate, then how far off it you are', () => {
    const gaps = (mission: Partial<TelemetrySnapshot['mission']>, over: Partial<TelemetrySnapshot> = {}) => hudReadouts(t(over, { kind: 'blitz', timeToBeatSec: 72.34, ...mission })).gaps;
    expect(gaps({})).toEqual([{ label: 'Best', value: '1:12.3' }]);
    expect(gaps({ behindBestSec: 0.84 })).toEqual([{ label: 'Best', value: '+0.8', warn: true }]);
    expect(gaps({ behindBestSec: -1.2 })).toEqual([{ label: 'Best', value: '-1.2', warn: false }]);
    expect(gaps({ timeToBeatSec: null })).toEqual([]);
    const timeTrial = { missionId: 'x', ghost: { name: 'Ann', timeMs: 72340 }, personalBestMs: null, result: null };
    expect(gaps({}, { timeTrial })[0].label).toBe('Ghost');
  });

  test('screen readers get the same in words', () => {
    const text = hudText(hudReadouts(t({ speedKmh: 88, gear: '3' }, { kind: 'circuit', totalRacers: 6, racePosition: 2, totalCheckpoints: 7, checkpointIndex: 2 })));
    expect(text).toContain('Place 2 of 6. Checkpoint 3 of 7');
    expect(text).toContain('88 km/h, gear 3');
  });
});

describe('HUD painter', () => {
  const createLinearGradient = () => ({ addColorStop: () => undefined });
  /** A canvas that only counts. */
  const fakeContext = () => {
    const drawn: string[] = [];
    const ctx = new Proxy({ canvas: { width: 100, height: 100 }, createLinearGradient } as Record<string, unknown>, {
      get: (o, k: string) =>
        k in o ? o[k] : k === 'measureText' ? (s: string) => ({ width: s.length * 10 }) : (...args: unknown[]) => void (k === 'fillText' && drawn.push(String(args[0]))),
      set: (o, k: string, v) => ((o[k] = v), true),
    });
    return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
  };

  test('a saved step fits with its button on every touch screen', () => {
    for (const [name, s] of SCREENS) {
      const l = hudLayout(s);
      // As `StepNotice` sizes it: two lines, the second one larger, and a 48 px button.
      if (l.touch) expect([name, l.notices.h >= l.font.msg * 2.25 * 1.25 + 6 + 48]).toEqual([name, true]);
    }
  });

  test('long goals fit on phones, as large as their names, and stay off the edge they are lined up on', () => {
    // Letters about as wide as Archivo Narrow's.
    const measured = () => {
      const drawn: Array<{ text: string; x: number; w: number; px: number }> = [];
      const o: Record<string, unknown> = { canvas: { width: 100, height: 100 }, createLinearGradient, font: '' };
      const px = () => Number(/([\d.]+)px/.exec(o.font as string)![1]);
      const ctx = new Proxy(o, {
        get: (_, k: string) => (k in o ? o[k] : k === 'measureText' ? (s: string) => ({ width: s.length * px() * 0.46 }) : (...a: unknown[]) => void (k === 'fillText' && drawn.push({ text: String(a[0]), x: a[1] as number, w: String(a[0]).length * px() * 0.46, px: px() }))),
        set: (_, k: string, v) => ((o[k] = v), true),
      });
      return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
    };
    const cases = {
      tail: [{ label: 'Stop', value: '1/2' }, { label: 'Distance', value: '142 m (20-160)' }],
      delivery: [{ label: 'Drop', value: '2/12' }, { label: 'Cargo', value: '100%' }],
      race: [{ label: 'Place', value: '12/12' }, { label: 'Lap', value: '3/3' }, { label: 'Checkpoint', value: '10/12' }],
      stunt: [{ label: 'Stunt score', value: '12500 / 15000 x4' }],
    };
    for (const [name, s] of SCREENS.filter(([n]) => n.includes('phone'))) {
      const l = hudLayout(s);
      for (const [kind, stats] of Object.entries(cases)) {
        const { ctx, drawn } = measured();
        new HudPainter(ctx, l, 1).paint({ ...hudReadouts({ ...INITIAL_TELEMETRY }), stats }, 0.5);
        for (const { label, value } of stats) {
          const d = drawn.find((x) => x.text === value)!;
          expect([name, kind, label, l.infoAlign === 'right' ? d.x <= l.stats.x + l.stats.w + 0.01 && d.x - d.w >= l.stats.x - 0.01 : d.x + d.w <= l.stats.x + l.stats.w + 0.01, d.px >= l.font.label * 0.9]).toEqual([name, kind, label, true, true]);
        }
      }
    }
  });

  test('the longest clock and the widest gauge keep apart, in the narrowest window too', () => {
    // Seven characters of about 0.46 times their height.
    for (const [name, s] of SCREENS) {
      const { time, font } = hudLayout(s);
      expect([name, time.w >= 7 * 0.45 * font.clock]).toEqual([name, true]);
    }
  });

  test('the run to beat fits where it is drawn', () => {
    const { ctx } = fakeContext();
    for (const [name, s] of SCREENS) {
      const l = hudLayout(s);
      const drawn: Array<{ text: string; right: number }> = [];
      const o: Record<string, unknown> = { canvas: { width: 100, height: 100 }, createLinearGradient, font: '', textAlign: 'left' };
      const wide = (text: string) => text.length * Number(/([\d.]+)px/.exec(o.font as string)![1]) * 0.46;
      const measured = new Proxy(ctx, {
        get: (_, k: string) => (k in o ? o[k] : k === 'measureText' ? (text: string) => ({ width: wide(text) }) : (...a: unknown[]) => void (k === 'fillText' && drawn.push({ text: String(a[0]), right: o.textAlign === 'left' ? (a[1] as number) + wide(String(a[0])) : wide(String(a[0])) }))),
        set: (_, k: string, v) => ((o[k] = v), true),
      });
      new HudPainter(measured, l, 1).paint({ ...hudReadouts({ ...INITIAL_TELEMETRY }), gaps: [{ label: 'Ghost', value: '+10.1' }] }, 0.5);
      const right = (text: string) => drawn.find((d) => d.text === text)!.right;
      expect([name, right('+10.1') <= l.gaps.x + l.gaps.w + 0.01]).toEqual([name, true]);
    }
  });

  test('draws again only what changed', () => {
    const { ctx, drawn } = fakeContext();
    const painter = new HudPainter(ctx, hudLayout(screen(1280, 720)), 1);
    const r = hudReadouts({ ...INITIAL_TELEMETRY, speedKmh: 50 });
    expect(painter.paint(r, 0.5)).toBe(true);
    drawn.length = 0;
    expect(painter.paint(r, 0.5)).toBe(false);
    expect(drawn).toEqual([]);
    painter.paint({ ...r, speed: 51 }, 0.5);
    expect(drawn).toEqual(['N2O', r.box, r.gear, '51', 'km/h']);
  });

  test('a region that touches the one redrawn is redrawn with it, so neither loses its edge', () => {
    const { ctx, drawn } = fakeContext();
    const painter = new HudPainter(ctx, hudLayout(screen(844, 390, true)), 2);
    const r = { ...hudReadouts({ ...INITIAL_TELEMETRY }), damage: 0.4 };
    painter.paint(r, 0.5);
    drawn.length = 0;
    painter.paint({ ...r, speed: 51 }, 0.5);
    expect(drawn).toContain('Damage');
  });
});

describe('HUD on light backgrounds', () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  test('text stands out from its outline, and the outline from snow', () => {
    expect(contrast(HUD_COLORS.text, HUD_COLORS.dark)).toBeGreaterThan(4.5);
    expect(contrast(HUD_COLORS.accent, HUD_COLORS.dark)).toBeGreaterThan(4.5);
    expect(contrast('#FFFFFF', HUD_COLORS.dark)).toBeGreaterThan(4.5);
  });

  test('every text size has an outline a pixel or more thick outside the letters', () => {
    for (const s of SCREENS) for (const px of Object.values(hudLayout(s[1]).font)) expect(outlinePx(px) / 2).toBeGreaterThanOrEqual(1);
  });
});

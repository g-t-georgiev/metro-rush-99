import { describe, expect, test } from 'bun:test';
import type { RaceStateDTO } from '@metro/shared';
import { INITIAL_TELEMETRY } from '../src/ui/initialState';
import type { TelemetrySnapshot } from '../src/game/telemetry';
import { type HudLayout, hudLayout, type HudScreen, MAX_RACERS } from '../src/ui/hud/hudLayout';
import { HUD_COLORS, HudPainter, outlinePx, overlaps } from '../src/ui/hud/hudPainter';
import { HUD_TUNING } from '../src/game/content/hudTuning';
import { formatClock, hudReadouts, hudText, onlinePlace } from '../src/ui/hud/hudReadouts';

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const screen = (width: number, height: number, touch = false, safe = NO_INSETS): HudScreen => ({ width, height, touch, safe });
/** A phone with a notch on the left and a home bar. */
const NOTCH = { top: 0, right: 47, bottom: 21, left: 47 };

const SCREENS: Array<[string, HudScreen]> = [
  ['desktop 1280x720', screen(1280, 720)],
  ['desktop 1920x1080', screen(1920, 1080)],
  ['ultrawide 2560x1080', screen(2560, 1080)],
  ['ultrawide 3440x1440', screen(3440, 1440)],
  ['desktop 1024x768', screen(1024, 768)],
  ['desktop window 800x600', screen(800, 600)],
  ['tall desktop window 600x900', screen(600, 900)],
  ['phone 844x390', screen(844, 390, true)],
  ['phone with a notch 844x390', screen(844, 390, true, NOTCH)],
  ['phone 915x412', screen(915, 412, true)],
  ['phone with a notch 915x412', screen(915, 412, true, NOTCH)],
  ['phone 667x375', screen(667, 375, true)],
  ['small phone 568x320', screen(568, 320, true)],
  ['long phone 932x430', screen(932, 430, true, NOTCH)],
  ['tablet 1024x768', screen(1024, 768, true)],
  ['tablet 1180x820', screen(1180, 820, true)],
  ['upright phone 390x844', screen(390, 844, true, { top: 47, right: 0, bottom: 34, left: 0 })],
  ['upright phone 360x640', screen(360, 640, true)],
  ['upright tablet 768x1024', screen(768, 1024, true)],
];

function parts(l: HudLayout) {
  const { stats, target, time, gaps, map, credit, mirror, drive, bars, mapButton, menu, rivals, standings, events, notices, warning, offer, buttons, frames } = l;
  // On touch screens the standings open over the rest for a moment.
  return Object.entries({ stats, target, time, gaps, map, credit, mirror, drive, bars, mapButton, menu, rivals, standings: rivals ? null : standings, events, notices, warning, offer, frames, ...buttons }).filter((e): e is [string, NonNullable<(typeof e)[1]>] => e[1] !== null);
}

describe('HUD layout', () => {
  for (const [name, s] of SCREENS) {
    test(`${name}: nothing overlaps or leaves the screen`, () => {
      const all = parts(hudLayout(s));
      for (const [a, r] of all) {
        expect([a, r.w > 0 && r.h > 0]).toEqual([a, true]);
        const inside = r.x >= s.safe.left && r.y >= s.safe.top && r.x + r.w <= s.width - s.safe.right + 0.01 && r.y + r.h <= s.height - s.safe.bottom + 0.01;
        expect([a, inside]).toEqual([a, true]);
        for (const [b, q] of all) if (a < b) expect([a, b, overlaps(r, q)]).toEqual([a, b, false]);
      }
    });
  }

  test('every touch button is big enough for a finger', () => {
    for (const [name, s] of SCREENS) {
      const l = hudLayout(s);
      if (!l.buttons) continue;
      for (const [b, r] of Object.entries({ map: l.mapButton, menu: l.menu, rivals: l.rivals!, ...l.buttons })) expect([name, b, Math.min(r.w, r.h) >= 44]).toEqual([name, b, true]);
    }
  });

  test('matches the drawn design at its own two sizes', () => {
    const d = hudLayout(screen(1280, 720));
    expect([d.stats.x, d.stats.y]).toEqual([36, 30]);
    expect(d.map).toEqual({ x: 36, y: 488, w: 200, h: 200 });
    expect([1280 - d.drive.x - d.drive.w, 720 - d.drive.y - d.drive.h, d.drive.w]).toEqual([36, 32, 300]);
    expect([1280 - d.bars.x - d.bars.w, 720 - d.bars.y - d.bars.h, d.bars.w]).toEqual([372, 34, 110]);
    expect(d.font).toMatchObject({ label: 20, value: 52, gear: 44, speed: 116, unit: 24 });

    const p = hudLayout(screen(844, 390, true));
    const at = (r: { x: number; y: number; w: number }) => [r.x, r.y, r.w];
    expect(at(p.map)).toEqual([24, 14, 96]);
    // The goals and the clock along the bottom, between the arrows and the horn; the mirror at the top edge.
    expect([p.stats.x, p.stats.y, p.time.x, p.time.y]).toEqual([200, 320, 508, 320]);
    expect(p.mirror!.y).toBeLessThanOrEqual(8);
    expect(p.target.y).toBeCloseTo(p.mirror!.y + p.mirror!.h + 6, 5);
    expect(p.warning!.x + p.warning!.w / 2).toBe(422);
    expect([p.offer!.x + p.offer!.w, p.offer!.y + p.offer!.h]).toEqual([p.buttons!.horn.x + p.buttons!.horn.w, p.buttons!.horn.y - 8]);
    expect([d.warning, d.offer]).toEqual([null, null]);
    expect(at(p.drive)).toEqual([610, 62, 152]);
    const b = p.buttons!;
    expect([at(b.steerLeft), at(b.steerRight), at(b.brake), at(b.gas), at(b.slide)]).toEqual([[24, 298, 72], [108, 298, 72], [664, 306, 64], [740, 286, 84], [676, 236, 52]]);
    expect([at(p.menu), at(p.mapButton), at(p.rivals!)]).toEqual([[780, 14, 44], [728, 14, 44], [676, 14, 44]]);
    expect([d.menu.x + d.menu.w, d.menu.y, d.time.y]).toEqual([1244, 30, 76]);
    expect([d.standings.x, d.standings.w, d.standingsRow]).toEqual([36, 220, { h: 26, gap: 2, font: 17 }]);
    expect([p.standings.x + p.standings.w, p.standings.w, p.standingsRow.h]).toEqual([668, 186, 22]);
  });

  test('a full grid fits in the standings, readable, on every screen', () => {
    for (const [name, s] of SCREENS) {
      const { standings: box, standingsRow: row } = hudLayout(s);
      const fits = MAX_RACERS * (row.h + row.gap) <= box.h + 0.01 && box.x >= s.safe.left && box.y >= s.safe.top && box.x + box.w <= s.width - s.safe.right && box.y + box.h <= s.height - s.safe.bottom;
      expect([name, fits, row.font >= 9, row.font < row.h]).toEqual([name, true, true, true]);
    }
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

  test('damage, N2O and engine trouble appear only when there is something to say', () => {
    const fine = hudReadouts(t({ health: 100, engineHealth: 100, nitro: 1 }));
    expect([fine.damage, fine.nitro, fine.trouble, fine.warning]).toEqual([null, null, null, null]);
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
    // Nothing to change up to.
    expect([sign('M5', 0.95), sign('R', 0.95), sign('N', 0.9)]).toEqual([null, null, null]);
    expect(sign('3', 0.95, 'auto')).toBeNull();
  });

  test('in a race the seconds to the cars ahead and behind show, for the ones there are', () => {
    const row = (id: string, gap: string, me = false) => ({ id, place: 1, name: id, me, gap });
    const gaps = (standings: TelemetrySnapshot['standings'], mission = {}) => hudReadouts(t({ standings }, { kind: 'circuit', totalRacers: 3, racePosition: 2, ...mission })).gaps;
    const [ahead, behind] = [{ label: 'Ahead', value: '1.4' }, { label: 'Behind', value: '0.8' }];
    expect(gaps([row('a', '-3.0'), row('b', '-1.4'), row('me', '', true), row('c', '+0.8'), row('d', '+2.0')])).toEqual([ahead, behind]);
    expect(gaps([row('me', '', true), row('c', '+0.8')])).toEqual([behind]);
    // On the grid there is nothing to say; one that is out is not raced; over is over.
    expect(gaps([row('a', ''), row('me', '', true), row('c', 'Out')])).toEqual([]);
    expect(gaps([row('b', '-1.4'), row('me', '', true)], { status: 'completed' })).toEqual([]);
    expect(gaps(null)).toEqual([]);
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
  /** A canvas that only counts. */
  const fakeContext = () => {
    const drawn: string[] = [];
    const ctx = new Proxy({ canvas: { width: 100, height: 100 } } as Record<string, unknown>, {
      get: (o, k: string) =>
        k in o ? o[k] : k === 'measureText' ? (s: string) => ({ width: s.length * 10 }) : (...args: unknown[]) => void (k === 'fillText' && drawn.push(String(args[0]))),
      set: (o, k: string, v) => ((o[k] = v), true),
    });
    return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
  };

  test('on phones a saved step fits with its button, also beside an offer, and longer messages get the rest', () => {
    for (const [name, s] of SCREENS) {
      const l = hudLayout(s);
      if (!l.tallNotices) continue;
      // As `App` and `StepNotice` size them: two lines and a 48 px button.
      const px = Math.max(14, Math.min(30, 16 * l.scale));
      expect([name, l.notices.h >= px * 2.25 * 1.25 + 6 + 48]).toEqual([name, true]);
      expect([name, l.tallNotices.h >= l.notices.h, overlaps(l.tallNotices, l.stats), overlaps(l.tallNotices, l.time)]).toEqual([name, true, false, false]);
      expect([name, overlaps(l.tallNotices, l.buttons!.horn), overlaps(l.tallNotices, l.buttons!.signalRight)]).toEqual([name, false, false]);
    }
  });

  test('long goals fit on phones, beside the clock and as large as their names', () => {
    // Letters about as wide as Archivo Narrow's.
    const measured = () => {
      const drawn: Array<{ text: string; x: number; w: number; px: number }> = [];
      const o: Record<string, unknown> = { canvas: { width: 100, height: 100 }, font: '' };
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
          expect([name, kind, label, d.x + d.w <= l.stats.x + l.stats.w + 0.01, d.px >= l.font.label * 0.9]).toEqual([name, kind, label, true, true]);
        }
      }
    }
  });

  test('the gaps fit where they are drawn', () => {
    const { ctx } = fakeContext();
    for (const [name, s] of SCREENS) {
      const l = hudLayout(s);
      const drawn: Array<{ text: string; right: number }> = [];
      const o: Record<string, unknown> = { canvas: { width: 100, height: 100 }, font: '', textAlign: 'left' };
      const wide = (text: string) => text.length * Number(/([\d.]+)px/.exec(o.font as string)![1]) * 0.46;
      const measured = new Proxy(ctx, {
        get: (_, k: string) => (k in o ? o[k] : k === 'measureText' ? (text: string) => ({ width: wide(text) }) : (...a: unknown[]) => void (k === 'fillText' && drawn.push({ text: String(a[0]), right: o.textAlign === 'left' ? (a[1] as number) + wide(String(a[0])) : wide(String(a[0])) }))),
        set: (_, k: string, v) => ((o[k] = v), true),
      });
      new HudPainter(measured, l, 1).paint({ ...hudReadouts({ ...INITIAL_TELEMETRY }), gaps: [{ label: 'Ahead', value: '12.4' }, { label: 'Behind', value: '10.8' }, { label: 'Ghost', value: '+10.1' }] }, 0.5);
      const right = (text: string) => drawn.find((d) => d.text === text)!.right;
      expect([name, Math.max(...['12.4', '10.8', '+10.1'].map(right)) <= l.gaps.x + l.gaps.w + 0.01]).toEqual([name, true]);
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
    expect(drawn).toEqual([r.gear, '51', 'km/h']);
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

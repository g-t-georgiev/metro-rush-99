import { describe, expect, test } from 'bun:test';
import { hudLayout } from '../src/ui/hud/hudLayout';
import { type LockHost, lockLandscape } from '../src/ui/landscapeLock';
import { cameraSide, rectOnStage, stageFor, toStage, type Viewport } from '../src/ui/stage';

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
const phone = (width: number, height: number, over: Partial<Viewport> = {}): Viewport => ({ width, height, safe: NONE, coarse: true, upright: height > width, ...over });

describe('stage', () => {
  test('a phone held upright gets a landscape stage', () => {
    expect(stageFor(phone(390, 844))).toMatchObject({ turned: true, width: 844, height: 390 });
    expect(stageFor(phone(844, 390))).toMatchObject({ turned: false, width: 844, height: 390 });
    // The address bar coming and going only changes the length.
    expect(stageFor(phone(390, 740))).toMatchObject({ turned: true, width: 740, height: 390 });
  });

  test('desktop windows and touch laptops are never turned', () => {
    expect(stageFor(phone(500, 900, { coarse: false })).turned).toBe(false);
    expect(stageFor(phone(1200, 1900, { coarse: false })).turned).toBe(false);
  });

  test('a tablet held upright gets a landscape stage too, but not half of one that lies down', () => {
    expect(stageFor(phone(820, 1180))).toMatchObject({ turned: true, width: 1180, height: 820 });
    expect(stageFor(phone(1180, 820)).turned).toBe(false);
    expect(stageFor(phone(585, 820, { upright: false })).turned).toBe(false);
  });

  test('a phone lying down is not turned by a window that is narrow for another reason', () => {
    expect(stageFor(phone(300, 390, { upright: false })).turned).toBe(false);
    expect(stageFor(phone(412, 350, { upright: true })).turned).toBe(false);
  });

  test('the notch at the top of an upright phone is at the left of the stage', () => {
    const s = stageFor(phone(390, 844, { safe: { top: 47, right: 1, bottom: 34, left: 2 } }));
    expect(s.safe).toEqual({ left: 47, right: 34, top: 1, bottom: 2 });
    // What is as high up as the camera makes way for it.
    expect(hudLayout({ ...s, touch: true }).standings.x).toBeGreaterThanOrEqual(47);
  });

  test('a phone on its side keeps only the side of its camera free', () => {
    const both = { top: 0, right: 62, bottom: 20, left: 62 };
    expect([cameraSide(both, 90), cameraSide(both, -90)]).toEqual([{ ...both, right: 0 }, { ...both, left: 0 }]);
    // Upright, or where it is not known: both, to be sure. One side alone is right already.
    expect([cameraSide(both, 0), cameraSide(both, undefined), cameraSide({ ...both, left: 30, right: 0 }, -90)]).toEqual([both, both, { ...both, left: 30, right: 0 }]);
  });

  test('touches land on the button drawn under the finger', () => {
    const stage = stageFor(phone(390, 844));
    const { gas, steerLeft } = hudLayout({ ...stage, touch: true }).buttons!;
    for (const b of [gas, steerLeft]) {
      const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
      // Where the CSS turn puts the button's middle: rotate(90deg) about the corner at (390, 0).
      const onGlass = { x: 390 - cy, y: cx };
      expect(toStage(stage, onGlass.x, onGlass.y)).toEqual({ x: cx, y: cy });
      const rect = { left: 390 - b.y - b.h, top: b.x, width: b.h, height: b.w };
      expect(rectOnStage(stage, rect)).toEqual(b);
    }
    // Held upright and read turned: down the glass is right, and left on the glass is down.
    const [a, down, left] = [toStage(stage, 200, 300), toStage(stage, 200, 310), toStage(stage, 190, 300)];
    expect([down.x - a.x, down.y - a.y, left.x - a.x, left.y - a.y]).toEqual([10, 0, 0, 10]);
  });

  test('a stage that is not turned leaves positions alone', () => {
    const stage = stageFor(phone(844, 390));
    expect(toStage(stage, 12, 34)).toEqual({ x: 12, y: 34 });
    expect(rectOnStage(stage, { left: 1, top: 2, width: 3, height: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 });
  });
});

describe('landscape lock', () => {
  const host = (over: Partial<LockHost> = {}) => {
    const calls: string[] = [];
    const ok = (name: string) => async () => void calls.push(name);
    return { calls, host: { fullscreen: false, installed: false, requestFullscreen: ok('enter'), exitFullscreen: ok('exit'), lockLandscape: ok('lock'), ...over } satisfies LockHost };
  };

  test('a browser tab goes full screen first, an installed app does not need to', async () => {
    const tab = host();
    expect(await lockLandscape(tab.host)).toBe(true);
    expect(tab.calls).toEqual(['enter', 'lock']);
    const app = host({ installed: true });
    expect(await lockLandscape(app.host)).toBe(true);
    expect(app.calls).toEqual(['lock']);
  });

  test('without a lock the page never goes full screen, and a refused lock leaves it again', async () => {
    const iphone = host({ lockLandscape: null });
    expect(await lockLandscape(iphone.host)).toBe(false);
    expect(iphone.calls).toEqual([]);
    const refused = host({ lockLandscape: () => Promise.reject(new Error('no')) });
    expect(await lockLandscape(refused.host)).toBe(false);
    expect(refused.calls).toEqual(['enter', 'exit']);
  });
});

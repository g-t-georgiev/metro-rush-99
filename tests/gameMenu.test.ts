import { describe, expect, test } from 'bun:test';
import { DEFAULT_KEY_BINDINGS } from '@metro/sim/engine/input/types';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { GameInputController } from '../src/engine/input';
import { stoppingInputs } from '../src/game/autoStop';
import { menuLock, type MenuLockState } from '../src/game/menuLock';
import { CityPreference } from '../src/game/services/CityPreference';
import { keyName } from '../src/ui/menu/keyName';
import { mapPageLayout, menuHeaderPx } from '../src/ui/menu/menuLayout';

const DT = 1 / 60;

describe('the menu while the city goes on', () => {
  test('the car brakes to a stop by itself and stays there, never into reverse', () => {
    const level = getLevel('midtown-classic')!;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.startMission(level.missions.find((m) => m.kind === 'cruise')!.id);
    sim.roamers.enabled = sim.traffic.enabled = sim.police.enabled = false;
    sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    for (let t = 0; t < 3; t += DT) sim.step(DT);
    expect(sim.vehicle.forwardSpeedMs).toBeGreaterThan(15);
    let slowest = Infinity;
    for (let t = 0; t < 8; t += DT) {
      sim.setPlayerInput(stoppingInputs(sim.vehicle.forwardSpeedMs));
      sim.step(DT);
      slowest = Math.min(slowest, sim.vehicle.forwardSpeedMs);
    }
    expect(slowest).toBeGreaterThan(-0.5);
    expect(Math.abs(sim.vehicle.forwardSpeedMs)).toBeLessThan(0.3);
  });

  test('nothing pressed or held in the menu reaches the car, then or after it closes', () => {
    const g = globalThis as { window?: unknown };
    const before = Object.getOwnPropertyDescriptor(g, 'window');
    g.window = { localStorage: { getItem: () => null, setItem() {} } };
    try {
      const input = new GameInputController();
      input.setAdapterEnabled('gamepad', false);
      input.touch.setActionState('throttle', 1);
      input.beginStep();
      expect(input.getDriveInputs().throttle).toBe(1);
      // The pedals leave the screen with the finger still down: no release ever comes.
      input.setSuspended(true);
      input.touch.triggerPress('nextMission');
      input.beginStep();
      expect([input.wasPressed('nextMission'), input.getDriveInputs().throttle]).toEqual([false, 0]);
      input.touch.triggerPress('openWorldMap');
      input.setSuspended(false);
      input.beginStep();
      expect([input.wasPressed('openWorldMap'), input.getDriveInputs().throttle]).toEqual([false, 0]);
      input.touch.triggerPress('horn');
      input.beginStep();
      expect(input.wasPressed('horn')).toBe(true);
    } finally {
      if (before) Object.defineProperty(g, 'window', before);
      else delete g.window;
    }
  });
});

describe('what the menu offers', () => {
  test('no car change, repair or fast travel in an event or a chase, and it says which', () => {
    const s = (over: Partial<MenuLockState> = {}) => menuLock({ missionKind: 'cruise', missionStatus: 'active', onlineRacing: false, streetRacing: false, chased: false, ...over });
    expect(s()).toBeNull();
    expect(s({ chased: true })).toBe('chase');
    expect(s({ missionKind: 'circuit' })).toBe('event');
    expect(s({ missionKind: 'escape', chased: true })).toBe('event');
    expect(s({ missionKind: 'circuit', missionStatus: 'idle' })).toBeNull();
    expect(s({ missionKind: 'circuit', missionStatus: 'failed' })).toBeNull();
    expect([s({ onlineRacing: true }), s({ streetRacing: true })]).toEqual(['event', 'event']);
  });

  test('without the test tools a saved theme gives way to the city\'s own', () => {
    const store = { getItem: () => JSON.stringify({ levelId: 'midtown', themeId: 'harbor-dusk' }), setItem() {} };
    expect(new CityPreference(store).load().themeId).toBe('harbor-dusk');
    expect(new CityPreference(store, undefined, false).load()).toEqual({ levelId: 'midtown', themeId: 'metro-1999' });
  });

  test('the map page fits every screen, with room for the events', () => {
    const none = { top: 0, right: 0, bottom: 0, left: 0 };
    const screens: Array<[number, number, typeof none]> = [
      [1280, 720, none],
      [2560, 1080, none],
      [800, 600, none],
      [600, 900, none],
      [844, 390, { top: 0, right: 47, bottom: 21, left: 47 }],
      [667, 375, none],
      [568, 320, none],
      [768, 1024, none],
    ];
    for (const [width, height, safe] of screens) {
      const screen = { width, height, safe };
      const { beside, pad, mapPx } = mapPageLayout(screen);
      const w = width - safe.left - safe.right - 2 * pad;
      const h = height - safe.top - safe.bottom - menuHeaderPx(screen) - 2 * pad;
      const left = beside ? w - mapPx : h - mapPx;
      expect([width, height, mapPx <= w && mapPx <= h, mapPx >= 220, left >= 200]).toEqual([width, height, true, true, true]);
    }
  });

  test('keys are named as a player knows them', () => {
    expect([DEFAULT_KEY_BINDINGS.openWorldMap[0], 'ArrowUp', 'ShiftLeft', 'Space'].map(keyName)).toEqual(['M', 'Up', 'Left Shift', 'Space']);
  });
});

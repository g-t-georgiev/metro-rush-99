import { describe, expect, mock, test } from 'bun:test';
import { GameEventBus } from '../src/game/events/GameEventBus';
import { GameHost } from '../src/game/GameHost';
import { CityPreference } from '../src/game/services/CityPreference';

interface TestEvents {
  PING: number;
  BARE: undefined;
}

describe('GameEventBus', () => {
  test('delivers typed payloads and unsubscribes', () => {
    const bus = new GameEventBus<TestEvents>();
    const seen: number[] = [];
    const off = bus.on('PING', (n) => seen.push(n));
    bus.emit('PING', 1);
    off();
    bus.emit('PING', 2);
    expect(seen).toEqual([1]);
    expect(bus.listenerCount('PING')).toBe(0);
  });

  test('payload-less events take no argument', () => {
    const bus = new GameEventBus<TestEvents>();
    const fn = mock(() => {});
    bus.on('BARE', fn);
    bus.emit('BARE');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test('one failing listener does not stop the others', () => {
    const bus = new GameEventBus<TestEvents>();
    const after = mock(() => {});
    const errorSpy = mock(() => {});
    const original = console.error;
    console.error = errorSpy;
    bus.on('PING', () => {
      throw new Error('boom');
    });
    bus.on('PING', after);
    bus.emit('PING', 1);
    console.error = original;
    expect(after).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe('GameHost', () => {
  test('caches the latest state events for late subscribers', () => {
    const host = new GameHost();
    expect(host.getLatest('TELEMETRY')).toBeUndefined();
    host.events.emit('NETWORK_STATUS', {
      wsState: 'offline',
      wsRttMs: 0,
      roomId: 'r',
      localPeerId: null,
      callsign: 'c',
      peers: [],
      netConditions: null,
      race: null,
      raceReceivedAt: 0,
      authority: 'client',
      prediction: null,
      refused: null,
      directLinks: false,
    });
    expect(host.getLatest('NETWORK_STATUS')?.wsState).toBe('offline');
    expect(host.getState().status).toBe('detached');
  });

  test('the menu stops the world only while nobody else is in it', () => {
    const host = new GameHost();
    host.setMenuOpen(true);
    expect(host.getState().paused).toBe(true);
    host.setMenuOpen(false);
    expect(host.getState().paused).toBe(false);

    const g = globalThis as { window?: unknown };
    const before = Object.getOwnPropertyDescriptor(g, 'window');
    g.window = { addEventListener() {}, removeEventListener() {} };
    try {
      const calls: string[] = [];
      let status: (snap: never) => void = () => {};
      const world = {
        canPause: true,
        realtime: { joinedRoom: () => null, subscribe: (fn: typeof status) => ((status = fn), () => {}) },
        storage: { subscribe: () => () => {} },
        getMapLayout: () => null,
        start() {},
        stop() {},
        setPaused: (on: boolean) => void calls.push(`paused ${on}`),
        setMenuOpen: (on: boolean) => void calls.push(`menu ${on}`),
      };
      const online = new GameHost(() => world as never);
      online.attach({ addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement);
      online.setMenuOpen(true);
      expect(calls.splice(0).slice(-2)).toEqual(['menu true', 'paused true']);
      // Somebody joins: the world goes on under the open menu, and stops again when they leave.
      world.canPause = false;
      status({} as never);
      expect(calls.splice(0)).toEqual(['menu true', 'paused false']);
      expect(online.getState().paused).toBe(false);
      world.canPause = true;
      status({} as never);
      expect(online.getState().paused).toBe(true);
      online.setMenuOpen(false);
      expect(online.getState().paused).toBe(false);
      online.detach();
    } finally {
      if (before) Object.defineProperty(g, 'window', before);
      else delete g.window;
    }
  });

  test('selecting a city is remembered, and a repeat of the current one is a no-op', () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const factory = mock(() => {
      throw new Error('no world is built while detached');
    });
    const host = new GameHost(factory, new CityPreference(store));
    expect(host.getCity()).toEqual({ levelId: 'midtown', themeId: 'metro-1999' });
    host.selectCity({ levelId: 'midtown', themeId: 'harbor-dusk' });
    expect(host.getCity().themeId).toBe('harbor-dusk');
    expect(new GameHost(factory, new CityPreference(store)).getCity().themeId).toBe('harbor-dusk');
    host.selectCity({ levelId: 'midtown', themeId: 'no-such-theme' });
    expect(host.getCity().themeId).toBe('metro-1999'); // unknown ids fall back to the default city
    expect(factory).not.toHaveBeenCalled();
  });
});

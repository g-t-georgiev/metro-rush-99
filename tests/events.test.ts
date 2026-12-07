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

  test('pause reasons stack: paused until every reason is released', () => {
    const host = new GameHost();
    host.setPauseReason('drawer', true);
    host.setPauseReason('controls', true);
    host.setPauseReason('drawer', false);
    expect(host.getState().paused).toBe(true);
    host.setPauseReason('controls', false);
    expect(host.getState().paused).toBe(false);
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

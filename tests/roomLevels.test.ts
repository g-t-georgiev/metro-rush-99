import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WsClientMessage, WsServerMessage } from '@metro/shared';
import { getLevel } from '@metro/sim/game/content/levels';
import { bakedLevel } from '../apps/server/src/content/bakedLevels';
import { RealtimeHub } from '../apps/server/src/RealtimeHub';
import { GameHost } from '../src/game/GameHost';
import type { GameWorld } from '../src/game/gameWorld';
import { CityPreference } from '../src/game/services/CityPreference';
import { openRoomId, readNetSessionParams } from '../src/network/sessionParams';

describe('rooms play one level (server)', () => {
  let server: http.Server | null = null;
  let hub: RealtimeHub | null = null;
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const s of sockets.splice(0)) s.close();
    hub?.dispose();
    hub = null;
    if (server) await new Promise<void>((res) => server!.close(() => res()));
    server = null;
  });

  async function start(): Promise<string> {
    server = http.createServer();
    hub = new RealtimeHub(server, { raceTickMs: 20 });
    await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res));
    return `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  }

  interface Client {
    ws: WebSocket;
    msgs: WsServerMessage[];
    send: (msg: WsClientMessage) => void;
  }

  async function connect(url: string): Promise<Client> {
    const ws = new WebSocket(url);
    sockets.push(ws);
    const msgs: WsServerMessage[] = [];
    ws.onmessage = (ev) => msgs.push(JSON.parse(String(ev.data)) as WsServerMessage);
    await new Promise<void>((res) => {
      ws.onopen = () => res();
    });
    return { ws, msgs, send: (msg) => ws.send(JSON.stringify(msg)) };
  }

  const join = (c: Client, roomId: string, levelId?: string) =>
    c.send({ type: 'room:join', roomId, name: 'P', color: [1, 0, 0], ...(levelId ? { levelId } : {}) });
  const count = (c: Client, type: WsServerMessage['type']) => c.msgs.filter((m) => m.type === type).length;

  async function until(pred: () => boolean, ms = 2000): Promise<void> {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  test('the first player sets the level; a player on another level is told which one', async () => {
    const url = await start();
    const [a, b] = [await connect(url), await connect(url)];
    join(a, 'crew', 'chicago');
    await until(() => count(a, 'room:welcome') === 1);
    expect(a.msgs.find((m) => m.type === 'room:welcome')).toMatchObject({ roomId: 'crew', levelId: 'chicago' });
    expect(hub!.getRoomSummaries()).toEqual([{ roomId: 'crew', levelId: 'chicago', peerCount: 1, peers: ['P'] }]);

    join(b, 'crew', 'midtown');
    await until(() => count(b, 'room:refused') === 1);
    expect(b.msgs.find((m) => m.type === 'room:refused')).toEqual({
      type: 'room:refused',
      roomId: 'crew',
      reason: 'other_level',
      levelId: 'chicago',
    });
    expect(hub!.getRoomSummaries()[0].peerCount).toBe(1);

    // The client loads Chicago and joins again.
    join(b, 'crew', 'chicago');
    await until(() => count(b, 'room:welcome') === 1);
    expect(hub!.getRoomSummaries()[0].peerCount).toBe(2);
  });

  test('a client that names no level joins any room, and does not set its level', async () => {
    const url = await start();
    const [a, b] = [await connect(url), await connect(url)];
    join(a, 'mixed');
    await until(() => count(a, 'room:welcome') === 1);
    expect(a.msgs.find((m) => m.type === 'room:welcome')).not.toHaveProperty('levelId');
    join(b, 'mixed', 'chicago');
    await until(() => count(b, 'room:welcome') === 1);
    expect(hub!.getRoomSummaries()[0].levelId).toBe('chicago');
  });

  test('a player alone in a room can take it to another level', async () => {
    const url = await start();
    const a = await connect(url);
    join(a, 'solo', 'midtown');
    await until(() => count(a, 'room:welcome') === 1);
    join(a, 'solo', 'chicago');
    await until(() => count(a, 'room:welcome') === 2);
    expect(hub!.getRoomSummaries()).toMatchObject([{ roomId: 'solo', levelId: 'chicago', peerCount: 1 }]);
  });

  test('a race on another level cannot be picked in the room', async () => {
    // The running server has it ready; making it takes longer than anybody waits here.
    bakedLevel(getLevel('midtown'));
    const url = await start();
    const a = await connect(url);
    join(a, 'track', 'midtown');
    await until(() => count(a, 'room:welcome') === 1);
    a.send({ type: 'race:select', levelId: 'chicago', missionId: 'chicago-loop-race' });
    a.send({ type: 'race:select', levelId: 'midtown', missionId: 'blitz-harbor-dash' });
    await until(() => a.msgs.some((m) => m.type === 'race:state' && m.race.levelId !== null));
    const picked = a.msgs.filter((m) => m.type === 'race:state').map((m) => (m.type === 'race:state' ? m.race.levelId : null));
    expect(picked).not.toContain('chicago');
    expect(picked).toContain('midtown');
  });
});

describe('rooms per city (client)', () => {
  test('each city has its own open room', () => {
    expect(openRoomId('midtown')).toBe('midtown-open');
    expect(openRoomId('chicago')).toBe('chicago-open');
    expect(readNetSessionParams('').roomId).toBeNull();
  });

  interface FakeRealtime {
    joined: string | null;
    joinedRoom: () => string | null;
    subscribe: () => () => void;
    onRoomOnOtherLevel: ((roomId: string, levelId: string) => void) | null;
  }
  interface FakeWorld {
    city: string;
    roomOnStart: string | null;
    realtime: FakeRealtime;
  }

  function hostWithFakeWorlds(
    ensureLevel: (id: string) => Promise<boolean> = async () => false,
  ): { host: GameHost; worlds: FakeWorld[]; restore: () => void } {
    const g = globalThis as { window?: unknown };
    const hadWindow = 'window' in g;
    const previous = g.window;
    g.window = { addEventListener() {}, removeEventListener() {} };
    const worlds: FakeWorld[] = [];
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const host = new GameHost((_canvas, _events, city) => {
      const realtime: FakeRealtime = {
        joined: null,
        joinedRoom: () => realtime.joined,
        subscribe: () => () => {},
        onRoomOnOtherLevel: null,
      };
      const world = {
        city: city.levelId,
        roomOnStart: null as string | null,
        realtime,
        storage: { subscribe: () => () => {} },
        getMapLayout: () => null,
        start() {},
        stop() {},
        setPaused() {}, setMenuOpen() {}, canPause: true,
        captureSessionState: () => ({}),
        restoreSessionState() {},
        restorePreferences() {},
      };
      worlds.push(world);
      return world as unknown as GameWorld;
    }, new CityPreference(store), ensureLevel);
    const canvas = { addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement;
    host.attach(canvas);
    return {
      host,
      worlds,
      restore: () => {
        host.detach();
        if (hadWindow) g.window = previous;
        else delete g.window;
      },
    };
  }

  test('a rebuild keeps the room, a city change moves to its open room, a room on another city loads it', () => {
    const { host, worlds, restore } = hostWithFakeWorlds();
    try {
      expect(worlds).toHaveLength(1);
      expect(worlds[0].roomOnStart).toBeNull(); // the URL's room, else the city's open room
      worlds[0].realtime.joined = 'friends';

      // New theme, same level: still with your friends.
      host.selectCity({ levelId: 'midtown', themeId: 'harbor-dusk' });
      expect(worlds[1].roomOnStart).toBe('friends');

      // The World tab picks Chicago: Chicago's open room.
      host.selectCity({ levelId: 'chicago', themeId: 'metro-1999' });
      expect(worlds[2]).toMatchObject({ city: 'chicago', roomOnStart: 'chicago-open' });

      // Joining a room that plays Midtown loads Midtown and joins it from there.
      worlds[2].realtime.onRoomOnOtherLevel?.('crew', 'midtown');
      expect(worlds[3]).toMatchObject({ city: 'midtown', roomOnStart: 'crew' });
      expect(host.getCity()).toEqual({ levelId: 'midtown', themeId: 'metro-1999' });

      // A city this build does not have leaves the player where they are.
      worlds[3].realtime.onRoomOnOtherLevel?.('future', 'atlantis');
      expect(worlds).toHaveLength(4);
    } finally {
      restore();
    }
  });
});

describe('rooms on a downloadable city', () => {
  test('joining a room on a city this device lacks downloads it first', async () => {
    const { ContentFormat } = await import('@metro/content');
    const { GAME_CONTENT } = await import('@metro/sim/game/content/catalog');
    const fs = await import('node:fs');
    const pathMod = await import('node:path');
    const raw = JSON.parse(fs.readFileSync(pathMod.resolve(import.meta.dir, '../content/packs/old-midtown/level.json'), 'utf8'));
    const asked: string[] = [];
    const g = globalThis as { window?: unknown };
    const hadWindow = 'window' in g;
    g.window = { addEventListener() {}, removeEventListener() {} };
    const cities: string[] = [];
    const rooms: Array<string | null> = [];
    const host = new GameHost(
      (_c, _e, city) => {
        cities.push(city.levelId);
        const world = {
          roomOnStart: null as string | null,
          realtime: { joinedRoom: () => null, subscribe: () => () => {}, onRoomOnOtherLevel: null as null | ((r: string, l: string) => void) },
          storage: { subscribe: () => () => {} },
          getMapLayout: () => null,
          start() {
            rooms.push(world.roomOnStart);
          },
          stop() {},
          setPaused() {}, setMenuOpen() {}, canPause: true,
          captureSessionState: () => ({}),
          restoreSessionState() {},
          restorePreferences() {},
        };
        return world as unknown as GameWorld;
      },
      new CityPreference({ getItem: () => null, setItem: () => undefined }),
      async (id) => {
        asked.push(id);
        GAME_CONTENT.add(ContentFormat.Level, id, { ...raw, missions: raw.missions } as never);
        return true;
      },
    );
    try {
      host.attach({ addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement);
      (host.getWorld() as unknown as { realtime: { onRoomOnOtherLevel: (r: string, l: string) => void } }).realtime.onRoomOnOtherLevel('retro', 'old-midtown');
      await new Promise((r) => setTimeout(r, 0));
      expect(asked).toEqual(['old-midtown']);
      expect(cities).toEqual(['midtown', 'old-midtown']);
      expect(rooms[1]).toBe('retro');
    } finally {
      host.detach();
      GAME_CONTENT.remove(ContentFormat.Level, 'old-midtown');
      if (!hadWindow) delete g.window;
    }
  });
});

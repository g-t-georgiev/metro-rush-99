import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { WsServerMessage } from '@metro/shared';
import { readServerConfig } from '../apps/server/src/config';
import { DEFAULT_HUB_LIMITS, HubLimits, RealtimeHub } from '../apps/server/src/RealtimeHub';

describe('server config from the environment', () => {
  test('local defaults when nothing is set', () => {
    const c = readServerConfig({}, '/srv/app');
    expect(c).toEqual({
      port: 3000,
      host: '0.0.0.0',
      dbPath: path.resolve('/srv/app', 'data', 'metro_rush.sqlite'),
      authority: 'client',
      trustProxy: false,
      limits: DEFAULT_HUB_LIMITS,
      ice: { servers: null, cloudflare: null },
    });
  });

  test('a deploy sets port, volume, authority, proxy and limits', () => {
    const c = readServerConfig({
      PORT: '8080',
      HOST: '127.0.0.1',
      DATA_DIR: '/data',
      NET_AUTHORITY: 'server',
      TRUST_PROXY: 'true',
      MAX_CONNECTIONS: '64',
      MAX_CONNECTIONS_PER_IP: '4',
      MAX_ROOMS: '10',
      MAX_ROOM_PEERS: '6',
    });
    expect(c.port).toBe(8080);
    expect(c.host).toBe('127.0.0.1');
    expect(c.dbPath).toBe(path.join('/data', 'metro_rush.sqlite'));
    expect(c.authority).toBe('server');
    expect(c.trustProxy).toBe(true);
    expect(c.limits).toMatchObject({ maxConnections: 64, maxConnectionsPerIp: 4, maxRooms: 10, maxPeersPerRoom: 6 });
  });

  test('nonsense fails at start instead of running half right', () => {
    expect(() => readServerConfig({ PORT: 'eighty' })).toThrow();
    expect(() => readServerConfig({ NET_AUTHORITY: 'peer' })).toThrow();
    expect(() => readServerConfig({ MAX_ROOM_PEERS: '20' })).toThrow();
    expect(() => readServerConfig({ MAX_CONNECTIONS: '0' })).toThrow();
  });
});

describe('hub limits', () => {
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

  async function start(limits: Partial<HubLimits>, trustProxy = false): Promise<string> {
    server = http.createServer();
    hub = new RealtimeHub(server, { limits, trustProxy, raceTickMs: 1000 });
    await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res));
    return `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  }

  interface Client {
    ws: WebSocket;
    msgs: WsServerMessage[];
    closed: Promise<{ code: number; reason: string }>;
  }

  async function connect(url: string, headers?: Record<string, string>): Promise<Client> {
    const ws = new WebSocket(url, headers ? ({ headers } as unknown as string[]) : undefined);
    sockets.push(ws);
    const msgs: WsServerMessage[] = [];
    ws.onmessage = (ev) => msgs.push(JSON.parse(String(ev.data)) as WsServerMessage);
    const closed = new Promise<{ code: number; reason: string }>((res) => {
      ws.onclose = (ev) => res({ code: ev.code, reason: ev.reason });
    });
    await new Promise<void>((res) => {
      ws.onopen = () => res();
      ws.addEventListener('close', () => res());
    });
    return { ws, msgs, closed };
  }

  const join = (c: Client, roomId: string) => c.ws.send(JSON.stringify({ type: 'room:join', roomId, name: 'P', color: [1, 0, 0] }));

  async function until(pred: () => boolean, ms = 2000): Promise<void> {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  test('a full room refuses the next player, who stays where they were', async () => {
    const url = await start({ maxPeersPerRoom: 2 });
    const [a, b, c] = [await connect(url), await connect(url), await connect(url)];
    join(a, 'grid');
    join(b, 'grid');
    await until(() => b.msgs.some((m) => m.type === 'room:welcome'));
    join(c, 'lobby');
    await until(() => c.msgs.some((m) => m.type === 'room:welcome'));
    join(c, 'grid');
    await until(() => c.msgs.some((m) => m.type === 'room:refused'));
    expect(c.msgs.find((m) => m.type === 'room:refused')).toEqual({ type: 'room:refused', roomId: 'grid', reason: 'full' });
    expect(hub!.getRoomSummaries().find((r) => r.roomId === 'lobby')?.peerCount).toBe(1);
    // Rejoining the room you are in is not a new seat.
    join(a, 'grid');
    await until(() => a.msgs.filter((m) => m.type === 'room:welcome').length === 2);
  });

  test('no new rooms past the room limit', async () => {
    const url = await start({ maxRooms: 1 });
    const [a, b] = [await connect(url), await connect(url)];
    join(a, 'one');
    await until(() => a.msgs.some((m) => m.type === 'room:welcome'));
    join(b, 'two');
    await until(() => b.msgs.some((m) => m.type === 'room:refused'));
    expect(b.msgs.find((m) => m.type === 'room:refused')).toMatchObject({ reason: 'server_busy' });
  });

  test('a full server and a busy address are closed with 1013; a seat frees when someone leaves', async () => {
    const url = await start({ maxConnections: 2, maxConnectionsPerIp: 5 });
    const a = await connect(url);
    await connect(url);
    const c = await connect(url);
    expect(await c.closed).toEqual({ code: 1013, reason: 'Server full' });
    a.ws.close();
    await until(() => hub!.stats.connections === 1);
    const d = await connect(url);
    expect(d.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('per-address limit uses the forwarded address behind a proxy', async () => {
    const url = await start({ maxConnectionsPerIp: 1 }, true);
    await connect(url, { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' });
    const other = await connect(url, { 'x-forwarded-for': '198.51.100.2' });
    expect(other.ws.readyState).toBe(WebSocket.OPEN);
    const same = await connect(url, { 'fly-client-ip': '203.0.113.7' });
    expect((await same.closed).code).toBe(1013);
    // A Cloudflare tunnel names the player in cf-connecting-ip.
    const viaTunnel = await connect(url, { 'cf-connecting-ip': '198.51.100.2' });
    expect((await viaTunnel.closed).code).toBe(1013);
  });

  test('a socket flooding messages has them dropped, then is closed with 1008', async () => {
    const url = await start({ messagesPerSecond: 10, messageBurst: 5 });
    const a = await connect(url);
    for (let i = 0; i < 400; i++) a.ws.send(JSON.stringify({ type: 'ping', sentAt: i }));
    expect((await a.closed).code).toBe(1008);
    expect(a.msgs.filter((m) => m.type === 'pong').length).toBeLessThanOrEqual(6);
  });

  test('draining tells players to reconnect (1001) and turns new sockets away', async () => {
    const url = await start({});
    const a = await connect(url);
    hub!.drain();
    expect((await a.closed).code).toBe(1001);
    const b = await connect(url);
    expect((await b.closed).code).toBe(1001);
    expect(hub!.stats.draining).toBe(true);
  });
});

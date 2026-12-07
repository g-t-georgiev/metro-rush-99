import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { PeerVehicleSnapshot, WsServerMessage } from '@metro/shared';
import { RealtimeClient } from '../src/network/RealtimeClient';
import { NetPreference, NET_STORAGE_KEY } from '../src/game/services/NetPreference';
import { DEFAULT_ICE_SERVERS, IceServerProvider, readIceConfig } from '../apps/server/src/iceServers';

// --- Fakes for the browser APIs RealtimeClient uses -------------------------------------------

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = FakeSocket.OPEN;
  sent: Array<{ type: string }> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {}
  /** A message from the server. */
  receive(msg: WsServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

class FakeChannel {
  readyState = 'connecting';
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  send(d: string): void {
    this.sent.push(d);
  }
  close(): void {
    this.readyState = 'closed';
  }
  open(): void {
    this.readyState = 'open';
    this.onopen?.();
  }
}

class FakePeerConnection {
  static made: FakePeerConnection[] = [];
  config: unknown;
  closed = false;
  channel: FakeChannel | null = null;
  onicecandidate = null;
  onconnectionstatechange = null;
  ondatachannel = null;
  constructor(config: unknown) {
    this.config = config;
    FakePeerConnection.made.push(this);
  }
  createDataChannel(): FakeChannel {
    this.channel = new FakeChannel();
    return this.channel;
  }
  async createOffer() {
    return { type: 'offer', sdp: 'x' };
  }
  async setLocalDescription() {}
  close(): void {
    this.closed = true;
  }
}

const g = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};
const STUBS = ['window', 'WebSocket', 'RTCPeerConnection', 'fetch'];
let fetched: string[] = [];

beforeEach(() => {
  for (const k of STUBS) saved[k] = g[k];
  g.window = { location: { protocol: 'https:', host: 'play.example' }, setInterval, clearInterval, setTimeout, clearTimeout };
  g.WebSocket = FakeSocket;
  g.RTCPeerConnection = FakePeerConnection;
  fetched = [];
  g.fetch = async (url: string) => {
    fetched.push(url);
    return { ok: true, json: async () => ({ iceServers: [{ urls: 'turn:relay.example:3478', username: 'u', credential: 'c' }] }) };
  };
  FakePeerConnection.made = [];
});

const clients: RealtimeClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.dispose();
  for (const k of STUBS) g[k] = saved[k];
});

function joined(directLinks: boolean | undefined): { client: RealtimeClient; ws: FakeSocket; shown: PeerVehicleSnapshot[] } {
  const client = new RealtimeClient({ directLinks, levelId: 'midtown' });
  clients.push(client);
  const shown: PeerVehicleSnapshot[] = [];
  client.onPeerSnapshot = (s) => shown.push(s);
  client.connect('room', 'Me');
  const ws = FakeSocket.last!;
  // Our id is the larger, so this client starts the link.
  ws.receive({
    type: 'room:welcome',
    roomId: 'room',
    peerId: 'p-b',
    peers: [{ peerId: 'p-a', name: 'Friend', color: [0, 1, 0] }],
    snapshots: [],
  } as unknown as WsServerMessage);
  return { client, ws, shown };
}

const car = (x: number) => ({
  name: 'x',
  color: [1, 1, 1] as [number, number, number],
  position: { x, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  velocity: { x: 0, y: 0, z: 0 },
  speedKmh: 50,
  isDrifting: false,
  propsSmashed: 0,
  seq: 1,
  timestamp: 1,
});
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('direct WebRTC links', () => {
  test('are off by default: no link, every car state goes to the server', () => {
    const { client, ws } = joined(undefined);
    expect(client.getStatus().directLinks).toBe(false);
    expect(FakePeerConnection.made).toHaveLength(0);
    client.broadcastTelemetry(car(1));
    expect(ws.sent.filter((m) => m.type === 'ws:state')).toHaveLength(1);
    expect(fetched).toHaveLength(0);
  });

  test('when on, use the server relay from /api/ice-servers, and the server still gets every state', async () => {
    const { client, ws, shown } = joined(true);
    await flush();
    await flush();
    expect(fetched).toEqual(['/api/ice-servers']);
    expect(FakePeerConnection.made).toHaveLength(1);
    const pc = FakePeerConnection.made[0];
    expect(pc.config).toEqual({ iceServers: [{ urls: 'turn:relay.example:3478', username: 'u', credential: 'c' }] });
    pc.channel!.open();
    expect(client.getStatus().peers[0].activeTransport).toBe('webrtc');

    client.broadcastTelemetry(car(1));
    expect(pc.channel!.sent).toHaveLength(1);
    expect(ws.sent.filter((m) => m.type === 'ws:state')).toHaveLength(1);

    // A live direct link draws the friend's car; the server's relayed copy waits.
    pc.channel!.onmessage!({ data: JSON.stringify({ type: 'rtc:telemetry', snapshot: { ...car(5), name: 'Spoofed', peerId: 'p-z' } }) });
    expect(shown.at(-1)).toMatchObject({ peerId: 'p-a', name: 'Friend', transport: 'webrtc', position: { x: 5 } });
    ws.receive({ type: 'ws:state', roomId: 'room', snapshot: { ...car(4), peerId: 'p-a', transport: 'websocket' } } as unknown as WsServerMessage);
    expect(shown).toHaveLength(1);

    // Junk over the link is dropped.
    pc.channel!.onmessage!({ data: JSON.stringify({ type: 'rtc:telemetry', snapshot: { ...car(5), position: { x: 'a' } } }) });
    expect(shown).toHaveLength(1);
  });

  test('a quiet direct link hands drawing back to the server', async () => {
    const { ws, shown } = joined(true);
    await flush();
    await flush();
    const pc = FakePeerConnection.made[0];
    pc.channel!.open();
    pc.channel!.onmessage!({ data: JSON.stringify({ type: 'rtc:telemetry', snapshot: car(5) }) });
    await new Promise((r) => setTimeout(r, 350));
    ws.receive({ type: 'ws:state', roomId: 'room', snapshot: { ...car(4), peerId: 'p-a', transport: 'websocket' } } as unknown as WsServerMessage);
    expect(shown.at(-1)).toMatchObject({ transport: 'websocket', position: { x: 4 } });
  });

  test('turning them off closes every link at once', async () => {
    const { client } = joined(true);
    await flush();
    await flush();
    const pc = FakePeerConnection.made[0];
    client.setDirectLinks(false);
    expect(pc.closed).toBe(true);
    expect(client.getStatus().peers[0]).toMatchObject({ rtcState: 'new', activeTransport: 'websocket' });
    client.setDirectLinks(true);
    await flush();
    await flush();
    expect(FakePeerConnection.made).toHaveLength(2);
  });
});

describe('direct links setting', () => {
  test('is off unless the player turned it on, and remembered', () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const pref = new NetPreference(store);
    expect(pref.load()).toEqual({ directLinks: false });
    pref.save({ directLinks: true });
    expect(new NetPreference(store).load()).toEqual({ directLinks: true });
    data.set(NET_STORAGE_KEY, '{oops');
    expect(pref.load()).toEqual({ directLinks: false });
  });
});

describe('ICE servers for direct links', () => {
  test('public STUN only by default', async () => {
    const cfg = readIceConfig({});
    expect(cfg).toEqual({ servers: null, cloudflare: null });
    expect(await new IceServerProvider(cfg).get()).toEqual(DEFAULT_ICE_SERVERS);
  });

  test('fixed servers from ICE_SERVERS; malformed settings stop the server', async () => {
    const turn = [{ urls: ['stun:stun.example:3478', 'turn:turn.example:443?transport=tcp'], username: 'u', credential: 'p' }];
    const p = new IceServerProvider(readIceConfig({ ICE_SERVERS: JSON.stringify(turn) }));
    expect(await p.get()).toEqual(turn);
    expect(p.hasRelay).toBe(true);
    expect(() => readIceConfig({ ICE_SERVERS: 'turn:x' })).toThrow();
    expect(() => readIceConfig({ ICE_SERVERS: '[{"urls":"http://x"}]' })).toThrow();
    expect(() => readIceConfig({ CLOUDFLARE_TURN_KEY_ID: 'k' })).toThrow();
  });

  test('Cloudflare TURN credentials are minted, cached, renewed, and kept on a failed renewal', async () => {
    let now = 0;
    let fail = false;
    const calls: Array<{ url: string; auth: string; body: string }> = [];
    const minted = (n: number) => [{ urls: ['turn:turn.cloudflare.com:3478'], username: `u${n}`, credential: 'c' }];
    const fetchFn = async (url: string, init: { headers: Record<string, string>; body: string }) => {
      calls.push({ url, auth: init.headers.Authorization, body: init.body });
      if (fail) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 201, json: async () => ({ iceServers: minted(calls.length) }) };
    };
    const p = new IceServerProvider(
      readIceConfig({ CLOUDFLARE_TURN_KEY_ID: 'key1', CLOUDFLARE_TURN_KEY_TOKEN: 'secret' }),
      fetchFn,
      () => now,
    );
    expect(await p.get()).toEqual(minted(1));
    expect(calls[0]).toEqual({
      url: 'https://rtc.live.cloudflare.com/v1/turn/keys/key1/credentials/generate-ice-servers',
      auth: 'Bearer secret',
      body: JSON.stringify({ ttl: 86400 }),
    });
    now = 3600_000;
    expect(await p.get()).toEqual(minted(1));
    expect(calls).toHaveLength(1);
    now = 13 * 3600_000;
    expect(await p.get()).toEqual(minted(2));
    fail = true;
    now = 26 * 3600_000;
    const warn = console.warn;
    console.warn = () => {};
    expect(await p.get()).toEqual(minted(2));
    // No new request within a minute of a failure.
    expect(await p.get()).toEqual(minted(2));
    expect(calls).toHaveLength(3);
    now = 40 * 3600_000;
    expect(await p.get()).toEqual(DEFAULT_ICE_SERVERS);
    console.warn = warn;
  });
});

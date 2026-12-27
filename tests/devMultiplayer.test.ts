import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRng } from '@metro/content';
import type { WsServerMessage } from '@metro/shared';
import { LinkConditioner, NET_PROFILES } from '../apps/server/src/linkConditioner';
import { RealtimeHub } from '../apps/server/src/RealtimeHub';
import { boxLocalPoint } from '@metro/sim/engine/physics';
import { clientUrl, parseDevMpArgs } from '../scripts/mp/args';
import { steerTowards } from '../scripts/mp/autopilot';
import { HeadlessBot } from '../scripts/mp/headlessBot';
import { parseHexColor, readNetSessionParams } from '../src/network/sessionParams';
import type { StaticBoxCollider } from '@metro/sim/engine/physics';
import { BoxGrid } from '@metro/sim/game/boxGrid';

/** A fake clock and timer queue for the conditioner. */
function fakeTimers() {
  let now = 1000;
  const queue: Array<{ at: number; seq: number; fn: () => void }> = [];
  let seq = 0;
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number) => queue.push({ at: now + ms, seq: seq++, fn }),
    advance(ms: number) {
      now += ms;
      queue.sort((a, b) => a.at - b.at || a.seq - b.seq);
      while (queue.length && queue[0].at <= now) queue.shift()!.fn();
    },
  };
}

describe('LinkConditioner', () => {
  test('with no conditions, delivers at once in the same call', () => {
    const got: number[] = [];
    const link = new LinkConditioner({ latencyMs: 0, jitterMs: 0, loss: 0 });
    link.deliver(true, () => got.push(1));
    link.deliver(false, () => got.push(2));
    expect(got).toEqual([1, 2]);
  });

  test('delays each message by half the round trip', () => {
    const t = fakeTimers();
    const got: string[] = [];
    const link = new LinkConditioner({ latencyMs: 100, jitterMs: 0, loss: 0 }, { ...t, random: () => 0.5 });
    link.deliver(true, () => got.push('a'));
    t.advance(49);
    expect(got).toEqual([]);
    t.advance(1);
    expect(got).toEqual(['a']);
  });

  test('reliable messages keep their order under jitter', () => {
    const t = fakeTimers();
    const got: number[] = [];
    const link = new LinkConditioner({ latencyMs: 100, jitterMs: 200, loss: 0 }, { ...t, random: createRng(7) });
    for (let i = 0; i < 50; i++) {
      link.deliver(true, () => got.push(i));
      t.advance(3);
    }
    t.advance(1000);
    expect(got).toEqual(Array.from({ length: 50 }, (_, i) => i));
  });

  test('drops about the loss share of unreliable messages, never reliable ones', () => {
    const t = fakeTimers();
    const link = new LinkConditioner({ latencyMs: 0, jitterMs: 0, loss: 0.2 }, { ...t, random: createRng(3) });
    let unreliable = 0;
    let reliable = 0;
    for (let i = 0; i < 2000; i++) {
      link.deliver(false, () => unreliable++);
      link.deliver(true, () => reliable++);
    }
    t.advance(10);
    expect(reliable).toBe(2000);
    expect(unreliable).toBeGreaterThan(1500);
    expect(unreliable).toBeLessThan(1700);
    expect(link.dropped).toBe(2000 - unreliable);
  });
});

describe('dev:mp options', () => {
  test('defaults: two clients, no bots, no simulated network, WebRTC off', () => {
    const o = parseDevMpArgs([]);
    expect(o).toMatchObject({ clients: 2, bots: 0, port: 3000, roomId: 'dev-mp', rtc: false, open: true });
    expect(o.net).toEqual({ latencyMs: 0, jitterMs: 0, loss: 0 });
  });

  test('a profile, with single values overriding it', () => {
    const o = parseDevMpArgs(['--net', 'mobile', '--latency=250', '--loss', '5', '--clients', '3', '--bots', '4', '--rtc']);
    expect(o.net).toEqual({ latencyMs: 250, jitterMs: NET_PROFILES.mobile.jitterMs, loss: 0.05 });
    expect(o).toMatchObject({ clients: 3, bots: 4, rtc: true });
  });

  test('--authority picks who runs the cars; --pursuit has the bots play cops and robbers', () => {
    expect(parseDevMpArgs([]).authority).toBe('client');
  });

  test('arguments still wrapped in quotes (Windows cmd via bun run) are read as typed', () => {
    const o = parseDevMpArgs(['--pursuit', '--bots', '"3"', '"--clients"', "'1'", '--room="den"', '--net', '"wifi"']);
    expect(o.bots).toBe(3);
    expect(o.clients).toBe(1);
    expect(o.pursuit).toBe(true);
    expect(o.roomId).toBe('den');
    expect(() => parseDevMpArgs(['--bots', '"x"'])).toThrow('got "x"');
    expect(parseDevMpArgs([]).pursuit).toBe(false);
    expect(parseDevMpArgs(['--pursuit', '--bots', '3']).pursuit).toBe(true);
    expect(parseDevMpArgs(['--authority', 'server']).authority).toBe('server');
    expect(() => parseDevMpArgs(['--authority', 'peer'])).toThrow(/client or server/);
  });

  test('rejects unknown options and bad numbers', () => {
    expect(() => parseDevMpArgs(['--net', 'dialup'])).toThrow(/Unknown --net/);
    expect(() => parseDevMpArgs(['--clients', 'two'])).toThrow(/whole number/);
    expect(() => parseDevMpArgs(['--loss', '99'])).toThrow(/0 to 95/);
    expect(() => parseDevMpArgs(['--fast'])).toThrow(/Unknown option/);
  });

  test('each client URL names a different driver in the shared room, read back by the game', () => {
    const o = parseDevMpArgs(['--room', 'lab', '--port', '3200']);
    const urls = [0, 1].map((i) => clientUrl(o, i));
    expect(urls[0]).toStartWith('http://localhost:3200/?');
    const [a, b] = urls.map((u) => readNetSessionParams(new URL(u).search));
    expect(a.roomId).toBe('lab');
    expect(a.callsign).toBe('Driver-1');
    expect(b.callsign).toBe('Driver-2');
    expect(a.color).not.toEqual(b.color);
    expect(a.rtc).toBe(false);
  });

  test('a plain game URL keeps the usual room, callsign and the saved WebRTC setting', () => {
    expect(readNetSessionParams('')).toEqual({ roomId: null, callsign: null, color: null, rtc: null });
    expect(readNetSessionParams('?rtc=1').rtc).toBe(true);
    expect(readNetSessionParams('?rtc=off').rtc).toBe(false);
    expect(readNetSessionParams(new URL(clientUrl({ port: 3000, roomId: 'r', rtc: true }, 0)).search).rtc).toBe(true);
    expect(parseHexColor('#ff0000')).toEqual([1, 0, 0]);
    expect(parseHexColor('red')).toBeNull();
  });
});

describe('headless bot', () => {
  test('steers left towards a target on its left', () => {
    // Nose to -z (north); a target to the west is on the left.
    const left = steerTowards(0, 0, 0, -1, 10, { x: -50, z: -10 });
    expect(left.steer).toBeGreaterThan(0);
    const right = steerTowards(0, 0, 0, -1, 10, { x: 50, z: -10 });
    expect(right.steer).toBeLessThan(0);
    const ahead = steerTowards(0, 0, 0, -1, 10, { x: 0, z: -80 });
    expect(Math.abs(ahead.steer)).toBeLessThan(0.01);
    expect(ahead.throttle).toBeGreaterThan(0.5);
  });

  test('drives a good way round Midtown on its own', () => {
    const bot = new HeadlessBot({ url: 'ws://unused', roomId: 'r', name: 'Bot', color: [1, 0, 0], levelId: 'midtown', seed: 2 });
    const start = { ...bot.sim.vehicle.position };
    let travelled = 0;
    let last = { ...start };
    for (let i = 0; i < 60 * 30; i++) {
      bot.drive(1 / 60);
      const p = bot.sim.vehicle.position;
      travelled += Math.hypot(p.x - last.x, p.z - last.z);
      last = { ...p };
    }
    expect(travelled).toBeGreaterThan(200);
  }, 30_000);

  // Play-test (Dec 5): bots "disappear in and out of existence" and "go through solid objects".
  const seeds = [1, 2, 3];
  const popsBySeed = new Map<number, number>();
  for (const seed of seeds) {
    test(`drives like a player: no pops (resets) and never inside a building (seed ${seed})`, () => {
      let pops = 0;
      let inside = 0;
      const bot = new HeadlessBot({ url: 'ws://unused', roomId: 'r', name: 'Bot', color: [1, 0, 0], levelId: 'midtown', seed });
      // Its own AI traffic is invisible to everyone else, so it must not shove the bot about.
      expect(bot.sim.agentCollisions).toBe(false);
      const boxes = new BoxGrid(bot.sim.city.staticColliders.filter((c): c is StaticBoxCollider => c.kind === 'box' && c.max.y > 1.5));
      const v = bot.sim.vehicle;
      let last = { x: v.position.x, z: v.position.z };
      for (let i = 0; i < 60 * 120; i++) {
        bot.drive(1 / 60);
        if (Math.hypot(v.position.x - last.x, v.position.z - last.z) > 3) pops++;
        last = { x: v.position.x, z: v.position.z };
        if (boxes.near(v.position.x, v.position.z).some((c) => insideBox(c, v.position.x, v.position.y, v.position.z))) inside++;
      }
      popsBySeed.set(seed, pops);
      expect(pops).toBeLessThanOrEqual(1);
      expect(inside).toBe(0);
    }, 20_000);
  }

  test('pops at most once in all the drives above together', () => {
    // Six minutes of driving between them; the old autopilot reset about once every 20 seconds.
    expect([...popsBySeed.keys()]).toEqual(seeds);
    expect([...popsBySeed.values()].reduce((sum, pops) => sum + pops, 0)).toBeLessThanOrEqual(1);
  });
});

describe('RealtimeHub with a simulated network', () => {
  let server: http.Server | null = null;
  let hub: RealtimeHub | null = null;
  afterEach(() => {
    hub?.dispose();
    server?.close();
  });

  test('relays car states between clients after the added latency, and tells clients the conditions', async () => {
    server = http.createServer();
    const conditions = { latencyMs: 120, jitterMs: 0, loss: 0 };
    hub = new RealtimeHub(server, { netConditions: conditions });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;

    const join = (name: string) =>
      new Promise<{ ws: WebSocket; welcome: Extract<WsServerMessage, { type: 'room:welcome' }>; inbox: WsServerMessage[] }>((resolve) => {
        const ws = new WebSocket(url);
        const inbox: WsServerMessage[] = [];
        ws.onmessage = (ev) => {
          const msg = JSON.parse(String(ev.data)) as WsServerMessage;
          inbox.push(msg);
          if (msg.type === 'room:welcome') resolve({ ws, welcome: msg, inbox });
        };
        ws.onopen = () => ws.send(JSON.stringify({ type: 'room:join', roomId: 'lab', name, color: [1, 0, 0] }));
      });

    const a = await join('A');
    const b = await join('B');
    expect(a.welcome.netConditions).toEqual(conditions);

    const sentAt = performance.now();
    a.ws.send(
      JSON.stringify({
        type: 'ws:state',
        roomId: 'lab',
        snapshot: {
          name: 'A', color: [1, 0, 0], position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
          velocity: { x: 0, y: 0, z: 0 }, speedKmh: 10, isDrifting: false, vehicleId: 'rumbler_68', propsSmashed: 0, seq: 1, timestamp: Date.now(),
        },
      }),
    );
    const state = await new Promise<Extract<WsServerMessage, { type: 'ws:state' }>>((resolve) => {
      const poll = setInterval(() => {
        const m = b.inbox.find((x) => x.type === 'ws:state');
        if (m) {
          clearInterval(poll);
          resolve(m as Extract<WsServerMessage, { type: 'ws:state' }>);
        }
      }, 2);
    });
    const took = performance.now() - sentAt;
    expect(state.snapshot.position).toEqual({ x: 1, y: 2, z: 3 });
    // The car passes through, so B hears A's own engine.
    expect(state.snapshot.vehicleId).toBe('rumbler_68');
    // 60 ms in to the server, 60 ms out to B.
    expect(took).toBeGreaterThanOrEqual(110);
    a.ws.close();
    b.ws.close();
  });
});

/** Whether (x, y, z) is well inside a box's footprint and below its roof (so driving on a deck above a pillar doesn't count). */
function insideBox(
  c: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number }; turn?: Parameters<typeof boxLocalPoint>[0] },
  x: number,
  y: number,
  z: number,
): boolean {
  if (y >= c.max.y || y <= c.min.y - 0.5) return false;
  const p = c.turn ? boxLocalPoint(c.turn, x, z, { x: 0, z: 0 }) : { x, z };
  return p.x > c.min.x + 0.3 && p.x < c.max.x - 0.3 && p.z > c.min.z + 0.3 && p.z < c.max.z - 0.3;
}

import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Level } from '@metro/content';
import type { WsServerMessage } from '@metro/shared';
import { bakeLevel, looksOf } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { bakeAhead, bakedLevel, isBaked } from '../apps/server/src/content/bakedLevels';
import { RealtimeHub } from '../apps/server/src/RealtimeHub';

/** Bakes are kept per level object, so a copy has none yet. */
const fresh = (id: string): Level => structuredClone(getLevel(id));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the server bakes its cities ahead', () => {
  const atEnd: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const end of atEnd.splice(0).reverse()) await end();
  });

  test('players are answered while it bakes', async () => {
    const server = http.createServer();
    const hub = new RealtimeHub(server);
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    atEnd.push(() => new Promise<void>((res) => server.close(() => res())), () => hub.dispose());
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`);
    atEnd.push(() => ws.close());
    await new Promise<void>((res) => (ws.onopen = () => res()));

    const level = fresh('chicago');
    let answers = 0;
    const join = () => ws.send(JSON.stringify({ type: 'room:join', roomId: `room-${answers}`, name: 'P', color: [1, 0, 0] }));
    ws.onmessage = (ev) => {
      if ((JSON.parse(String(ev.data)) as WsServerMessage).type !== 'room:welcome' || isBaked(level)) return;
      answers++;
      // One question after the other, well under what a player may send.
      if (answers < 10) join();
    };
    atEnd.push(bakeAhead([level]));
    join();
    while (!isBaked(level)) await pause(20);
    expect(answers).toBe(10);
  }, 30_000);

  test('what is only for drawing is let go, whichever way a city is made', async () => {
    const [ahead, asked] = [fresh('midtown-classic'), fresh('midtown-classic')];
    atEnd.push(bakeAhead([ahead]));
    while (!isBaked(ahead)) await pause(20);
    for (const level of [ahead, asked]) {
      expect(bakedLevel(level).looks).toBeNull();
      expect(() => looksOf(bakedLevel(level))).toThrow('bake it again');
    }
    // One that somebody makes for drawing, as the game does for every rebuild, has it all.
    expect(looksOf(bakeLevel(ahead, GAME_CONTENT)).deckWalls).toBeDefined();
  }, 30_000);

  test('whoever needs a city before it is ready gets it at once, and the same one from then on', async () => {
    const [first, second] = [fresh('midtown-classic'), fresh('midtown')];
    atEnd.push(bakeAhead([second, first]));
    await pause(60);
    expect(isBaked(second)).toBe(false);
    // The other one is baked in the middle of it.
    const other = bakedLevel(first);
    const bake = bakedLevel(second);
    expect(Bun.deepEquals(bake, { ...bakeLevel(second, GAME_CONTENT), looks: null })).toBe(true);
    await pause(60);
    expect(bakedLevel(second)).toBe(bake);
    expect(bakedLevel(first)).toBe(other);
  }, 30_000);

  test('it stops when told to, and a city can still be had', async () => {
    const level = fresh('midtown-classic');
    const stop = bakeAhead([level]);
    stop();
    await pause(100);
    expect(isBaked(level)).toBe(false);
    expect(bakedLevel(level).roadGraph.nodes.length).toBeGreaterThan(0);
  }, 30_000);
});

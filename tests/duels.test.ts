import { describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { type DuelStateDTO, ECSWorld, type WsServerMessage } from '@metro/shared';
import { TransformComponent } from '@metro/sim/ecs/components';
import { RACER_TUNING } from '@metro/sim/game/content/racerTuning';
import { DuelRoom } from '../apps/server/src/race/DuelRoom';
import { contentDuelFinish } from '../apps/server/src/race/duelFinish';
import { RealtimeHub } from '../apps/server/src/RealtimeHub';
import { RemoteVehicleComponent } from '../src/ecs/presentationComponents';
import { OnlineDuelSync, playerNearby } from '../src/game/onlineDuel';
import { duelLine } from '../src/ui/hud/duelText';

const RULES = RACER_TUNING.duel;
const { answerSec, againSec, countSec, inviteM, lagM } = RULES.online;
const FINISH = { x: 0, z: -400 };

/** Ann and Bo side by side, 6 m apart, facing north; the finish is 400 m ahead. */
function pair(finish: { x: number; z: number } | null = FINISH) {
  const room = new DuelRoom(RULES, () => finish);
  const at = (peer: string, x: number, z: number, now: number, ghosted = false) => room.carState(peer, { x, z, fwdX: 0, fwdZ: -1, ghosted }, now);
  const see = (peer: string, now = 0) => room.stateFor(peer, now);
  for (const [i, name] of ['ann', 'bo', 'cy'].entries()) {
    room.join(name, name.toUpperCase());
    at(name, i * 6, 0, 0);
  }
  /** Asked and answered with yes at 0, and past GO. */
  const race = () => {
    room.ask('ann', 'bo', 0);
    room.answer('bo', true, 0);
    room.tick(countSec * 1000);
    return countSec * 1000;
  };
  /** Drives there from z0 at `ms` m/s with a state every 50 ms; the time of the last one. */
  const drive = (peer: string, x: number, z0: number, z1: number, ms: number, from: number) => {
    let now = from;
    for (let z = z0; z > z1; z -= ms * 0.05) at(peer, x, z, (now += 50));
    return now;
  };
  return { room, at, see, race, drive };
}

describe('asking a player for a race', () => {
  test('both are told, a yes begins the count, and then they race to the same finish', () => {
    const { room, see } = pair();
    room.ask('ann', 'bo', 0);
    expect(see('ann')).toMatchObject({ phase: 'asked', askedByMe: true, opponentId: 'bo', opponentName: 'BO', leftMs: answerSec * 1000 });
    expect(see('bo')).toMatchObject({ phase: 'asked', askedByMe: false, opponentId: 'ann', finish: null });
    expect(see('cy')).toBeNull();
    expect(room.takeChanged().sort()).toEqual(['ann', 'bo']);
    room.answer('ann', true, 10); // only the one who is asked can answer
    expect(see('ann')!.phase).toBe('asked');
    room.answer('bo', true, 1000);
    for (const p of ['ann', 'bo']) expect(see(p, 1000)).toMatchObject({ phase: 'count', finish: FINISH, leftMs: countSec * 1000 });
    room.tick(1000 + countSec * 1000);
    expect(see('bo')).toMatchObject({ phase: 'racing', leftMs: 0 });
  });

  test('a no, or no answer, tells only the one who asked, who cannot ask again for a while', () => {
    for (const how of ['declined', 'unanswered'] as const) {
      const { room, see } = pair();
      room.ask('ann', 'bo', 0);
      const over = answerSec * 1000;
      if (how === 'declined') room.answer('bo', false, 500);
      else room.tick(over);
      expect(see('ann')).toMatchObject({ phase: 'over', outcome: how });
      expect(see('bo')).toBeNull();
      room.tick(over + RULES.resultSec * 1000);
      expect(see('ann')).toBeNull();
      room.ask('ann', 'bo', over + 5000);
      expect(see('bo')).toBeNull();
      room.ask('bo', 'ann', over + 5000); // the other way round is fine
      expect(see('ann')).toMatchObject({ phase: 'asked', askedByMe: false });
      room.giveUp('bo', over + 6000);
      const later = (answerSec + againSec) * 1000;
      room.tick(later);
      room.ask('ann', 'bo', later);
      expect(see('bo')).toMatchObject({ phase: 'asked' });
    }
  });

  test('two who ask each other have both said yes', () => {
    const { room, see } = pair();
    room.ask('ann', 'bo', 0);
    room.ask('bo', 'ann', 20);
    expect(see('ann')!.phase).toBe('count');
    expect(see('bo')!.phase).toBe('count');
  });

  test('nobody is asked from too far off, or while they are taken up', () => {
    const far = pair();
    far.at('bo', inviteM + lagM + 1, 0, 100);
    far.room.ask('ann', 'bo', 100);
    expect(far.see('ann')).toMatchObject({ phase: 'over', outcome: 'too-far' });
    expect(far.see('bo')).toBeNull();

    const { room, see, at } = pair();
    room.ask('ann', 'bo', 0);
    room.ask('cy', 'bo', 10);
    expect(see('cy')).toMatchObject({ phase: 'over', outcome: 'busy' });
    expect(see('bo')).toMatchObject({ opponentId: 'ann' });
    room.answer('bo', false, 20, true); // in an event: the game says no by itself
    expect(see('ann')).toMatchObject({ outcome: 'busy' });
    at('cy', 12, 0, 30, true); // its menu is open
    room.tick(5000);
    room.ask('ann', 'cy', 5000);
    expect(see('ann')).toMatchObject({ opponentId: 'cy', outcome: 'busy' });
    expect(see('cy')).toBeNull(); // and hears nothing of it
  });

  test("the room's own race comes first", () => {
    const { room, see, race } = pair();
    const go = race();
    room.tick(go + 100, true);
    expect(see('ann')).toMatchObject({ phase: 'over', outcome: 'nobody' });
    room.tick(go + 60_000, true);
    room.ask('ann', 'bo', go + 60_000);
    expect(see('bo')).toBeNull();
  });

  test('without a street to race on there is no race', () => {
    const { room, see } = pair(null);
    room.ask('ann', 'bo', 0);
    room.answer('bo', true, 0);
    expect(see('ann')).toMatchObject({ phase: 'over', outcome: 'no-finish', finish: null });
  });
});

describe('judging a race between two players', () => {
  test('the first at the finish wins', () => {
    const { room, see, race, drive } = pair();
    const go = race();
    drive('ann', 0, 0, -200, 40, go);
    const end = drive('bo', 6, 0, -390, 45, go);
    room.tick(end);
    expect(see('bo')).toMatchObject({ phase: 'over', outcome: 'won', opponentLeft: false });
    expect(see('ann')).toMatchObject({ phase: 'over', outcome: 'lost' });
    room.tick(end + RULES.resultSec * 1000);
    expect([see('ann'), see('bo')]).toEqual([null, null]);
    const again = drive('ann', 0, -200, -380, 40, end + RULES.resultSec * 1000);
    room.ask('ann', 'bo', again); // beside each other: once more at once
    expect(see('bo')!.phase).toBe('asked');
  });

  test('a close one goes by who crossed the line first, not by whose state came first', () => {
    const { room, at, see, race } = pair();
    const go = race();
    const line = FINISH.z + RULES.finishM;
    // Both a little before the line, then a state each: Bo's comes first but is only just over it.
    let now = go;
    for (let z = 0; z > line + 5; z -= 4) for (const p of ['ann', 'bo']) at(p, 0, z, now + (p === 'bo' ? 0 : 10), false), (now += p === 'ann' ? 100 : 0);
    at('bo', 0, line - 0.5, now);
    at('ann', 0, line - 12, now + 20);
    room.tick(now + 100);
    expect(see('ann')!.outcome).toBe('won');
  });

  test('leaving or giving up is losing', () => {
    for (const how of ['leave', 'giveUp'] as const) {
      const { room, see, race } = pair();
      room[how]('ann', race() + 1000);
      expect(see('bo')).toMatchObject({ phase: 'over', outcome: 'won', opponentLeft: true });
    }
  });

  test('a car put nearer to the finish has lost; one set back goes on', () => {
    const { at, see, race, drive } = pair();
    const now = drive('ann', 0, 0, -100, 40, race());
    at('ann', 0, 300, now + 50);
    expect(see('ann')!.phase).toBe('racing');
    at('ann', 0, -385, now + 100);
    expect(see('ann')).toMatchObject({ phase: 'over', outcome: 'lost' });
    expect(see('bo')).toMatchObject({ outcome: 'won' });
  });

  test('nobody wins when nobody gets there', () => {
    const { room, see, race } = pair();
    room.tick(race() + RULES.giveUpSec * 1000);
    expect(see('ann')!.outcome).toBe('nobody');
    expect(see('bo')!.outcome).toBe('nobody');
  });

  test('the finish is a street of the city, ahead and in range', () => {
    const car = { x: 0, z: 0, fwdX: 0, fwdZ: -1, ghosted: false };
    const finish = contentDuelFinish('midtown', car, car)!;
    const d = Math.hypot(finish.x, finish.z);
    expect(d).toBeGreaterThanOrEqual(RULES.nearM[0]);
    expect(d).toBeLessThanOrEqual(RULES.farM[1]);
    expect(finish.z).toBeLessThan(0);
    expect(contentDuelFinish('nowhere', car, car)).toBeNull();
  });
});

describe("the player's side of it", () => {
  const state = (over: Partial<DuelStateDTO>): DuelStateDTO => ({ phase: 'asked', askedByMe: false, opponentId: 'bo', opponentName: 'Bo', finish: null, leftMs: 0, outcome: null, opponentLeft: false, ...over });
  const side = () => {
    const said: string[] = [];
    const sync = new OnlineDuelSync(
      {
        ask: (id) => said.push(`ask ${id}`),
        answer: (yes, busy) => said.push(`${yes ? 'yes' : 'no'}${busy ? ' busy' : ''}`),
        leave: () => said.push('leave'),
        onAsked: () => said.push('asked'),
        onStart: () => said.push('start'),
        onEnd: (d) => said.push(`end ${d.outcome}`),
      },
      againSec,
    );
    return { said, sync };
  };

  test('begins and ends once each, and shows the finish only while racing', () => {
    const { said, sync } = side();
    sync.update(state({}), 0, true, 0);
    sync.answer(true);
    const count = state({ phase: 'count', finish: FINISH, leftMs: 3000 });
    for (let i = 0; i < 3; i++) sync.update(count, 0, true, i);
    expect(sync.hud(1200)!.leftSec).toBe(2);
    expect(sync.finish).toEqual(FINISH);
    expect(sync.opponentId).toBe('bo');
    sync.update(state({ phase: 'racing', finish: FINISH }), 0, true, 4000);
    sync.update(state({ phase: 'over', finish: FINISH, outcome: 'won' }), 0, true, 5000);
    expect(said).toEqual(['asked', 'yes', 'start', 'end won']);
    expect([sync.finish, sync.opponentId, sync.racing]).toEqual([null, null, false]);
  });

  test('says no by itself in an event, and gives up a race when one begins', () => {
    const busy = side();
    const asked = state({});
    for (let i = 0; i < 3; i++) busy.sync.update(asked, 0, false, i);
    expect(busy.said).toEqual(['no busy']);
    const { said, sync } = side();
    const racing = state({ phase: 'racing', finish: FINISH });
    sync.update(racing, 0, true, 0);
    for (let i = 0; i < 3; i++) sync.update(racing, 0, false, i);
    expect(said).toEqual(['leave']);
  });

  test('does not offer to ask somebody again who has just said no', () => {
    const { sync } = side();
    expect(sync.ask('bo', 0)).toBe(true);
    sync.update(state({ askedByMe: true }), 0, true, 0);
    expect(sync.canAsk('cy', 0)).toBe(false);
    sync.update(state({ askedByMe: true, phase: 'over', outcome: 'declined' }), 0, true, 1000);
    sync.update(null, 0, true, 5000);
    expect(sync.canAsk('bo', 5000)).toBe(false);
    expect(sync.canAsk('cy', 5000)).toBe(true);
    expect(sync.canAsk('bo', 1000 + (answerSec + againSec) * 1000)).toBe(true);
  });

  test('offers the nearest player on the same road, never a ghost', () => {
    const world = new ECSWorld();
    const add = (peerId: string, x: number, y: number, over: object = {}) => {
      const id = world.createEntity();
      world.addComponent(id, RemoteVehicleComponent, { peerId, name: peerId, vehicleId: 'kestrel_gt', ghost: false, remoteGhosted: false, outOfBubble: false, ...over } as unknown as RemoteVehicleComponent);
      world.addComponent(id, TransformComponent, { position: { x, y, z: 0 } } as unknown as TransformComponent);
    };
    add('far', inviteM + 1, 0);
    add('near', 20, 0);
    add('above', 5, 7);
    add('menu', 5, 0, { remoteGhosted: true });
    add('ghost', 5, 0, { ghost: true });
    const at = { x: 0, y: 0, z: 0 };
    expect(playerNearby(world, at, inviteM, () => true)).toMatchObject({ peerId: 'near', distanceM: 20 });
    expect(playerNearby(world, at, inviteM, (id) => id !== 'near')).toBeNull();
  });

  test('has words for every end', () => {
    const say = (over: Partial<DuelStateDTO>) => duelLine({ ...state(over), leftSec: 0 }, 321.4);
    expect(say({})).toBeNull();
    expect(say({ askedByMe: true })).toBe('Asked Bo to race');
    expect(say({ phase: 'racing' })).toBe('Racing Bo: 321 m to go');
    const ends = (['declined', 'unanswered', 'busy', 'too-far', 'no-finish', 'won', 'lost', 'nobody'] as const).map((outcome) => say({ phase: 'over', outcome }));
    expect(new Set(ends).size).toBe(8);
    expect(say({ phase: 'over', outcome: 'won', opponentLeft: true })).toBe('Bo gave up. You win');
  });
});

describe('two players on a real server', () => {
  test('ask, answer, race and win over the network', async () => {
    const server = http.createServer();
    const hub = new RealtimeHub(server, { raceTickMs: 20, duelFinish: () => FINISH });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const player = async (name: string, x: number) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const me = { id: '', duel: null as DuelStateDTO | null, send: (m: object) => ws.send(JSON.stringify(m)), at: (_z: number) => {}, close: () => ws.close() };
      me.at = (z) => me.send({ type: 'ws:state', roomId: 'duel', snapshot: { position: { x, y: 0, z }, rotation: { x: 0, y: 0, z: 0, w: 1 }, velocity: { x: 0, y: 0, z: 0 } } });
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as WsServerMessage;
        if (m.type === 'room:welcome') me.id = m.peerId;
        if (m.type === 'duel:state') me.duel = m.duel;
      };
      await new Promise((ok) => (ws.onopen = ok));
      me.send({ type: 'room:join', roomId: 'duel', name, color: [1, 0, 0], levelId: 'midtown' });
      return me;
    };
    const until = async (ok: () => boolean, ms = 6000) => {
      for (const end = Date.now() + ms; !ok(); await Bun.sleep(10)) if (Date.now() > end) throw new Error('waited too long');
    };
    try {
      const ann = await player('Ann', 0);
      const bo = await player('Bo', 6);
      await until(() => ann.id !== '' && bo.id !== '');
      ann.at(0);
      bo.at(0);
      await Bun.sleep(50);
      ann.send({ type: 'duel:ask', targetPeerId: bo.id });
      await until(() => bo.duel?.phase === 'asked');
      bo.send({ type: 'duel:answer', yes: true });
      await until(() => ann.duel?.phase === 'racing' && bo.duel?.phase === 'racing');
      expect(ann.duel!.finish).toEqual(FINISH);
      for (let z = 0; z > -385 && ann.duel?.phase === 'racing'; z -= 5) {
        ann.at(z);
        await Bun.sleep(50);
      }
      await until(() => ann.duel?.phase === 'over' && bo.duel?.phase === 'over');
      expect([ann.duel!.outcome, bo.duel!.outcome]).toEqual(['won', 'lost']);
      ann.close();
      bo.close();
    } finally {
      hub.dispose();
      server.close();
    }
  }, 20_000);
});

import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  formatRaceTime,
  RACE_COUNTDOWN_MS,
  RACE_FINISH_GRACE_MS,
  RACE_RESULTS_MS,
  raceGridPose,
  RaceRecordDTO,
  RaceStateDTO,
  WsServerMessage,
} from '@metro/shared';
import { QUARANTINE_MS, RaceRoom } from '../apps/server/src/race/RaceRoom';
import { contentRaceTrack, RaceTrack } from '../apps/server/src/race/raceTrack';
import { RealtimeHub } from '../apps/server/src/RealtimeHub';
import { OnlineRaceSync } from '../src/game/onlineRace';

/** Two checkpoints due north of the start, 100 m apart; one lap. */
const TRACK: RaceTrack = {
  levelId: 'test',
  missionId: 'sprint',
  title: 'Sprint',
  kind: 'checkpoint',
  laps: 1,
  checkpoints: [
    { x: 0, z: -100, radius: 10 },
    { x: 0, z: -200, radius: 10 },
  ],
  spawn: { x: 0, y: 0.8, z: 0, yawRad: 0 },
};
const lookup = (levelId: string, missionId: string) =>
  levelId === TRACK.levelId && missionId === TRACK.missionId ? TRACK : null;

function room() {
  const finished: RaceRecordDTO[] = [];
  let changes = 0;
  const r = new RaceRoom('lab', lookup, { onChange: () => changes++, onFinished: (rec) => finished.push(rec) });
  return { r, finished, changes: () => changes };
}

/** Drives `peer` from z0 to z1 at 30 m/s with a state every 50 ms. */
function drive(r: RaceRoom, peer: string, z0: number, z1: number, t0: number): number {
  let t = t0;
  for (let z = z0; z >= z1; z -= 1.5) {
    r.carState(peer, 0, z, t);
    t += 50;
  }
  return t;
}

/** Everyone ready at t=0; returns the room racing from GO. */
function startedRace(...peers: string[]) {
  const ctx = room();
  for (const p of peers) ctx.r.join(p, p.toUpperCase(), [1, 0, 0]);
  ctx.r.select('test', 'sprint');
  for (const p of peers) ctx.r.setReady(p, true, 'test', 0);
  ctx.r.tick(RACE_COUNTDOWN_MS);
  return ctx;
}

describe('RaceRoom', () => {
  test('starts a countdown only when a race is picked and everyone is ready', () => {
    const { r } = room();
    r.join('a', 'A', [1, 0, 0]);
    r.join('b', 'B', [0, 0, 1]);
    expect(r.setReady('a', true, 'test', 0)).toBe(false); // nothing picked yet
    expect(r.select('test', 'nope')).toBe(false);
    expect(r.select('test', 'sprint')).toBe(true);
    r.setReady('a', true, 'test', 0);
    expect(r.phase).toBe('lobby');
    expect(r.setReady('b', true, 'other-city', 0)).toBe(false); // driving another level
    r.setReady('b', true, 'test', 10);
    expect(r.phase).toBe('countdown');
    const s = r.snapshot(1010);
    expect(s.startsInMs).toBe(RACE_COUNTDOWN_MS - 1000);
    expect(s.racers.map((x) => x.slot).sort()).toEqual([0, 1]);
    r.tick(10 + RACE_COUNTDOWN_MS);
    expect(r.phase).toBe('racing');
  });

  test('picking another race clears every ready flag', () => {
    const { r } = room();
    r.join('a', 'A', [1, 0, 0]);
    r.join('b', 'B', [1, 0, 0]);
    r.select('test', 'sprint');
    r.setReady('a', true, 'test', 0);
    r.select('test', 'sprint');
    expect(r.snapshot(0).racers.every((x) => !x.ready)).toBe(true);
  });

  test('counts checkpoints in order from the states it relays, and orders the finish', () => {
    const { r, finished } = startedRace('a', 'b');
    const go = RACE_COUNTDOWN_MS;
    // b goes straight for the second checkpoint first: it does not count.
    r.carState('b', 0, -190, go);
    r.carState('b', 0, -200, go + 100);
    expect(r.snapshot(go).racers.find((x) => x.peerId === 'b')!.checkpointIndex).toBe(0);

    const aDone = drive(r, 'a', 0, -201, go);
    const s = r.snapshot(aDone);
    const a = s.racers.find((x) => x.peerId === 'a')!;
    expect(a.place).toBe(1);
    expect(a.finishMs).toBeGreaterThan(6000);
    expect(r.phase).toBe('racing'); // b still out there

    drive(r, 'b', -190, -90, aDone); // back through the first...
    drive(r, 'b', -90, -205, aDone + 5000); // ...then the second
    expect(r.phase).toBe('results');
    expect(finished).toHaveLength(1);
    expect(finished[0].results.map((x) => [x.name, x.place])).toEqual([
      ['A', 1],
      ['B', 2],
    ]);
  });

  test('a fast car between two states still hits the checkpoint it passed', () => {
    const { r } = startedRace('a');
    const go = RACE_COUNTDOWN_MS;
    r.carState('a', 0, -80, go);
    r.carState('a', 0, -120, go + 400); // 100 m/s, straight through the 10 m gate
    expect(r.snapshot(go).racers[0].checkpointIndex).toBe(1);
  });

  test('refuses a jump no car can make, and checkpoints do not count for a while after it', () => {
    const { r } = startedRace('a');
    const go = RACE_COUNTDOWN_MS;
    r.carState('a', 0, 0, go);
    r.carState('a', 0, -85, go + 50); // 85 m in 50 ms after a fresh budget: allowed (130 m)
    r.carState('a', 0, -400, go + 100); // 305 m in 50 ms: refused
    let me = r.snapshot(go).racers[0];
    expect(me.flags).toBe(1);
    // Teleported next to the last checkpoint and nudged in: quarantined.
    r.carState('a', 0, -190, go + 150);
    r.carState('a', 0, -200, go + 200);
    me = r.snapshot(go).racers[0];
    expect(me.checkpointIndex).toBe(0);
    expect(me.finishMs).toBeNull();
    // Once the quarantine is over, honest driving counts again.
    drive(r, 'a', -80, -101, go + 200 + QUARANTINE_MS);
    expect(r.snapshot(go).racers[0].checkpointIndex).toBe(1);
  });

  test('cars still out after the grace period are DNF; then results, then the lobby', () => {
    const { r, finished } = startedRace('a', 'b');
    const go = RACE_COUNTDOWN_MS;
    drive(r, 'a', 0, -201, go);
    const done = go + r.snapshot(go).racers.find((x) => x.peerId === 'a')!.finishMs!;
    r.tick(done + RACE_FINISH_GRACE_MS - 1);
    expect(r.phase).toBe('racing');
    r.tick(done + RACE_FINISH_GRACE_MS);
    expect(r.phase).toBe('results');
    expect(finished[0].results[1]).toMatchObject({ name: 'B', dnf: true, place: null, timeMs: null });
    r.tick(done + RACE_FINISH_GRACE_MS + RACE_RESULTS_MS);
    expect(r.phase).toBe('lobby');
    expect(r.snapshot(0).racers.every((x) => !x.ready)).toBe(true);
  });

  test('joining mid-race means watching; leaving the countdown alone goes back to the lobby', () => {
    const { r } = startedRace('a');
    r.join('late', 'Late', [0, 1, 0]);
    expect(r.snapshot(0).racers.find((x) => x.peerId === 'late')!.slot).toBe(-1);

    const ctx = room();
    ctx.r.join('a', 'A', [1, 0, 0]);
    ctx.r.select('test', 'sprint');
    ctx.r.setReady('a', true, 'test', 0);
    expect(ctx.r.phase).toBe('countdown');
    ctx.r.leave('a', 100);
    expect(ctx.r.phase).toBe('lobby');
  });

  test('a race everyone left is not recorded', () => {
    const { r, finished } = startedRace('a');
    r.leave('a', RACE_COUNTDOWN_MS + 10);
    expect(r.phase).toBe('results');
    expect(finished).toHaveLength(0);
  });

  test('the bundled levels provide races, but not cruise or rampage missions', () => {
    const blitz = contentRaceTrack('midtown', 'blitz-harbor-dash');
    expect(blitz?.checkpoints.length).toBeGreaterThan(0);
    expect(contentRaceTrack('midtown', 'circuit-downtown-gp')?.laps).toBe(2);
    expect(contentRaceTrack('midtown', 'cruise-free-roam')).toBeNull();
    expect(contentRaceTrack('midtown', 'rampage-street-sweep')).toBeNull();
    expect(contentRaceTrack('nowhere', 'blitz-harbor-dash')).toBeNull();
  });
});

describe('race helpers', () => {
  test('grid slots: pole on the start, then pairs behind it', () => {
    const spawn = { x: 0, y: 1, z: 0, yawRad: 0 }; // facing -z
    expect(raceGridPose(spawn, 0)).toEqual(spawn);
    const s1 = raceGridPose(spawn, 1);
    const s2 = raceGridPose(spawn, 2);
    expect(s1.z).toBeCloseTo(6.5);
    expect(s2.z).toBeCloseTo(6.5);
    expect(s1.x).toBeCloseTo(-3.8);
    expect(s2.x).toBeCloseTo(3.8);
    expect(raceGridPose(spawn, 3).z).toBeCloseTo(13);
  });

  test('race times read as m:ss.s', () => {
    expect(formatRaceTime(47573)).toBe('0:47.6');
    expect(formatRaceTime(59960)).toBe('1:00.0');
    expect(formatRaceTime(125_000)).toBe('2:05.0');
  });
});

describe('OnlineRaceSync', () => {
  const state = (phase: RaceStateDTO['phase'], slot: number, levelId = 'midtown'): RaceStateDTO => ({
    phase,
    levelId,
    missionId: 'sprint',
    title: 'Sprint',
    laps: 1,
    checkpointCount: 2,
    startsInMs: 0,
    elapsedMs: 0,
    lobbyInMs: 0,
    racers: [{ peerId: 'me', name: 'Me', color: [1, 0, 0], ready: true, slot, checkpointIndex: 0, lap: 1, finishMs: null, place: null, dnf: false, flags: 0 }],
  });

  function hooks() {
    const log: string[] = [];
    return {
      log,
      hooks: {
        levelId: 'midtown',
        startMission: (id: string) => {
          log.push(`start ${id}`);
          return { spawn: { x: 0, y: 1, z: 0, yawRad: 0 } };
        },
        holdAt: (p: { x: number; z: number } | null) => log.push(p ? `hold ${p.x.toFixed(1)},${p.z.toFixed(1)}` : 'release'),
        setAiRivals: (on: boolean) => log.push(`rivals ${on}`),
        snapCamera: () => log.push('snap'),
      },
    };
  }

  test('grid at the countdown, go at GO, AI rivals back in the lobby', () => {
    const { log, hooks: h } = hooks();
    const sync = new OnlineRaceSync(h);
    sync.update(state('lobby', 0), 'me');
    sync.update(state('countdown', 1), 'me');
    sync.update(state('countdown', 1), 'me'); // repeated states change nothing
    sync.update(state('racing', 1), 'me');
    sync.update(state('results', 1), 'me');
    sync.update(state('lobby', 0), 'me');
    expect(log).toEqual(['start sprint', 'rivals false', 'hold -3.8,6.5', 'snap', 'release', 'rivals true']);
  });

  test('a race in another city, or watching, leaves the car alone', () => {
    const { log, hooks: h } = hooks();
    const sync = new OnlineRaceSync(h);
    sync.update(state('countdown', 0, 'harbor'), 'me');
    sync.update(state('countdown', -1), 'me');
    expect(log).toEqual([]);
  });

  test('losing the connection mid-countdown lets the car go', () => {
    const { log, hooks: h } = hooks();
    const sync = new OnlineRaceSync(h);
    sync.update(state('countdown', 0), 'me');
    sync.update(null, null);
    expect(log.slice(-2)).toEqual(['release', 'rivals true']);
  });
});

describe('RealtimeHub races', () => {
  let server: http.Server | null = null;
  let hub: RealtimeHub | null = null;
  afterEach(() => {
    hub?.dispose();
    server?.close();
  });

  test('ready-up over the wire, GO by the server clock, results handed over to be saved', async () => {
    let now = 1_000_000;
    const saved: RaceRecordDTO[] = [];
    server = http.createServer();
    hub = new RealtimeHub(server, { raceTracks: lookup, onRaceFinished: (r) => saved.push(r), now: () => now, raceTickMs: 5 });
    await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res));
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;

    const races: RaceStateDTO[] = [];
    const ws = new WebSocket(url);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as WsServerMessage;
      if (msg.type === 'race:state') races.push(msg.race);
    };
    await new Promise<void>((res) => (ws.onopen = () => res()));
    const send = (m: object) => ws.send(JSON.stringify(m));
    const until = async (pred: () => boolean) => {
      for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
      expect(pred()).toBe(true);
    };
    const phase = () => races[races.length - 1]?.phase;

    send({ type: 'room:join', roomId: 'lab', name: 'Solo', color: [1, 0, 0] });
    await until(() => races.length > 0);
    send({ type: 'race:select', levelId: 'test', missionId: 'sprint' });
    send({ type: 'race:ready', ready: true, levelId: 'test' });
    await until(() => phase() === 'countdown');

    now += RACE_COUNTDOWN_MS;
    await until(() => phase() === 'racing');

    const state = (z: number) => ({
      type: 'ws:state',
      roomId: 'lab',
      snapshot: {
        name: 'Solo', color: [1, 0, 0], position: { x: 0, y: 1, z }, rotation: { x: 0, y: 0, z: 0, w: 1 },
        velocity: { x: 0, y: 0, z: -30 }, speedKmh: 108, isDrifting: false, propsSmashed: 0, seq: 1, timestamp: 0,
      },
    });
    for (let z = 0; z >= -210; z -= 15) {
      send(state(z));
      await new Promise((r) => setTimeout(r, 2));
      now += 500;
    }
    await until(() => phase() === 'results');
    expect(saved).toHaveLength(1);
    expect(saved[0].results[0]).toMatchObject({ name: 'Solo', place: 1, dnf: false });
    ws.close();
  });
});

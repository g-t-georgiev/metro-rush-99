import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CarConfigDTO,
  InputBatchDTO,
  parseInputBatch,
  raceGridPose,
  SIM_DT,
  SimStateDecoder,
  SimStateEncoder,
  SimStateWire,
  WsServerMessage,
} from '@metro/shared';
import { RealtimeHub } from '../apps/server/src/RealtimeHub';
import { allowedPoses, AuthorityLevel, AuthorityRoom, MAX_REPEAT } from '../apps/server/src/authority/AuthorityRoom';
import { createRng } from '@metro/content';
import { vec3 } from '@metro/sim/engine/math';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { carStateError, saveCarState } from '@metro/sim/sim/netCar';
import { CORRECTION_THRESHOLD, PredictedCar } from '@metro/sim/sim/predictedCar';
import { Simulation } from '@metro/sim/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

const LEVEL: AuthorityLevel = {
  bake: bakeLevel(MIDTOWN_LEVEL, GAME_CONTENT),
  poses: allowedPoses(missionsFromLevel(MIDTOWN_LEVEL)),
};
const lookup = (id: string) => (id === 'midtown' ? LEVEL : null);

function client(): { sim: Simulation; car: PredictedCar } {
  const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const car = new PredictedCar(sim, (): CarConfigDTO => ({
    levelId: 'midtown',
    vehicleId: sim.vehicle.config.archetypeId,
    grip: sim.vehicle.weatherGripMultiplier,
    damageScale: sim.vehicle.difficultyDamageScale,
    circuit: sim.city.circuitActive,
  }));
  return { sim, car };
}

/** A wobbly drive: throttle with a slow weave, a brake and a handbrake flick now and then. */
function inputsAt(step: number) {
  return {
    throttle: step % 300 < 240 ? 1 : 0,
    brake: step % 300 >= 260 ? 0.7 : 0,
    steer: Math.sin(step / 45) * 0.6,
    handbrake: step % 400 > 380,
  };
}

/** Messages in flight one way: each arrives `delaySteps` later, unless lost. */
class Link<T> {
  private queue: Array<{ at: number; msg: T }> = [];
  constructor(
    private readonly delaySteps: () => number,
    private readonly lossRate: number,
    private readonly random: () => number,
  ) {}
  public send(now: number, msg: T): void {
    if (this.random() < this.lossRate) return;
    this.queue.push({ at: now + this.delaySteps(), msg: structuredClone(msg) });
  }
  public receive(now: number): T[] {
    const due = this.queue.filter((m) => m.at <= now).sort((a, b) => a.at - b.at);
    this.queue = this.queue.filter((m) => m.at > now);
    return due.map((m) => m.msg);
  }
}

/**
 * The client stops; everything in flight reaches the server, which runs it
 * all, and its last state reaches the client. They must agree then.
 */
function settle(car: PredictedCar, room: AuthorityRoom, inFlight: InputBatchDTO[] = []): void {
  const last = car.takeBatch()!;
  for (const batch of [...inFlight, last]) room.receive('p1', parseInputBatch(batch)!);
  const lastSeq = last.frames[last.frames.length - 1].seq;
  for (let i = 0; i < 120 && room.states()[0].ack < lastSeq; i++) room.tick();
  expect(room.states()[0].ack).toBe(lastSeq);
  car.onServerState(room.states()[0]);
}

/**
 * One client and the server, stepped in lock step for `steps` fixed steps,
 * inputs going up every other step and states coming down every third, over
 * links with the given delay and loss.
 */
function play(opts: { steps: number; delay: () => number; loss: number; seed?: number; meddle?: (step: number, room: AuthorityRoom) => void }) {
  const { sim, car } = client();
  const room = new AuthorityRoom(lookup);
  const rng = createRng(opts.seed ?? 7);
  const up = new Link<InputBatchDTO>(opts.delay, opts.loss, rng);
  // States go down as they do on the wire: whole numbers, as changes from the last acknowledged.
  const down = new Link<SimStateWire>(opts.delay, opts.loss, rng);
  const encoder = new SimStateEncoder();
  const decoder = new SimStateDecoder();
  for (let step = 0; step < opts.steps; step++) {
    sim.setPlayerInput(inputsAt(step));
    car.step(SIM_DT);
    if (step % 2 === 1) up.send(step, car.takeBatch()!);
    for (const batch of up.receive(step)) room.receive('p1', parseInputBatch(batch)!);
    // The acknowledgement rides with the inputs (a step late here, as on the wire).
    encoder.ack(decoder.latest);
    room.tick();
    opts.meddle?.(step, room);
    if (step % 3 === 2 && room.states().length > 0) down.send(step, encoder.encode(room.states(), room.worldTime));
    for (const wire of down.receive(step)) {
      const cars = decoder.decode(wire);
      if (cars?.[0]) car.onServerState(cars[0]);
    }
  }
  settle(car, room, up.receive(Infinity));
  return { sim, car, room };
}

describe('server-run cars', () => {
  test('a client predicts its car exactly as the server runs it: no corrections on a clean link', () => {
    const { sim, car, room } = play({ steps: 900, delay: () => 5, loss: 0 });
    expect(car.stats.corrections).toBe(0);
    expect(car.stats.pending).toBe(0);
    expect(car.stats.lastError).toBeLessThan(CORRECTION_THRESHOLD);
    // It really drove somewhere.
    const server = room.carOf('p1')!;
    const spawn = sim.missions.getCurrentMission().spawn;
    expect(Math.hypot(server.vehicle.position.x - spawn.x, server.vehicle.position.z - spawn.z)).toBeGreaterThan(30);
    expect(carStateError(saveCarState(server), saveCarState(sim.car))).toBeLessThan(CORRECTION_THRESHOLD);
  });

  test('when the server disagrees the client snaps to it and replays its unacknowledged inputs', () => {
    const { sim, car, room } = play({
      steps: 600,
      delay: () => 6,
      loss: 0,
      // A shove only the server knows about (as a collision the client could not see would be).
      meddle: (step, r) => {
        if (step === 300) r.carOf('p1')!.vehicle.velocity.x += 6;
      },
    });
    expect(car.stats.corrections).toBeGreaterThanOrEqual(1);
    expect(car.stats.replayed).toBeGreaterThan(0);
    expect(carStateError(saveCarState(room.carOf('p1')!), saveCarState(sim.car))).toBeLessThan(CORRECTION_THRESHOLD);
  });

  test('a correction glides: the car is drawn where it was and eases onto the corrected path', () => {
    const { sim, car } = client();
    const room = new AuthorityRoom(lookup);
    for (let step = 0; step < 120; step++) {
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
      car.step(SIM_DT);
      room.receive('p1', parseInputBatch(car.takeBatch())!);
      room.tick();
      // A sideways shove only the server knows about.
      if (step === 100) room.carOf('p1')!.vehicle.position.x += 1;
      const s = room.states()[0];
      if (s && step >= 100) {
        const before = sim.drawnPose().position.x;
        const corrections = car.stats.corrections;
        car.onServerState(s);
        if (car.stats.corrections > corrections) {
          // Drawn where it was the moment before, though it is now a metre over.
          expect(sim.drawnPose().position.x).toBeCloseTo(before, 6);
          expect(Math.abs(sim.vehicle.position.x - before)).toBeGreaterThan(0.5);
          break;
        }
      }
    }
    expect(car.stats.corrections).toBe(1);
    // Half a second later the drawn car is on the real one.
    for (let i = 0; i < 30; i++) car.step(SIM_DT);
    expect(vec3.distance(sim.drawnPose().position, sim.vehicle.position)).toBeLessThan(0.01);
  });

  test('over a lossy, jittery link the client and server still agree once it settles', () => {
    const rng = createRng(99);
    const { sim, car, room } = play({ steps: 900, delay: () => 3 + Math.floor(rng() * 8), loss: 0.2, seed: 3 });
    expect(carStateError(saveCarState(room.carOf('p1')!), saveCarState(sim.car))).toBeLessThan(CORRECTION_THRESHOLD);
    // Redundant batches cover most losses: few steps needed a guessed input.
    expect(car.stats.corrections).toBeLessThan(30);
  });

  test('a reset on the client reaches the server even when the batch carrying it is lost', () => {
    const { sim, car } = client();
    const room = new AuthorityRoom(lookup);
    for (let step = 0; step < 200; step++) {
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
      if (step === 120) sim.resetVehicle();
      car.step(SIM_DT);
      const batch = car.takeBatch()!;
      // Every batch from just after the reset for a while is lost.
      if (step < 121 || step > 140) room.receive('p1', parseInputBatch(batch)!);
      room.tick();
      for (const s of room.states()) car.onServerState(s);
    }
    settle(car, room);
    expect(carStateError(saveCarState(room.carOf('p1')!), saveCarState(sim.car))).toBeLessThan(CORRECTION_THRESHOLD);
  });
});

describe('the server input queue', () => {
  function batchFor(seqs: number[], extra: Partial<InputBatchDTO> = {}): InputBatchDTO {
    const spawn = missionsFromLevel(MIDTOWN_LEVEL)[0].spawn;
    return {
      epoch: 'e1',
      cfg: { levelId: 'midtown', vehicleId: 'kestrel_gt', grip: 1, damageScale: 1, circuit: false },
      frames: seqs.map((seq) => ({ seq, i: [1, 0, 0, 0], g: 1, m: 0, h: 0 })),
      teleports: [{ seq: 1, pose: spawn }],
      hold: null,
      ...extra,
    };
  }

  test('a missing input repeats the last one for a few steps, then the car waits', () => {
    const room = new AuthorityRoom(lookup);
    room.receive('p', batchFor([1, 2, 3]));
    for (let i = 0; i < 3 + MAX_REPEAT + 5; i++) room.tick();
    // Three real steps, then MAX_REPEAT guessed ones, then nothing.
    expect(room.states()[0].ack).toBe(3 + MAX_REPEAT);
    const frozen = room.states()[0].s.position;
    room.tick();
    expect(room.states()[0].s.position).toEqual(frozen);
    // Inputs again, past the gap: it carries on from them.
    room.receive('p', batchFor([20, 21]));
    room.tick();
    expect(room.states()[0].ack).toBe(20);
  });

  test('a backlog is caught up two steps a tick', () => {
    const room = new AuthorityRoom(lookup);
    room.receive('p', batchFor(Array.from({ length: 12 }, (_, i) => i + 1)));
    room.tick();
    expect(room.states()[0].ack).toBe(2);
  });

  test('a car is only placed on a spawn or grid slot the level has', () => {
    const room = new AuthorityRoom(lookup);
    room.receive('cheat', batchFor([1, 2], { teleports: [{ seq: 1, pose: { x: 5000, y: 1, z: 5000, yawRad: 0 } }] }));
    room.tick();
    expect(room.states()).toHaveLength(0);
    const spawn = missionsFromLevel(MIDTOWN_LEVEL)[0].spawn;
    room.receive('fair', batchFor([1], { teleports: [{ seq: 1, pose: raceGridPose(spawn, 3) }] }));
    room.tick();
    expect(room.states().map((s) => s.peerId)).toEqual(['fair']);
  });

  test('a new epoch (the client reloaded) starts the car afresh', () => {
    const room = new AuthorityRoom(lookup);
    room.receive('p', batchFor([1, 2, 3, 4, 5]));
    for (let i = 0; i < 5; i++) room.tick();
    expect(room.states()[0].ack).toBe(5);
    room.receive('p', { ...batchFor([1]), epoch: 'e2' });
    room.tick();
    expect(room.states()[0].ack).toBe(1);
  });

  test('batches from the wire are checked and clamped', () => {
    expect(parseInputBatch(null)).toBeNull();
    expect(parseInputBatch({ epoch: 'x', cfg: { levelId: 'midtown', vehicleId: 'k' }, frames: [{ seq: 1, i: [1, 0, 0] }] })).toBeNull();
    const b = parseInputBatch({
      epoch: 'x',
      cfg: { levelId: 'midtown', vehicleId: 'k', grip: 9, damageScale: 0 },
      frames: [{ seq: 1.7, i: [4, -1, -3, 1], g: 12, m: 1, h: 0 }],
      teleports: [{ seq: 1, pose: { x: 'a' } }],
    })!;
    expect(b.cfg.grip).toBe(1);
    expect(b.cfg.damageScale).toBe(0.65);
    expect(b.frames[0]).toEqual({ seq: 1, i: [1, 0, -1, 1], g: 5, m: 1, h: 0 });
    expect(b.teleports).toHaveLength(0);
  });
});

describe('RealtimeHub with server-run cars', () => {
  let server: http.Server | null = null;
  let hub: RealtimeHub | null = null;
  afterEach(() => {
    hub?.dispose();
    server?.close();
  });

  test('tells clients the server runs the cars, runs their inputs and sends the states back', async () => {
    server = http.createServer();
    hub = new RealtimeHub(server, { authority: 'server', authorityLevels: lookup, manualAuthorityClock: true });
    await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res));
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`);
    const got: WsServerMessage[] = [];
    ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)) as WsServerMessage);
    await new Promise<void>((res) => (ws.onopen = () => res()));
    const until = async (pred: () => boolean) => {
      for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
      expect(pred()).toBe(true);
    };
    ws.send(JSON.stringify({ type: 'room:join', roomId: 'lab', name: 'Solo', color: [1, 0, 0] }));
    await until(() => got.some((m) => m.type === 'room:welcome'));
    const welcome = got.find((m) => m.type === 'room:welcome');
    expect(welcome?.type === 'room:welcome' && welcome.authority).toBe('server');

    const { sim, car } = client();
    for (let i = 0; i < 6; i++) {
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
      car.step(SIM_DT);
    }
    ws.send(JSON.stringify({ type: 'input:frames', roomId: 'lab', batch: car.takeBatch() }));
    await new Promise((r) => setTimeout(r, 30));
    for (let i = 0; i < 6; i++) hub.stepAuthority();
    await until(() => got.some((m) => m.type === 'sim:state'));
    const states = got.filter((m) => m.type === 'sim:state');
    const last = states[states.length - 1];
    if (last.type !== 'sim:state') throw new Error('unreachable');
    const decoder = new SimStateDecoder();
    const cars = decoder.decode(last.state)!;
    expect(last.state.base).toBe(-1);
    expect(cars).toHaveLength(1);
    expect(cars[0].ack).toBe(6);
    car.onServerState(cars[0]);
    expect(car.stats.corrections).toBe(0);
    expect(car.stats.pending).toBe(0);

    // Acknowledged: the next state comes as changes from it.
    ws.send(JSON.stringify({ type: 'input:frames', roomId: 'lab', batch: car.takeBatch(), simAck: decoder.latest }));
    await new Promise((r) => setTimeout(r, 30));
    const before = got.length;
    for (let i = 0; i < 3; i++) hub.stepAuthority();
    await until(() => got.slice(before).some((m) => m.type === 'sim:state'));
    const next = got.slice(before).find((m) => m.type === 'sim:state');
    if (next?.type !== 'sim:state') throw new Error('unreachable');
    expect(next.state.base).toBe(last.state.id);
    expect(next.state.cars[0].f).toBeUndefined();
    // No new inputs came: the server repeated the last one for those three steps.
    expect(decoder.decode(next.state)![0].ack).toBe(9);
    ws.close();
  });

  test('server-authoritative batches and sim:state propagate ghosting reason and headlights', () => {
    const sim = new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    let ghostCode: 0 | 1 | 2 = 1;
    let headlightsOn: 0 | 1 = 1;
    const car = new PredictedCar(
      sim,
      (): CarConfigDTO => ({
        levelId: 'midtown',
        vehicleId: sim.vehicle.config.archetypeId,
        grip: sim.vehicle.weatherGripMultiplier,
        damageScale: sim.vehicle.difficultyDamageScale,
        circuit: sim.city.circuitActive,
      }),
      () => ({ ghost: ghostCode, hl: headlightsOn }),
    );
    const room = new AuthorityRoom(lookup);
    const enc = new SimStateEncoder();
    const dec = new SimStateDecoder();

    sim.setPlayerInput({ throttle: 0.5, brake: 0, steer: 0, handbrake: false });
    car.step(SIM_DT);
    const batch1 = parseInputBatch(car.takeBatch()!)!;
    expect(batch1.ghost).toBe(1);
    expect(batch1.hl).toBe(1);
    room.receive('p1', batch1);
    room.tick();

    const wire1 = enc.encode(room.states(), room.worldTime);
    const cars1 = dec.decode(wire1)!;
    expect(cars1[0].ghost).toBe(1);
    expect(cars1[0].hl).toBe(true);

    // Transition to speedzone ghost + headlights off and verify delta update preserves exact flags.
    enc.ack(dec.latest);
    ghostCode = 2;
    headlightsOn = 0;
    car.step(SIM_DT);
    room.receive('p1', parseInputBatch(car.takeBatch()!)!);
    room.tick();

    const wire2 = enc.encode(room.states(), room.worldTime);
    const cars2 = dec.decode(wire2)!;
    expect(cars2[0].ghost).toBe(2);
    expect(cars2[0].hl).toBe(false);
  });
});

import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_TIERS, type PoliceTuning } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceOrderEvent } from '@metro/sim/ecs/events';
import { Operators } from '@metro/sim/ecs/police/operators';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING, IN_BLOCK, ON_PATROL } from './policeJobs';

const DT = 1 / 60;

type Tuning = PoliceTuning['operators'];
/** Room for everybody unless a test says otherwise. */
const ROOMY: Tuning = { start: [[3, 3]], most: [[3, 3]], moreEverySec: 1000, unitsEach: 12, callSec: 3 };

/** A control room with a chase on, and `out` cars after the player. */
function room(numbers: Partial<Tuning> = {}, out = 0) {
  const world = new ECSWorld();
  const state = new PoliceState();
  state.tuning = { ...state.tuning, operators: { ...ROOMY, ...numbers } };
  state.anyChasing = true;
  const told: string[] = [];
  const operators = new Operators(state, { report: (_, kind) => void told.push(kind) });
  const cops: number[] = [];
  const send = (n: number) => {
    for (let i = 0; i < n; i++) {
      const id = world.createEntity();
      world.addComponent(id, PoliceBrainComponent, Object.assign(new PoliceBrainComponent(), CHASING));
      world.addComponent(id, ActiveComponent, new ActiveComponent());
      cops.push(id);
    }
  };
  state.step.cops = cops;
  send(out);
  operators.update(world, { dt: 0 });
  return { operators, state, told, send, brain: (i: number) => world.requireComponent(cops[i], PoliceBrainComponent), wait: (dt: number) => operators.update(world, { dt }) };
}

describe('the operators', () => {
  test('are there from the start of a chase, and go home with it', () => {
    const { operators, state, wait } = room();
    expect(operators.atDesk).toBe(3);
    state.anyChasing = false;
    wait(DT);
    expect(operators.atDesk).toBe(0);
  });

  test('how many there are lies in the two spans and differs from chase to chase', () => {
    const { operators, state, wait } = room({ start: [[1, 2]], most: [[4, 6]], moreEverySec: 0 });
    const [starts, mosts] = [new Set<number>(), new Set<number>()];
    for (let chase = 0; chase < 40; chase++) {
      state.anyChasing = false;
      wait(10);
      state.anyChasing = true;
      wait(DT);
      starts.add(operators.atDesk);
      for (let i = 0; i < 20; i++) {
        operators.take('car', 99);
        wait(DT);
      }
      mosts.add(operators.atDesk);
    }
    expect([...starts].sort()).toEqual([1, 2]);
    expect([...mosts].sort()).toEqual([4, 5, 6]);
  });

  test('with all of them on a call the next waits, and the one that has waited longest goes first', () => {
    const { operators: o, wait } = room({ start: [[1, 1]], most: [[1, 1]] });
    expect(o.take('car')).toBe(true);
    expect([o.take('block'), o.take('car')]).toEqual([false, false]);
    expect(o.waiting).toEqual(['block', 'car']);
    wait(1);
    o.take('block');
    o.take('car');
    wait(2.1);
    expect(o.take('car')).toBe(false);
    expect(o.take('block')).toBe(true);
    expect(o.waiting).toEqual(['car']);
  });

  test('a call nobody makes any more holds up no other', () => {
    const { operators: o, wait } = room({ start: [[1, 1]], most: [[1, 1]] });
    o.take('car');
    o.take('block');
    wait(3.1);
    expect(o.take('special')).toBe(true);
  });

  test('come one by one while calls wait, never otherwise and never more than the most', () => {
    const { operators: o, told, wait } = room({ start: [[1, 1]], most: [[3, 3]], moreEverySec: 2, unitsEach: 1 }, 1);
    for (let i = 0; i < 10; i++) wait(1);
    expect(o.atDesk).toBe(1);
    const seen: number[] = [];
    for (let i = 0; i < 8; i++) {
      o.take('car', 9);
      wait(1);
      seen.push(o.atDesk);
    }
    expect(seen).toEqual([1, 2, 2, 3, 3, 3, 3, 3]);
    expect(told).toEqual(['operator', 'operator', 'full']);
  });

  test('with as many cars out as they can lead, a new one goes only for one that is wrecked or gave up', () => {
    const { operators: o, brain, send, wait } = room({ start: [[2, 2]], most: [[2, 2]], unitsEach: 2 }, 4);
    expect(o.take('car')).toBe(false);
    brain(1).wrecked = true;
    wait(1);
    expect(o.take('car')).toBe(true);
    expect(o.take('car')).toBe(false);
    send(1);
    Object.assign(brain(2), ON_PATROL);
    Object.assign(brain(3), IN_BLOCK);
    wait(3.1);
    expect(o.take('car')).toBe(true);
    expect(o.take('special')).toBe(false);
  });

  test('a roadblock that needs more cars than they can lead holds up no single car', () => {
    const { operators: o } = room({ start: [[2, 2]], most: [[2, 2]], unitsEach: 2 }, 3);
    expect(o.take('block', 3)).toBe(false);
    expect(o.take('car')).toBe(true);
    // One made of cars that are on the chase already always fits.
    expect(o.take('block', 0)).toBe(true);
  });

  test('in an escape everybody is there, and its mission alone says how many cars', () => {
    const { operators: o, state } = room({ start: [[1, 1]], most: [[2, 2]], unitsEach: 1 }, 6);
    expect(o.take('block', 2)).toBe(false);
    state.step.escape = { copCount: 6, started: true, toldSec: 0 };
    expect(o.take('block', 2)).toBe(true);
    expect(o.atDesk).toBe(2);
  });
});

/** 60 seconds of a hot chase: how many units were sent by then, the most who were out, and whether a call ever waited. */
function chase(tier: (typeof DIFFICULTY_TIERS)[number], numbers?: Partial<Tuning>) {
  const sim = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const { police } = sim;
  police.density = 1;
  police.difficulty = tier;
  if (numbers) {
    // The difficulty puts its own numbers back every step.
    const tuning = { ...police.state.tuning, operators: { ...police.state.tuning.operators, ...numbers } };
    Object.defineProperty(police.state, 'tuning', { get: () => tuning, set: () => {} });
  }
  const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
  const { x, y, z } = sim.vehicle.position;
  Object.assign(sim.ecs.requireComponent(cops[0], KinematicBodyComponent).body.position, { x: x + 12, y, z });
  let waited = false;
  const sentAt: number[] = [];
  for (let i = 0; i < 60 / DT; i++) {
    Object.assign(sim.ecs.requireComponent(cops[0], PoliceBrainComponent), { ...CHASING, heatTimer: 20 });
    sim.setPlayerInput({ throttle: 0.6, brake: 0, steer: Math.sin(i / 200) * 0.3, handbrake: false });
    sim.step(DT);
    waited ||= police.control.operators.waiting.length > 0;
    for (const e of new Set(sim.ecs.events.read(PoliceOrderEvent))) if (e.why === 'called' || e.why === 'brought' || e.why === 'special') sentAt.push(i * DT);
  }
  return { waited, sentAt };
}

const NO_LIMIT: Partial<Tuning> = { start: [[12, 12]], most: [[12, 12]], unitsEach: 12, callSec: 0 };

describe('in a chase', () => {
  test('on normal and hard hardly any help is held up', () => {
    for (const tier of ['normal', 'hard'] as const) {
      const [usual, free] = [chase(tier), chase(tier, NO_LIMIT)];
      expect(usual.sentAt.length).toBeGreaterThanOrEqual(free.sentAt.length - 1);
    }
  }, 90_000);

  test('with a single slow one help arrives later', () => {
    const [usual, slow] = [chase('hard'), chase('hard', { start: [[1, 1]], most: [[1, 1]], callSec: 25 })];
    expect(slow.waited).toBe(true);
    expect(slow.sentAt.length).toBeLessThan(usual.sentAt.length);
  }, 90_000);
});

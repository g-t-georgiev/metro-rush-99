import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_TIERS } from '@metro/content';
import { KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceOrderEvent } from '@metro/sim/ecs/events';
import { Operators } from '@metro/sim/ecs/police/operators';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

const DT = 1 / 60;

function room(most: number, callSec = 3): Operators {
  const state = new PoliceState();
  state.tuning = { ...state.tuning, operators: { most: [most], callSec } };
  return new Operators(state);
}

describe('the operators', () => {
  test('come as calls need them and leave after', () => {
    const o = room(3);
    expect(o.atDesk).toBe(0);
    expect([o.take('car'), o.take('block')]).toEqual([true, true]);
    expect(o.atDesk).toBe(2);
    o.update({ dt: 3.1 });
    expect(o.atDesk).toBe(0);
  });

  test('with all of them busy a call waits, and the one that has waited longest goes first', () => {
    const o = room(1);
    expect(o.take('car')).toBe(true);
    expect([o.take('block'), o.take('car')]).toEqual([false, false]);
    expect(o.waiting).toEqual(['block', 'car']);
    o.update({ dt: 1 });
    o.take('block');
    o.take('car');
    o.update({ dt: 2.1 });
    expect(o.take('car')).toBe(false);
    expect(o.take('block')).toBe(true);
    expect(o.waiting).toEqual(['car']);
  });

  test('a call nobody makes any more holds up no other', () => {
    const o = room(1);
    o.take('car');
    o.take('block');
    o.update({ dt: 3.1 });
    expect(o.take('special')).toBe(true);
  });
});

/** 60 seconds of a hot chase: how many units were sent by then, and whether a call ever waited. */
function chase(tier: (typeof DIFFICULTY_TIERS)[number], operators?: { most: number[]; callSec: number }) {
  const sim = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const { police } = sim;
  police.density = 1;
  police.difficulty = tier;
  if (operators) {
    // The difficulty puts its own numbers back every step.
    const tuning = { ...police.state.tuning, operators };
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

describe('in a chase', () => {
  test('nobody waits for an operator on any difficulty as it is', () => {
    for (const tier of DIFFICULTY_TIERS) expect(chase(tier).waited).toBe(false);
  }, 90_000);

  test('with a single slow one help arrives later', () => {
    const [usual, slow] = [chase('hard'), chase('hard', { most: [1], callSec: 25 })];
    expect(slow.waited).toBe(true);
    expect(slow.sentAt.length).toBeLessThan(usual.sentAt.length);
  }, 90_000);
});

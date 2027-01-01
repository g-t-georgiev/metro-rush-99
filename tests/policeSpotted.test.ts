import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceSpottedEvent } from '@metro/sim/ecs/events';
import { PoliceSpottedSystem } from '@metro/sim/ecs/police/policeSpottedSystem';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { Simulation } from '@metro/sim/sim/Simulation';
import { SpottedPreference } from '../src/game/services/SpottedPreference';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const newSim = () => new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });

describe('the moment a chase begins', () => {
  const setup = () => {
    const world = new ECSWorld();
    const state = new PoliceState();
    const cops = [30, 12].map((x) => {
      const id = world.createEntity();
      const body = { position: { x, y: 0, z: 0 } };
      world.addComponent(id, KinematicBodyComponent, { body } as unknown as KinematicBodyComponent);
      return { id, dist: x, inSight: true };
    });
    world.addFixedSystem(new PoliceSpottedSystem(state));
    const run = (sec: number, chased: boolean): number[] => {
      state.chaseCandidates.splice(0, Infinity, ...(chased ? cops : []));
      const told: number[] = [];
      for (let i = 0; i < Math.round(sec / DT); i++) {
        world.stepFixed(DT, 0);
        for (const e of world.events.read(PoliceSpottedEvent)) told.push(e.entity);
      }
      return told;
    };
    return { state, cops, run };
  };

  test('is told once, with the nearest cop, and again only for another chase', () => {
    const { cops, run } = setup();
    const again = POLICE_TUNING.radio.spottedAgainSec;
    expect(run(5, true)).toEqual([cops[1].id]);
    run(again / 2, false);
    expect(run(5, true)).toEqual([]);
    run(again + 1, false);
    expect(run(1, true)).toEqual([cops[1].id]);
  });

  test('is no news in an escape', () => {
    const { state, run } = setup();
    state.step.escape = { copCount: 2, started: true, toldSec: 0 };
    expect(run(5, true)).toEqual([]);
  });

  test('comes when a cop on the street joins a chase', () => {
    const sim = newSim();
    sim.traffic.enabled = sim.roamers.enabled = false;
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    sim.step(DT);
    const { position } = sim.vehicle;
    const [id] = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
    const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
    Object.assign(body.position, { x: position.x + 12, z: position.z });
    Object.assign(sim.ecs.requireComponent(id, PoliceBrainComponent), { ...CHASING, heatTimer: 5 });
    let told = 0;
    for (let t = 0; t < 2; t += DT) {
      sim.step(DT);
      told += sim.ecs.events.read(PoliceSpottedEvent).length;
    }
    expect(told).toBe(1);
  }, 20_000);
});

test('the choice is remembered, on at first', () => {
  const kept = new Map<string, string>();
  const preference = new SpottedPreference({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) });
  expect(preference.load()).toBe(true);
  preference.save(false);
  expect(preference.load()).toBe(false);
});

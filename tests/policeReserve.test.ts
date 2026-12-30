import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceRadioEvent } from '@metro/sim/ecs/events';
import { isSpotVisibleToPlayer } from '@metro/sim/game/trafficBubble';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING, policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { findVehicleSpec, VEHICLE_ROSTER } from '@metro/sim/game/vehicles';
import { DIFFICULTY_TIERS, policeTierNumbers, PoliceTuning, reservePool } from '@metro/content';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const TOP = 3;

function game(tier: 'easy' | 'normal' | 'hard' = 'normal') {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.setDifficulty(tier);
  const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent);
  const brain = (id: number) => sim.ecs.requireComponent(id, PoliceBrainComponent);
  const body = (id: number) => sim.ecs.requireComponent(id, KinematicBodyComponent).body;
  const active = (id: number) => sim.ecs.requireComponent(id, ActiveComponent).active;
  const special = cops.filter((id) => brain(id).reserve !== '');
  const usual = cops.filter((id) => brain(id).reserve === '');
  /** Holds the chase at this heat, with one cop beside the player who sees them. */
  const chaseAt = (heat: number) => {
    const { state } = sim.police;
    const first = usual[0];
    const { position } = sim.vehicle;
    Object.assign(body(first).position, { x: position.x + 5, y: position.y, z: position.z + 5 });
    Object.assign(brain(first), CHASING);
    brain(first).heatTimer = 20;
    brain(first).seesPlayer = true;
    state.chaseAgeSec = heat >= TOP ? POLICE_TUNING.heat.afterSec[1] + 5 : heat === 2 ? 30 : 1;
  };
  const step = (sec: number, each?: () => void) => {
    for (let i = 0; i < sec / DT; i++) {
      each?.();
      sim.step(DT);
    }
  };
  return { sim, special, usual, brain, body, active, chaseAt, step };
}

describe('the special police cars', () => {
  test('are police cars nobody can pick in the garage: one heavier, one faster than the usual', () => {
    const usual = findVehicleSpec('interceptor_gt')!;
    const cars = [...reservePool(POLICE_TUNING).keys()].map((id) => findVehicleSpec(id)!);
    expect(cars.length).toBeGreaterThan(1);
    for (const car of cars) {
      expect(car.roles).toEqual(['police']);
      expect(VEHICLE_ROSTER).not.toContain(car);
    }
    expect(Math.max(...cars.map((c) => c.mass))).toBeGreaterThan(usual.mass * 1.4);
    expect(Math.max(...cars.map((c) => c.topSpeedMs))).toBeGreaterThan(usual.topSpeedMs * 1.1);
    // The engine has to carry the speed the tuning asks for.
    for (const tier of DIFFICULTY_TIERS) {
      const { reserve, chase } = policeTuningFor(tier);
      for (const { prefab, speedFactor } of reserve.units) expect(chase.speedMs * chase.heatFactor.at(-1)! * speedFactor).toBeLessThan(findVehicleSpec(prefab)!.topSpeedMs);
    }
  });

  test('none comes before heat 3, on any difficulty', () => {
    for (const tier of DIFFICULTY_TIERS) {
      const { units } = policeTuningFor(tier).reserve;
      for (const { cars } of units) expect([cars[0], cars[1], cars[2] > 0]).toEqual([0, 0, true]);
    }
    const { special, active, chaseAt, step } = game();
    expect(special.length).toBe([...reservePool(POLICE_TUNING).values()].reduce((a, b) => a + b, 0));
    step(12, () => {
      chaseAt(2);
      expect(special.some(active)).toBe(false);
    });
  }, 30_000);

  test('from heat 3 they join out of sight, one after the other and no more than allowed, and it is said on the radio', () => {
    const { sim, special, active, body, brain, chaseAt, step } = game();
    const came = new Set<number>();
    let calls = 0;
    step(30, () => {
      chaseAt(TOP);
      calls += sim.ecs.events.read(PoliceRadioEvent).filter((c) => c.kind === 'special' && c.part === 'call').length;
      for (const id of special) {
        if (!active(id) || came.has(id)) continue;
        came.add(id);
        expect(brain(id).chasing).toBe(true);
        const { x, z } = body(id).position;
        const { position } = sim.vehicle;
        expect(isSpotVisibleToPlayer(sim.city, sim.police.frustum, position.x, position.z, x, z, [])).toBe(false);
      }
    });
    const want = POLICE_TUNING.reserve.units.map((u) => u.cars[TOP - 1]);
    expect(came.size).toBe(want.reduce((a, b) => a + b, 0));
    for (const [i, { prefab }] of POLICE_TUNING.reserve.units.entries()) expect([...came].filter((id) => brain(id).reserve === prefab).length).toBe(want[i]);
    expect(calls).toBeGreaterThan(0);
  }, 30_000);

  test('near the player each takes the place it is made for from a usual car, and keeps it', () => {
    const { sim, special, usual, active, body, brain, step } = game();
    const { state } = sim.police;
    const [truck, coupe] = ['behind', 'beside'].map((place) => special.find((id) => POLICE_TUNING.reserve.units.find((u) => u.prefab === brain(id).reserve)!.place === place)!);
    const near = [...usual.slice(0, 3), truck, coupe];
    const v = sim.vehicle;
    const hold = () => {
      Object.assign(v.velocity, { x: 0, y: 0, z: -25 });
      state.chaseAgeSec = POLICE_TUNING.heat.afterSec[1] + 5;
      near.forEach((id, i) => {
        if (i >= 3) sim.ecs.requireComponent(id, ActiveComponent).active = true;
        Object.assign(brain(id), { ...CHASING, heatTimer: 20, seesPlayer: true, wrecked: false });
        Object.assign(body(id).position, { x: v.position.x + (i % 2 ? 4 : -4), y: v.position.y, z: v.position.z + 8 + i * 6 });
      });
    };
    step(0.5, hold);
    expect(near.every(active)).toBe(true);
    expect(state.tail).toBe(truck);
    expect(state.boxers).toContain(coupe);
    // The other side is still a usual car's.
    expect(state.boxers.some((id) => usual.includes(id))).toBe(true);
  });

  test('they go again, unseen, once the chase is over', () => {
    const { sim, special, active, body, chaseAt, step } = game();
    step(22, () => chaseAt(TOP));
    expect(special.filter(active).length).toBeGreaterThan(0);
    // Let go, somewhere else.
    sim.police.standDown(1000);
    const before = new Map<number, boolean>();
    step(25, () => {
      for (const id of special) {
        if (before.get(id) && !active(id)) {
          const { x, z } = body(id).position;
          expect(isSpotVisibleToPlayer(sim.city, sim.police.frustum, sim.vehicle.position.x, sim.vehicle.position.z, x, z, [])).toBe(false);
        }
        before.set(id, active(id));
      }
    });
    // Whoever still stands in view waits; none starts a new chase.
    expect(sim.police.anyChasing).toBe(false);
  }, 30_000);

  test('the usual cars are neither fewer nor others than before', () => {
    const { sim, usual, active, step } = game();
    sim.police.density = 0.5;
    step(0.1);
    expect(usual.filter(active).length).toBe(Math.round(usual.length * 0.5));
  });

  test('one car named wrongly, or a heat there is none of, is a fault in the file', () => {
    const units = [{ prefab: 'police_arrow', cars: [0, 0, 0, 1, 1], speedFactor: 1, offWayDeg: 75, place: 'beside' as const }];
    expect(PoliceTuning.safeParse({ ...POLICE_TUNING, reserve: { againSec: 5, fromM: [80, 170] as [number, number], startShare: 1, units } }).success).toBe(false);
    expect(reservePool({ ...POLICE_TUNING, tiers: {}, reserve: { againSec: 5, fromM: [80, 170], startShare: 1, units: [{ ...units[0], cars: [0, 2] }] } })).toEqual(new Map([['police_arrow', 2]]));
    expect(policeTierNumbers(POLICE_TUNING, 'hard').reserve).not.toEqual(POLICE_TUNING.reserve);
  });
});

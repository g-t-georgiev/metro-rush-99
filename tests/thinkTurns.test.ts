import { describe, expect, test } from 'bun:test';
import { PedestrianBrainComponent, PlayerVehicleComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { stepsToNextTurn, thinksNow } from '@metro/sim/ecs/thinkTurns';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { PEOPLE_TUNING } from '@metro/sim/game/content/peopleTuning';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { Simulation } from '@metro/sim/sim/Simulation';

const RATE = { eachStepM: 50, midEvery: 2, farM: 110, farEvery: 4 };

describe('whose turn it is to think', () => {
  const turns = (distanceM: number, turn: number) => Array.from({ length: 12 }, (_, tick) => thinksNow(RATE, distanceM, tick, turn)).filter(Boolean).length;

  test('near the player every step, further off every second, far away every fourth', () => {
    expect([49, 50, 109, 110].map((m) => turns(m, 3))).toEqual([12, 6, 6, 3]);
  });

  test('the next turn is the very step that is told', () => {
    for (const distanceM of [10, 80, 200]) for (let tick = 0; tick < 8; tick++) {
      const steps = stepsToNextTurn(RATE, distanceM, tick, 3);
      for (let k = 1; k < steps; k++) expect(thinksNow(RATE, distanceM, tick + k, 3)).toBe(false);
      expect(thinksNow(RATE, distanceM, tick + steps, 3)).toBe(true);
    }
  });

  test('those far away are spread evenly over the steps', () => {
    for (let tick = 0; tick < 8; tick++) expect(Array.from({ length: 40 }, (_, turn) => thinksNow(RATE, 200, tick, turn)).filter(Boolean).length).toBe(10);
  });
});

describe('in the city', () => {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  for (let i = 0; i < 120; i++) sim.step(1 / 60);

  test('people far away walk on in every step, and evenly', () => {
    const { position } = sim.ecs.requireComponent(sim.ecs.query(PlayerVehicleComponent)[0], PlayerVehicleComponent).vehicle;
    const far = sim.ecs.query(PedestrianBrainComponent).map((id) => sim.ecs.requireComponent(id, PedestrianBrainComponent)).filter((p) => Math.hypot(p.position.x - position.x, p.position.z - position.z) > PEOPLE_TUNING.think.farM);
    const least = far.map(() => Infinity);
    const most = far.map(() => 0);
    for (let i = 0; i < 16; i++) {
      sim.step(1 / 60);
      far.forEach((p, k) => {
        const m = Math.hypot(p.position.x - p.prevPosition.x, p.position.z - p.prevPosition.z);
        least[k] = Math.min(least[k], m);
        most[k] = Math.max(most[k], m);
      });
    }
    const even = far.filter((_, k) => most[k] > 0.01 && least[k] > most[k] * 0.8).length;
    const walking = most.filter((m) => m > 0.01).length;
    expect(walking).toBeGreaterThan(10);
    expect(even / walking).toBeGreaterThan(0.8);
  });

  test('no driver goes without a thought for longer than the slowest rate', () => {
    let longest = 0;
    for (let i = 0; i < 120; i++) {
      sim.step(1 / 60);
      for (const id of sim.ecs.query(TrafficBrainComponent)) longest = Math.max(longest, sim.ecs.requireComponent(id, TrafficBrainComponent).sinceThoughtSec);
    }
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThan(STREET_RULES.think.farEvery / 60);
  });
});

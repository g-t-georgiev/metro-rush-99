import { describe, expect, test } from 'bun:test';
import { KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { drivingRules } from '@metro/sim/game/content/drivingRules';
import { PoliceDriving } from '@metro/sim/ecs/police/policeDriving';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, SpatialHashGrid, StaticCollider } from '@metro/sim/engine/physics';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { difficultyLevel } from '@metro/sim/game/content/difficulty';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING, policeTuningFor } from '@metro/sim/game/content/policeTuning';
import type { CitySim } from '@metro/sim/game/citySim';
import { PassingDriver, planPass } from '@metro/sim/game/passTraffic';
import type { TrafficObstacle } from '@metro/sim/game/trafficRules';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CHASING } from './policeJobs';

const { corner: CORNER } = POLICE_TUNING;
/** Street racers and rivals get past others by this rule; the numbers are only for these tests. */
const PASS = { lookSec: 1.6, lookMinM: 6, roomM: 0.7, maxSideM: 7, brakeMs2: 8 };

describe('getting past the cars ahead', () => {
  /** Northbound (-z) at 25 m/s; right is +x. */
  const me: PassingDriver = { x: 0, y: 0.6, z: 0, ux: 0, uz: -1, speedMs: 25, halfWidth: 1, halfLength: 2.2, offsetM: 0 };
  const car = (x: number, z: number, speedMs = 0, headingRad = 0, y = 0.6): TrafficObstacle => ({ x, y, z, speedMs, headingRad, halfLength: 2.2, halfWidth: 1 });
  const always = () => true;

  test('nothing in the way: straight on', () => {
    expect(planPass(me, [], PASS, always)).toBeNull();
    expect(planPass(me, [car(5, -25)], PASS, always)).toBeNull();
    // Behind, on the bridge above, or driving off as fast.
    expect(planPass(me, [car(0, 15), car(0, -25, 0, 0, 6), car(0, -25, 25)], PASS, always)).toBeNull();
  });

  test('it moves over by as little as it takes, with room between the cars', () => {
    const plan = planPass(me, [car(0.6, -25)], PASS, always)!;
    expect(plan.behind).toBeNull();
    expect(plan.offsetM).toBeLessThan(0);
    expect(0.6 - plan.offsetM).toBeGreaterThanOrEqual(2 + PASS.roomM - 1e-9);
    expect(planPass(me, [car(-0.6, -25)], PASS, always)!.offsetM).toBeGreaterThan(0);
    // On its way past on one side it does not change its mind.
    expect(planPass({ ...me, offsetM: 2 }, [car(0.6, -25)], PASS, always)!.offsetM).toBeGreaterThan(0);
  });

  test('not into another car, nor where there is no road', () => {
    const left = car(-3, -27);
    expect(planPass(me, [car(0.6, -25), left], PASS, always)!.offsetM).toBeGreaterThan(0);
    expect(planPass(me, [car(0.6, -25)], PASS, (side) => side > 0)!.offsetM).toBeGreaterThan(0);
  });

  test('blocked on both sides it stays behind the nearest', () => {
    const plan = planPass(me, [car(0, -25, 9), car(-3, -30), car(3, -30)], { ...PASS, maxSideM: 4 }, always)!;
    expect(plan.offsetM).toBe(0);
    expect(plan.behind!.speedMs).toBeCloseTo(9);
    expect(plan.behind!.gapM).toBeCloseTo(25 - 4.4);
  });

  test('standing with a lamp post before it, it sets off round it', () => {
    const post: TrafficObstacle = { x: 0.4, y: 0.6, z: -4, speedMs: 0, headingRad: 0, halfLength: 0.2, halfWidth: 0.2 };
    expect(planPass({ ...me, speedMs: 0 }, [post], PASS, always)!.offsetM).toBeLessThan(-0.5);
  });

  test('one coming the other way is minded from further off', () => {
    const far = -(25 * PASS.lookSec + 15);
    expect(planPass(me, [car(0, far)], PASS, always)).toBeNull();
    expect(planPass(me, [car(0, far, 14, Math.PI)], PASS, always)).not.toBeNull();
  });
});

describe('braking for bends', () => {
  /** North for 200 m, then a right angle; a house stands in the corner. */
  const nodes: CityRoadNode[] = [
    { id: 0, x: 0, z: 200, neighbors: [1] },
    { id: 1, x: 0, z: 0, neighbors: [0, 2] },
    { id: 2, x: 200, z: 0, neighbors: [1] },
  ];
  const house: StaticCollider = { kind: 'box', min: { x: 12, y: 0, z: 12 }, max: { x: 180, y: 20, z: 180 } };
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build([house]);
  const city = { spatialGrid, roadGraph: { nodes } } as unknown as CitySim;
  /** The limit this far before the bend, at the speed a cop still has there: a fast one looks past a junction sooner. */
  const limitAt = (distM: number, change: (s: PoliceState) => void = () => {}): number => {
    const s = new PoliceState();
    s.tuning = { ...s.tuning, corner: { ...CORNER, misjudgeShare: [0, 0, 0] } };
    change(s);
    const driving = new PoliceDriving(s);
    const body: AgentPhysicsBody = { position: vec3.create(0, 0.65, distM), velocity: vec3.create(0, 0, distM < 20 ? -8 : -30), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
    driving.chaseWaypoint(city, new PoliceBrainComponent(), new KinematicBodyComponent(body), 190, 0.65, 0, 1 / 60, drivingRules('chase'));
    return driving.limitMs;
  };

  test('the nearer the bend the slower, always in time to brake for it', () => {
    const bend = limitAt(14);
    expect(bend).toBeGreaterThan(6);
    expect(bend).toBeLessThan(16);
    for (const d of [30, 60, 100]) {
      expect(limitAt(d)).toBeGreaterThan(limitAt(d - 15));
      expect(limitAt(d)).toBeLessThanOrEqual(Math.sqrt(bend * bend + 2 * CORNER.brakeMs2 * d));
    }
  });

  test('a hotter chase takes it faster, a misjudged one too fast', () => {
    const hot = limitAt(14, (s) => void (s.heatLevel = 3));
    expect(hot).toBeGreaterThan(limitAt(14));
    const wrong = limitAt(14, (s) => {
      s.heatLevel = 3;
      s.tuning = { ...s.tuning, corner: { ...CORNER, misjudgeShare: [1, 1, 1] } };
    });
    expect(wrong).toBeGreaterThan(hot * 1.3);
  });

  test('that is now and then, and more often the hotter the chase', () => {
    for (const tier of ['easy', 'hard']) {
      const { misjudgeShare } = policeTuningFor(tier).corner;
      expect(misjudgeShare[0]).toBeLessThan(misjudgeShare[1]);
      expect(misjudgeShare[1]).toBeLessThan(misjudgeShare[2]);
      expect(misjudgeShare[2]).toBeLessThan(0.25);
    }
  });
});

describe('a cop near the player or in their view has no more engine or grip than its car', () => {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const cops = sim.ecs.query(PoliceBrainComponent, SteeringComponent);
  // One chase in parts, each going on where the last one ended, or it takes nearly as long as one test may.
  test.each([0, 5, 10, 15])('in the 5 s of a chase from second %i on', (from) => {
    for (let i = from * 60; i < (from + 5) * 60; i++) {
      if (i % 120 === 0) for (const id of cops) Object.assign(sim.ecs.requireComponent(id, PoliceBrainComponent), { ...CHASING, heatTimer: 20 });
      sim.step(1 / 60);
      for (const id of cops) {
        const { engineBoost, gripBoost, throttleScale } = sim.ecs.requireComponent(id, SteeringComponent);
        expect(throttleScale).toBe(1);
        if (engineBoost === 1 && gripBoost === 1) continue;
        // More only far off, unseen, and while the police know where the player is.
        const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
        const { police: most } = difficultyLevel(sim.missions.difficulty).help;
        expect(Math.hypot(x - sim.vehicle.position.x, z - sim.vehicle.position.z)).toBeGreaterThan(most.fromM - 2);
        expect(engineBoost).toBeLessThanOrEqual(1 + most.engine);
        expect(gripBoost).toBeLessThanOrEqual(1 + most.grip);
      }
    }
  });
});

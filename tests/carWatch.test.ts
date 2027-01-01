import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { CarWatch } from '@metro/sim/ecs/police/carWatch';
import { PoliceDriving } from '@metro/sim/ecs/police/policeDriving';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { vec3 } from '@metro/sim/engine/math';
import { SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import type { CitySim } from '@metro/sim/game/citySim';
import type { TrafficObstacle } from '@metro/sim/game/trafficRules';
import { CHASING } from './policeJobs';

interface Cop { x: number; z: number; ms: number; headingRad?: number; wrecked?: boolean }

/** Cops on an open square, the player 100 m to the north (-z): where the first one steers, heading for them at 20 m/s or so. */
function watch(cops: Cop[], rules: Partial<PoliceState['tuning']['cars']> = {}, walls: StaticCollider[] = [], traffic: TrafficObstacle[] = []) {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(walls);
  const city = { spatialGrid } as unknown as CitySim;
  const state = new PoliceState();
  state.tuning = { ...state.tuning, cars: { ...state.tuning.cars, everySteps: 1, missShare: [0], ...rules } };
  const ids = cops.map(({ x, z, ms, headingRad = 0, wrecked = false }) => {
    const id = world.createEntity();
    world.addComponent(id, PoliceBrainComponent, Object.assign(new PoliceBrainComponent(), CHASING, { wrecked }));
    world.addComponent(id, KinematicBodyComponent, new KinematicBodyComponent({ position: vec3.create(x, 0.65, z), velocity: vec3.create(-Math.sin(headingRad) * ms, 0, -Math.cos(headingRad) * ms), mass: 1400, radius: 1.7, stunTimer: 0, headingRad }));
    world.addComponent(id, SteeringComponent, new SteeringComponent());
    const o = { x, y: 0.65, z, headingRad, speedMs: ms, halfLength: 2.2, halfWidth: 1 };
    state.obstacles.push(o);
    state.obstacleOf.set(id, o);
    return id;
  });
  state.obstacles.push(...traffic);
  Object.assign(state, { step: { cops: ids, player: { position: vec3.create(0, 0.65, -100) } } });
  const steer = world.requireComponent(ids[0], SteeringComponent);
  steer.seek(0, -100, 40, 3);
  const cars = new CarWatch(state, new PoliceDriving(state));
  cars.beginStep();
  cars.keepClear(world, city, ids[0], 0, world.requireComponent(ids[0], PoliceBrainComponent), world.requireComponent(ids[0], KinematicBodyComponent), steer, 1 / 60);
  return { side: world.requireComponent(ids[0], PoliceBrainComponent).carSideM, x: steer.targetX, speed: steer.targetSpeed };
}

describe('chasing cops look ahead for other cars', () => {
  const me: Cop = { x: 0, z: 0, ms: 20 };

  test('round a cop or a wreck that stands on the way, straight on where nobody is', () => {
    expect(watch([me])).toEqual({ side: 0, x: 0, speed: 40 });
    for (const wrecked of [false, true]) {
      const way = watch([me, { x: 0.4, z: -24, ms: 0, headingRad: 1.5, wrecked }]);
      expect(way.side).not.toBe(0);
      expect(Math.sign(way.x)).toBe(Math.sign(way.side));
      expect(way.speed).toBe(40);
    }
    expect(watch([me, { x: 7, z: -24, ms: 0 }]).side).toBe(0);
  });

  test('minds where a car will be, not where it is', () => {
    // From the left, at the crossing by the time the cop is; and one on it now that is gone by then.
    const from = (x: number): TrafficObstacle => ({ x, y: 0.65, z: -22, headingRad: -Math.PI / 2, speedMs: 12, halfLength: 2.2, halfWidth: 1 });
    const meets = watch([me], {}, [], [from(-12)]);
    expect(meets.side !== 0 || meets.speed < 40).toBe(true);
    expect(watch([me], {}, [], [from(3)])).toEqual({ side: 0, x: 0, speed: 40 });
  });

  test('of two cops the one nearer to the player keeps its way', () => {
    const ahead: Cop = { x: 0.3, z: -14, ms: 9 };
    expect(watch([me, ahead]).side).not.toBe(0);
    // The other way round: the one behind sees to it, even where the two meet.
    const crossing: Cop = { x: -12, z: -17, ms: 13, headingRad: -Math.PI / 2 - 0.35 };
    const near: Cop = { x: 0, z: 0, ms: 20 };
    const further: Cop = { ...crossing, z: 3, x: -3, headingRad: -0.3, ms: 22 };
    expect(watch([near, further])).toEqual({ side: 0, x: 0, speed: 40 });
  });

  test('takes the side with room, and brakes where neither has any', () => {
    const block: Cop = { x: 0, z: -24, ms: 0, headingRad: Math.PI / 2 };
    const wall = (x0: number, x1: number): StaticCollider => ({ kind: 'box', min: { x: x0, y: 0, z: -60 }, max: { x: x1, y: 9, z: -2 } });
    expect(watch([me, block], {}, [wall(-9, -3)]).side).toBeGreaterThan(0);
    const shut = watch([me, block], {}, [wall(-9, -3), wall(3, 9)]);
    expect(shut.side).toBe(0);
    expect(shut.speed).toBeLessThan(25);
  });

  test('one that misses them, or with looking switched off, drives as before', () => {
    const block: Cop = { x: 0, z: -24, ms: 0 };
    expect(watch([me, block], { missShare: [1] })).toEqual({ side: 0, x: 0, speed: 40 });
    expect(watch([me, block], { lookSec: 0 })).toEqual({ side: 0, x: 0, speed: 40 });
  });
});

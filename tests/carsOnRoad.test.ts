import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, SteeringComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { CarsOnRoad, PLAYER_CAR, type RoadCar } from '@metro/sim/ecs/driving/carsOnRoad';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';

const STEP = 1 / 60;

/** Where everybody in traffic is, and where they want to go, after some seconds of driving through a city. */
function drive(levelId: string, seconds: number): number[] {
  const sim = new Simulation({ level: getLevel(levelId), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  for (let i = 0; i < seconds * 60; i++) {
    sim.setPlayerInput({ throttle: i % 600 < 400 ? 0.5 : 0, brake: 0, steer: 0, handbrake: false });
    sim.step(STEP);
  }
  return sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent, SteeringComponent).flatMap((id) => {
    const { position, headingRad } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
    const { targetX, targetZ, targetSpeed } = sim.ecs.requireComponent(id, SteeringComponent);
    return [position.x, position.z, headingRad, targetX, targetZ, targetSpeed];
  });
}

describe('the cars on the road', () => {
  test('lists those that drive now, the player first where it is asked for', () => {
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.leaveEvent();
    sim.step(STEP);
    const { ecs, vehicle } = sim;
    const cars = new CarsOnRoad();
    cars.collect(ecs, vehicle);
    expect(cars.all[0]).toMatchObject({ id: PLAYER_CAR, x: vehicle.position.x, z: vehicle.position.z });
    const others = cars.all.slice(1);
    expect(others.length).toBeGreaterThan(5);
    for (const car of others) {
      expect(ecs.requireComponent(car.id, ActiveComponent).active).toBe(true);
      expect(cars.byId.get(car.id)).toBe(car);
    }
    cars.collect(ecs);
    expect(cars.byId.has(PLAYER_CAR)).toBe(false);
    expect(cars.all.length).toBe(others.length);
  });

  test('finds those near a place, and those that could soon be, in the same order', () => {
    const cars = new CarsOnRoad();
    cars.collect(new ECSWorld());
    const car = (id: number, x: number, speedMs: number): RoadCar => ({ id, x, y: 0, z: 0, vx: 0, vz: speedMs, radius: 2, headingRad: 0, speedMs, halfLength: 2.2, halfWidth: 1, parked: false, racing: false });
    cars.all.push(car(4, 45, 0), car(1, 20, 0), car(3, 45, 10), car(2, -40, 0), car(5, 60, 10));
    expect(cars.near(0, 0, 40, 1, []).map((c) => c.id)).toEqual([1, 3, 2]);
  });

  test.each(['midtown', 'chicago'])('a look at those near has traffic in %s drive as a look at all does', (levelId) => {
    const near = drive(levelId, 20);
    const { near: look } = CarsOnRoad.prototype;
    CarsOnRoad.prototype.near = function (this: CarsOnRoad, _x, _z, _reachM, _sec, out) {
      out.length = 0;
      out.push(...this.all);
      return out;
    };
    try {
      expect(near).toEqual(drive(levelId, 20));
    } finally {
      CarsOnRoad.prototype.near = look;
    }
  }, 60_000);
});

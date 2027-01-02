import { expect, test } from 'bun:test';
import { DriveInHead } from '@metro/sim/ecs/driving/driveInHead';
import { SpatialHashGrid } from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import type { VehicleArchetypeId } from '@metro/sim/game/vehicles';
import { driveToward } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
/** Steps of the game for one in the head. */
const EVERY = 6;

test.each(['interceptor_gt', 'police_arrow', 'police_bulwark'] as VehicleArchetypeId[])('%s goes where its driver thinks it will', (vehicleId) => {
  const { vehicle: car } = new Simulation({ level: getLevel('midtown-classic'), catalog: GAME_CONTENT, vehicleId });
  const [grid, props] = [new SpatialHashGrid(36), new PropGrid([])];
  const inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  const step = (x: number, z: number, speed: number): void => {
    driveToward(car, { x, z, speed, next: null, cornerAccel: 13 }, inputs);
    car.step(inputs, grid, props, 900, DT, undefined, undefined, 3);
  };
  const offs: number[] = [];
  for (const ms of [8, 14, 20, 28]) {
    for (const [toX, toZ] of [[2, -18], [-4, -22], [6, -26], [14, -18]]) {
      car.reset(0, 0.6, 0, 0);
      for (let i = 0; i < 400 && car.forwardSpeedMs < ms; i++) step(0, -999, ms + 3);
      const { x: x0, z: z0 } = car.position;
      const head = new DriveInHead();
      head.start(car);
      for (let i = 1; i <= 48 && z0 - car.position.z < -toZ - 2; i++) {
        step(x0 + toX, z0 + toZ, 30);
        if (i % EVERY !== 0) continue;
        head.step(toX, toZ, 30, 13, car.config.topSpeedMs, EVERY * DT);
        offs.push(Math.hypot(head.x - (car.position.x - x0), head.z - (car.position.z - z0)));
      }
    }
  }
  expect(offs.reduce((a, b) => a + b, 0) / offs.length).toBeLessThan(0.6);
  expect(Math.max(...offs)).toBeLessThan(2);
});

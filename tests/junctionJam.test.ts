import { expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

/** The player stands at (x0, z0) for `secs`: the longest any driver near stood, how many came by, and how far the player's car was moved. */
function standAt(city: string, x0: number, z0: number, secs: number): { longest: number; cars: number; moved: number } {
  const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  sim.step(DT);
  sim.settleAtPose(x0, z0, 0, undefined, false);
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  for (let i = 0; i < 30; i++) sim.step(DT);
  const start = { x: sim.vehicle.position.x, z: sim.vehicle.position.z };
  const still = new Map<number, { x: number; z: number; sec: number }>();
  let longest = 0;
  let cars = 0;
  for (let sec = 0; sec < secs; sec++) {
    for (let i = 0; i < 60; i++) sim.step(DT);
    for (const id of sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent, ActiveComponent)) {
      const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
      if (sim.ecs.hasComponent(id, ParkedCarComponent) || !sim.ecs.requireComponent(id, ActiveComponent).active || Math.hypot(x - x0, z - z0) > 60) {
        still.delete(id);
        continue;
      }
      const at = still.get(id);
      if (!at) cars++;
      if (!at || Math.hypot(at.x - x, at.z - z) > 2) still.set(id, { x, z, sec: 0 });
      else longest = Math.max(longest, ++at.sec);
    }
  }
  return { longest, cars, moved: Math.hypot(sim.vehicle.position.x - start.x, sim.vehicle.position.z - start.z) };
}

test('a player who stands half in the lane near a junction does not shut the street: drivers go round in the end', () => {
  // Too near the next stop line to be back in lane before it; the queue reached back over the junction behind.
  const { longest, cars } = standAt('midtown', 132, 127, 150);
  expect(cars).toBeGreaterThan(5);
  expect(longest).toBeLessThan(30);
}, 60_000);

test('a car in the way past a sharp turn holds nobody up for long, and nobody pushes it', () => {
  // Drivers came out of the sharp turn on the wrong side here, and two of them kept each other's way round shut.
  const { longest, cars, moved } = standAt('chicago', 780, 812, 150);
  expect(cars).toBeGreaterThan(1);
  expect(longest).toBeLessThan(50);
  expect(moved).toBeLessThan(0.1);
}, 60_000);

test('nor does a car in the mouth of a junction', () => {
  const { longest, cars, moved } = standAt('chicago', 780, 842, 150);
  expect(cars).toBeGreaterThan(1);
  expect(longest).toBeLessThan(50);
  expect(moved).toBeLessThan(0.1);
}, 60_000);

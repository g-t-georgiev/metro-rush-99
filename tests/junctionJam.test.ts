import { expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

test('a player who stands half in the lane near a junction does not shut the street: drivers go round in the end', () => {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  sim.step(DT);
  // Too near the next stop line to be back in lane before it; the queue reached back over the junction behind.
  sim.settleAtPose(132, 127, 0, undefined, false);
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  const still = new Map<number, { x: number; z: number; sec: number }>();
  let longest = 0;
  let cars = 0;
  for (let sec = 0; sec < 150; sec++) {
    for (let i = 0; i < 60; i++) sim.step(DT);
    for (const id of sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent, ActiveComponent)) {
      const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
      if (sim.ecs.hasComponent(id, ParkedCarComponent) || !sim.ecs.requireComponent(id, ActiveComponent).active || Math.hypot(x - 132, z - 127) > 60) {
        still.delete(id);
        continue;
      }
      const at = still.get(id);
      if (!at) cars++;
      if (!at || Math.hypot(at.x - x, at.z - z) > 2) still.set(id, { x, z, sec: 0 });
      else longest = Math.max(longest, ++at.sec);
    }
  }
  expect(cars).toBeGreaterThan(5);
  expect(longest).toBeLessThan(30);
}, 60_000);

import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { blockedAhead, CarFootprint } from '@metro/sim/game/trafficRules';
import { Simulation } from '@metro/sim/sim/Simulation';

/* Bug report: cars queue for good on a ramp in Chicago while the player is parked near it. */

const DT = 1 / 60;
/** A car heading north (-z) unless turned. */
const car = (x: number, z: number, y = 0.6, headingRad = 0): CarFootprint => ({ x, y, z, headingRad, halfWidth: 0.9, halfLength: 2 });
const self = car(0, 0);

describe('whether a parked car is in the way', () => {
  test('one in the lane is, by how far ahead it is', () => {
    expect(blockedAhead(self, car(0, -8), 14)).toBeCloseTo(8);
    expect(blockedAhead(self, car(1.5, -8), 14)).toBeCloseTo(8);
  });

  test('one behind, or past the look-ahead, is not', () => {
    expect(blockedAhead(self, car(0, 5), 14)).toBeNull();
    expect(blockedAhead(self, car(0, -15), 14)).toBeNull();
  });

  test('one at the side is only when there is no room to pass', () => {
    expect(blockedAhead(self, car(3, -8), 14)).toBeNull();
    expect(blockedAhead(self, car(-3, -8), 14)).toBeNull();
    // Turned across the road it reaches further into the lane.
    expect(blockedAhead(self, car(3, -8, 0.6, Math.PI / 2), 14)).toBeCloseTo(8);
  });

  test('one under or over the road is not, one further up a ramp is', () => {
    expect(blockedAhead(car(0, 0, 2.9), car(0, -6, 0.6), 14)).toBeNull();
    expect(blockedAhead(self, car(0, -6, 3), 14)).toBeNull();
    expect(blockedAhead(self, car(0, -12, 0.6 + 12 * 0.12), 14)).toBeCloseTo(12);
  });
});

describe('traffic past the parked player', () => {
  test('keeps moving over a ramp the player is parked under', () => {
    const s = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    s.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    s.settleAtPose(-438, 915, 0, 0);
    expect(s.vehicle.position.y).toBeLessThan(1);
    const cars = s.ecs.query(TrafficBrainComponent, KinematicBodyComponent, ActiveComponent);
    const still = new Map<number, number>();
    let passed = 0;
    let longest = 0;
    for (let i = 0; i < 60 * 45; i++) {
      s.step(DT);
      for (const id of cars) {
        const { position: p, velocity: v } = s.ecs.requireComponent(id, KinematicBodyComponent).body;
        const near = s.ecs.requireComponent(id, ActiveComponent).active && Math.hypot(p.x + 438, p.z - 915) < 40;
        if (near && Math.hypot(p.x + 438, p.z - 915) < 4) passed++;
        const t = near && Math.hypot(v.x, v.z) < 1 ? (still.get(id) ?? 0) + DT : 0;
        still.set(id, t);
        longest = Math.max(longest, t);
      }
    }
    expect(passed).toBeGreaterThan(0);
    expect(longest).toBeLessThan(10);
  }, 60_000);
});

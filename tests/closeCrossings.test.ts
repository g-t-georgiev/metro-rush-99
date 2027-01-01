import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, PoliceBrainComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

/** How long a car stood on the road between the two crossings at most, s, and how many came by. The player stands well off the street. */
function standing(cityId: string, playerX: number, playerZ: number, a: { x: number; z: number }, b: { x: number; z: number }, seconds: number) {
  const sim = new Simulation({ level: getLevel(cityId), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.leaveEvent();
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const at = new Map<number, { x: number; z: number; sec: number }>();
  let longest = 0;
  const passed = new Set<number>();
  for (let i = 0; i < seconds / DT; i++) {
    sim.holdAt({ x: playerX, y: 0.65, z: playerZ, yawRad: 0 });
    sim.step(DT);
    if (i % 30) continue;
    for (const id of sim.ecs.query(RouteFollowerComponent, KinematicBodyComponent, ActiveComponent)) {
      // Traffic and police on patrol: they mind the lights.
      if (!sim.ecs.hasComponent(id, TrafficBrainComponent) && !sim.ecs.hasComponent(id, PoliceBrainComponent)) continue;
      const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
      const along = ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / len;
      const beside = Math.abs((x - a.x) * (b.z - a.z) - (z - a.z) * (b.x - a.x)) / len;
      if (!sim.ecs.requireComponent(id, ActiveComponent).active || sim.ecs.hasComponent(id, ParkedCarComponent) || along < 0 || along > len || beside > 9) {
        at.delete(id);
        continue;
      }
      passed.add(id);
      const was = at.get(id);
      if (was && Math.hypot(was.x - x, was.z - z) < 1) longest = Math.max(longest, (was.sec += 0.5));
      else at.set(id, { x, z, sec: 0 });
    }
  }
  return { longest, passed: passed.size };
}

describe('nobody waits on the road between two crossings that are one', () => {
  test('nobody waits on the road between two in Midtown', () => {
    const { nodes } = bakeLevel(getLevel('midtown'), GAME_CONTENT).roadGraph;
    const near = (x: number, z: number) => nodes.find((n) => Math.hypot(n.x - x, n.z - z) < 2)!;
    const { longest, passed } = standing('midtown', -359, -1602, near(-353, -1618), near(-365, -1635), 240);
    expect(passed).toBeGreaterThan(2);
    expect(longest).toBeLessThan(3);
  }, 60_000);

  test('nor in the group of three slanted Midtown crossings', () => {
    const { nodes } = bakeLevel(getLevel('midtown'), GAME_CONTENT).roadGraph;
    const near = (x: number, z: number) => nodes.find((n) => Math.hypot(n.x - x, n.z - z) < 1)!;
    // Few come this way: seen from one place it may be none.
    const seen = [[1625, -478], [1595, -463]].map(([x, z]) => standing('midtown', x, z, near(1570.6, -495.9), near(1536.2, -530.2), 240));
    expect(seen[0].passed + seen[1].passed).toBeGreaterThan(0);
    for (const { longest } of seen) expect(longest).toBeLessThan(3);
  }, 120_000);

  test('nor between the two in Chicago', () => {
    const { nodes } = bakeLevel(getLevel('chicago'), GAME_CONTENT).roadGraph;
    const near = (x: number, z: number) => nodes.find((n) => Math.hypot(n.x - x, n.z - z) < 2)!;
    const { longest, passed } = standing('chicago', 802, 771, near(777, 794), near(776, 748), 220);
    expect(passed).toBeGreaterThan(2);
    expect(longest).toBeLessThan(3);
  }, 60_000);
});

import { describe, expect, test } from 'bun:test';
import { PedestrianBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

describe('people catching up with their line', () => {
  test('walk back at their own pace, not in fast-forward', () => {
    const sim = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    sim.step(DT);
    const crowd = sim.ecs
      .query(PedestrianBrainComponent)
      .map((id) => sim.ecs.requireComponent(id, PedestrianBrainComponent))
      .filter((p) => p.pauseMaxSec > 0);
    expect(crowd.length).toBeGreaterThan(0);
    for (const p of crowd) {
      p.pauseSec = 0;
      p.position.x += 1.9;
    }
    let fastest = 0;
    for (let i = 0; i < 60; i++) {
      const before = crowd.map((p) => ({ x: p.position.x, z: p.position.z }));
      sim.step(DT);
      crowd.forEach((p, k) => {
        if (p.diveTimer > 0 || p.touchingWall) return;
        fastest = Math.max(fastest, Math.hypot(p.position.x - before[k].x, p.position.z - before[k].z) / DT);
      });
    }
    // They stroll at 0.6 m/s and used to come back at 1.9 to 2.2.
    expect(fastest).toBeGreaterThan(0.3);
    expect(fastest).toBeLessThan(1.3);
  }, 30_000);
});

describe('the ramp at Midtown (1245, -1060)', () => {
  test('has no rail in its lanes: the freeway beside it joins the same junction', () => {
    const bake = bakeLevel(getLevel('midtown'), GAME_CONTENT);
    const inLane = bake.baseColliders.filter((c) => {
      if (c.kind !== 'box' || !c.barrier) return false;
      const x = (c.min.x + c.max.x) / 2;
      const z = (c.min.z + c.max.z) / 2;
      const [ux, uz] = [0.803, 0.596]; // the ramp, from (1243, -1058.4) to its junction
      const along = (x - 1243) * ux + (z + 1058.4) * uz;
      const aside = Math.abs((x - 1243) * uz - (z + 1058.4) * ux);
      return along > -2 && along < 12 && aside < 5.5;
    });
    expect(inLane).toEqual([]);
  });
});

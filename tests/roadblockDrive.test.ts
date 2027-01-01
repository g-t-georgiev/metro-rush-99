import { describe, expect, test } from 'bun:test';
import { createRng, heatLevels } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { AgentImpactEvent } from '@metro/sim/ecs/events';
import { raycastWorld } from '@metro/sim/engine/physics';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING, policeTuningFor, roadblockAt } from '@metro/sim/game/content/policeTuning';
import type { RoadblockSite } from '@metro/sim/game/policeTactics';
import { roadblockSlots } from '@metro/sim/game/roadblockShape';
import { driveToward } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';

/** Drives the real car at a real roadblock on a real street, straight at the way through or a little off it. */
function range() {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.traffic.density = 0;
  sim.roamers.enabled = false;
  sim.police.enabled = false;
  const { ecs, city, vehicle } = sim;
  const { nodes, edges = [] } = city.roadGraph;
  const cops = ecs.query(PoliceBrainComponent, KinematicBodyComponent);
  // A level street wide enough for two or more cars, with nothing solid on it for 60 m either way.
  const site = edges
    .map((e): RoadblockSite | null => {
      const [a, b] = [nodes[e.a], nodes[e.b]];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const halfWidth = e.halfWidth ?? 0;
      if (len < 80 || halfWidth < 6 || halfWidth > 7 || Math.max(Math.abs(a.y ?? 0), Math.abs(b.y ?? 0)) > 0.1) return null;
      const s = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, dirX: (b.x - a.x) / len, dirZ: (b.z - a.z) / len, halfWidth };
      const clear = [-1, 0, 1].every((k) => {
        const from = { x: s.x - s.dirX * 60 - s.dirZ * k * halfWidth, y: 0.8, z: s.z - s.dirZ * 60 + s.dirX * k * halfWidth };
        return !raycastWorld(from, { x: s.dirX, y: 0, z: s.dirZ }, 120, city.spatialGrid.queryRadius(s.x, s.z, 80, []));
      });
      return clear ? s : null;
    })
    .find((s) => s !== null)!;
  const first = ecs.requireComponent(cops[0], KinematicBodyComponent).body;
  const size = { lengthM: 2 * first.halfLength!, widthM: 2 * first.halfWidth! };
  const at = (along: number, across: number) => ({ x: site.x + site.dirX * along - site.dirZ * across, z: site.z + site.dirZ * along + site.dirX * across });
  const input = { throttle: 0, brake: 0, steer: 0, handbrake: false };

  /** How often it touches a car; null where the way is not between two cars. */
  return (tier: string, seed: number, speedMs: number, offM: number, heat = 2): number | null => {
    const slots = roadblockSlots(site, size, 2 * vehicle.config.halfWidth, roadblockAt(policeTuningFor(tier), heat), createRng(seed))!;
    const spans = slots
      .map((s) => {
        const across = (x: number, z: number) => -x * site.dirZ + z * site.dirX;
        const mid = across(s.x - site.x, s.z - site.z);
        const [fx, fz] = [-Math.sin(s.headingRad), -Math.cos(s.headingRad)];
        const half = (Math.abs(across(fx, fz)) * size.lengthM + Math.abs(across(-fz, fx)) * size.widthM) / 2;
        return [mid - half, mid + half];
      })
      .sort((a, b) => a[0] - b[0]);
    const ways = spans.slice(1).map((s, i) => ({ mid: (spans[i][1] + s[0]) / 2, wide: s[0] - spans[i][1] }));
    const way = ways.sort((a, b) => b.wide - a.wide)[0];
    if (!way || way.wide < 2 * vehicle.config.halfWidth) return null;

    cops.forEach((id, i) => {
      const { body } = ecs.requireComponent(id, KinematicBodyComponent);
      const slot = slots[i] ?? { x: site.x + 900, z: site.z + 900 + i * 10, headingRad: 0 };
      Object.assign(body.position, { x: slot.x, y: 0.65, z: slot.z });
      Object.assign(body.velocity, { x: 0, y: 0, z: 0 });
      body.headingRad = slot.headingRad;
      body.stunTimer = 0;
      ecs.requireComponent(id, ActiveComponent).active = i < slots.length;
      ecs.requireComponent(id, SteeringComponent).stop();
    });
    const line = way.mid + offM;
    const start = at(-35, line);
    vehicle.reset(start.x, 0.6, start.z, Math.atan2(-site.dirX, -site.dirZ));
    vehicle.repairAll();
    vehicle.velocity.x = site.dirX * speedMs;
    vehicle.velocity.z = site.dirZ * speedMs;
    let touches = 0;
    for (let t = 0; t < 12; t += 1 / 60) {
      const along = (vehicle.position.x - site.x) * site.dirX + (vehicle.position.z - site.z) * site.dirZ;
      if (along > 8) break;
      driveToward(vehicle, { ...at(along + 15, line), speed: speedMs, next: null, cornerAccel: 9 }, input);
      sim.setPlayerInput(input);
      sim.step(1 / 60);
      touches += ecs.events.read(AgentImpactEvent).length;
    }
    return touches;
  };
}

describe('driving through a roadblock', () => {
  const run = range();
  const runs = (tier: string, speedMs: number, offM: number, heat = 2) =>
    Array.from({ length: 12 }, (_, seed) => run(tier, seed, speedMs, seed % 2 ? offM : -offM, heat)).filter((h) => h !== null);

  test('slow and lined up, a car gets through untouched at every difficulty and heat', () => {
    for (const tier of Object.keys(POLICE_TUNING.tiers)) {
      for (let heat = POLICE_TUNING.roadblock.minHeat; heat <= heatLevels(POLICE_TUNING); heat++) {
        const hits = runs(tier, 8, 0, heat);
        expect(hits.length).toBeGreaterThan(3);
        expect(hits).toEqual(hits.map(() => 0));
      }
    }
  }, 60_000);

  test('at chase speed 35 cm off the line mostly clips a car on the hardest, never on the easiest', () => {
    const [easy, hard] = [runs('easy', 30, 0.35), runs('hard', 30, 0.35)];
    expect(easy).toEqual(easy.map(() => 0));
    expect(easy.length).toBeGreaterThan(3);
    expect(hard.length).toBe(12);
    // The odd one drifts back to the middle on the way.
    expect(hard.filter((touches) => touches > 0).length).toBeGreaterThanOrEqual(9);
  }, 30_000);
});

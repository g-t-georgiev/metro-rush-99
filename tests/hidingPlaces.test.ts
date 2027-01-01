import { describe, expect, test } from 'bun:test';
import { DIFFICULTY_TIERS } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { type SurfaceType, SpatialHashGrid, type StaticBoxCollider } from '@metro/sim/engine/physics';
import type { CitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { policeTuningFor } from '@metro/sim/game/content/policeTuning';
import { findWaysIn, isHidingPlace, wayInto } from '@metro/sim/game/hidingPlaces';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const RULES = policeTuningFor('normal').hunt.deadEnd;

/** A street along x (|z| < 6) and north of it an alley 8 m wide that turns left at its end. */
function alley(): CitySim {
  const spatialGrid = new SpatialHashGrid(20);
  const box = (minX: number, minZ: number, maxX: number, maxZ: number): StaticBoxCollider => ({ kind: 'box', min: { x: minX, y: 0, z: minZ }, max: { x: maxX, y: 20, z: maxZ } });
  for (const b of [box(4, -60, 40, -8), box(-40, -32, -4, -8), box(-40, -60, 4, -40), box(-40, -40, -30, -32)]) spatialGrid.insert(b);
  const getSurfaceAt = (_x: number, z: number): SurfaceType => (Math.abs(z) < 6 ? 'asphalt' : 'sidewalk');
  return { spatialGrid, getSurfaceAt } as unknown as CitySim;
}

/** All of a search in one go. */
const runAll = <T>(search: Generator<unknown, T>): T => {
  for (;;) {
    const { done, value } = search.next();
    if (done) return value;
  }
};
const waysNear = (city: CitySim, at: { x: number; z: number }, reachM: number) => [...findWaysIn(city, at, reachM, RULES)].filter((way) => way !== null);

describe('hiding places', () => {
  test('the end of an alley is one; the street, the pavement and the inside of a house are not', () => {
    const city = alley();
    expect(isHidingPlace(city, -20, -36, RULES)).toBe(true);
    expect(isHidingPlace(city, 0, 0, RULES)).toBe(false);
    expect(isHidingPlace(city, 60, -14, RULES)).toBe(false);
    expect(isHidingPlace(city, 20, -30, RULES)).toBe(false);
    const found = waysNear(city, { x: 0, z: -30 }, 40).map((way) => way.at(-1)!);
    expect(found.length).toBeGreaterThan(0);
    for (const p of found) expect(isHidingPlace(city, p.x, p.z, RULES)).toBe(true);
  });

  test('the way in leads from the street round the corner', () => {
    const way = runAll(wayInto(alley(), { x: -20, z: -36 }))!;
    expect(way.length).toBeGreaterThan(2);
    expect(Math.abs(way[0].z)).toBeLessThan(6);
    expect(way.at(-1)).toEqual({ x: -20, z: -36 });
    expect(runAll(wayInto(alley(), { x: 20, z: -30 }))).toBeNull();
  });

  test.each(['midtown', 'chicago'])('%s has some near its hiding job that a car gets into', (id) => {
    const level = getLevel(id)!;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { spawn } = sim.startMission(level.missions.find((m) => m.kind === 'hide')!.id);
    const ways = waysNear(sim.city, spawn, 450);
    expect(ways.length).toBeGreaterThan(10);
    for (const way of ways) expect(sim.city.getSurfaceAt(way[0].x, way[0].z, 1)).toBe('asphalt');
  });
});

describe('police who hunt', () => {
  const hunt = (tier: (typeof DIFFICULTY_TIERS)[number], afterSec = 0) => {
    const level = getLevel('midtown')!;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.setDifficulty(tier);
    sim.roamers.enabled = sim.traffic.enabled = false;
    for (let t = 0; t < afterSec; t += DT) sim.step(DT);
    const from = sim.elapsedTime;
    sim.startMission(level.missions.find((m) => m.kind === 'hide')!.id);
    const cops = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent).map((id) => ({
      brain: sim.ecs.requireComponent(id, PoliceBrainComponent),
      body: sim.ecs.requireComponent(id, KinematicBodyComponent).body,
      active: sim.ecs.requireComponent(id, ActiveComponent),
    }));
    const steps = (sec: number, each?: () => void) => {
      for (let t = 0; t < sec; t += DT) {
        // Nobody sees the player, so that the search goes on.
        for (const c of cops) c.brain.lookSec = Infinity;
        sim.setPlayerInput({ throttle: sim.elapsedTime - from < 0.1 ? 1 : 0, brake: 0, steer: 0, handbrake: sim.elapsedTime - from > 0.2 });
        sim.step(DT);
        each?.();
      }
    };
    const away = (c: (typeof cops)[number]) => Math.hypot(c.body.position.x - sim.vehicle.position.x, c.body.position.z - sim.vehicle.position.z);
    return { cops, steps, away };
  };

  test('are near when it begins, the nearer the harder', () => {
    const furthest: number[] = [];
    for (const tier of DIFFICULTY_TIERS) {
      const tuning = policeTuningFor(tier).hunt;
      furthest.push(tuning.startM[1]);
      const { cops, steps, away } = hunt(tier);
      steps(tuning.headStartSec);
      // They drive on for the last seconds before it begins.
      const near = cops.filter((c) => c.active.active && away(c) < tuning.startM[1] + tuning.bringSec * tuning.speedMs);
      expect(near.length).toBeGreaterThanOrEqual(tuning.cars);
    }
    expect(furthest[0]).toBeGreaterThan(furthest[1]);
    expect(furthest[1]).toBeGreaterThan(furthest[2]);
  }, 30_000);

  describe('look into dead ends, and come out again', () => {
    const { headStartSec, deadEnd } = policeTuningFor('hard').hunt;
    // Where the cops happen to be decides how soon they come by a dead end, so and it takes a few hunts to tell.
    const starts = [0, 1, 2, 3, 4, 5, 6, 7];
    const looks: number[] = [];

    for (const afterSec of starts) {
      test(`in a hunt after ${afterSec} s`, () => {
        const { cops, steps } = hunt('hard', afterSec);
        const looking = new Map<object, number>();
        let count = 0;
        let longest = 0;
        steps(headStartSec + 60, () => {
          for (const { brain } of cops) {
            if (brain.lookIn.length === 0) {
              looking.delete(brain);
              continue;
            }
            if (!looking.has(brain)) count++;
            looking.set(brain, (looking.get(brain) ?? 0) + DT);
            longest = Math.max(longest, looking.get(brain)!);
          }
        });
        looks.push(count);
        expect(longest).toBeLessThan(deadEnd.mostSec * 2);
      }, 30_000);
    }

    test('often enough over all of them', () => {
      expect(looks).toHaveLength(starts.length);
      expect(looks.reduce((sum, n) => sum + n, 0) / starts.length).toBeGreaterThan(5);
    });
  });
});

import { describe, expect, test } from 'bun:test';
import { levelWarnings } from '../src/editor/levelWarnings';
import { boxLocalPoint } from '@metro/sim/engine/physics';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel, listLevels, timeTrialTrack } from '@metro/sim/game/content/levels';
import { resolvePopulation } from '@metro/sim/game/content/population';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { planRoadRoute } from '@metro/sim/game/roadRoute';
import { Simulation } from '@metro/sim/sim/Simulation';

/*
 * The second city: the Chicago Loop, imported from OpenStreetMap, with the
 * missions, ramps, walkers and crowds laid on by scripts/levels/chicagoDesign.ts.
 */
const level = getLevel('chicago');
const bake = bakeLevel(level, GAME_CONTENT);
const city = createCitySim(bake);
const missions = missionsFromLevel(level);
const buildings = bake.baseColliders.filter((c) => c.kind === 'box' && c.max.y > 3);
const insideBuilding = (x: number, z: number) =>
  buildings.some((c) => {
    if (c.kind !== 'box') return false;
    const p = c.turn ? boxLocalPoint(c.turn, x, z, { x: 0, z: 0 }) : { x, z };
    return p.x > c.min.x && p.x < c.max.x && p.z > c.min.z && p.z < c.max.z;
  });

describe('Chicago from real map data', () => {
  test('is in the level select, credits OpenStreetMap and starts its own records', () => {
    expect(listLevels().map((l) => l.id)).toContain('chicago');
    expect(level.attribution).toContain('OpenStreetMap contributors');
    expect(level.roads.paths!.length).toBeGreaterThan(300);
    expect(level.entities.some((e) => e.kind === 'water')).toBe(true);
    // The larger map of revision 2, its ramps levelled in revision 3, its faults repaired in 4 and its ramps kept level where they meet in 5: times set on the old ones don't compare.
    expect(timeTrialTrack(level)).toBe('chicago.r6');
  });

  test('has every mission kind, with ids of its own', () => {
    const kinds = new Set(missions.map((m) => m.kind));
    for (const k of ['blitz', 'checkpoint', 'circuit', 'rampage', 'cruise', 'delivery', 'escape', 'stunt', 'tail'] as const) expect(kinds).toContain(k);
    const midtownIds = new Set(missionsFromLevel(getLevel('midtown')).map((m) => m.id));
    for (const m of missions) expect(midtownIds.has(m.id)).toBe(false);
  });

  test('every start and checkpoint is on the street, clear of buildings, facing along it', () => {
    for (const m of missions.flatMap((all) => all.stages ?? [all])) {
      expect([m.id, city.getSurfaceAt(m.spawn.x, m.spawn.z)]).toEqual([m.id, 'asphalt']);
      expect(insideBuilding(m.spawn.x, m.spawn.z)).toBe(false);
      const fx = -Math.sin(m.spawn.yawRad);
      const fz = -Math.cos(m.spawn.yawRad);
      expect([m.id, city.getSurfaceAt(m.spawn.x + fx * 15, m.spawn.z + fz * 15)]).toEqual([m.id, 'asphalt']);
      for (const cp of m.checkpoints) {
        if (m.kind === 'rampage') continue; // the prop pile stands on a plaza
        expect([m.id, cp.label, city.getSurfaceAt(cp.x, cp.z)]).toEqual([m.id, cp.label, 'asphalt']);
      }
    }
  });

  test('every leg can be driven on the roads', () => {
    for (const m of missions) {
      const stops = [m.spawn, ...m.checkpoints];
      for (let i = 1; i < stops.length; i++) {
        expect([m.id, i, planRoadRoute(bake.roadGraph, stops[i - 1].x, stops[i - 1].z, stops[i].x, stops[i].z).length > 0]).toEqual([m.id, i, true]);
      }
    }
  });

  test('props and walker paths are outside every building, and crowds gather', () => {
    for (const p of bake.props) expect(insideBuilding(p.x, p.z)).toBe(false);
    const paths = level.population.pedestrians!.paths;
    expect(paths.length).toBeGreaterThan(20);
    for (const [ax, az, bx, bz] of paths) for (let t = 0; t <= 1; t += 0.1) expect(insideBuilding(ax + (bx - ax) * t, az + (bz - az) * t)).toBe(false);
    const pop = resolvePopulation(level, GAME_CONTENT);
    expect(pop.crowd.length).toBeGreaterThan(20);
    // Three race here; two more only join when the player asks for more opponents, so no race may be for their class.
    expect(pop.rivals.filter((r) => !r.carClass).map((r) => r.name)).toEqual(['Viper Blue', 'Solaris Gold', 'Volt Green']);
    const guests = pop.rivals.filter((r) => r.carClass);
    expect(guests).toHaveLength(2);
    expect(level.missions.some((m) => guests.some((r) => r.carClass === m.carClass))).toBe(false);
  }, 30_000);

  test('the editor finds nothing wrong with it', async () => {
    const doc = JSON.parse(await Bun.file(new URL('../content/levels/chicago/level.json', import.meta.url)).text());
    expect(levelWarnings(doc, GAME_CONTENT, bake).map((w) => w.message)).toEqual([]);
  });

  test('the Grant Park run-up launches the car off a ramp', () => {
    const s = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    s.startMission('chicago-stunt-grant-park');
    s.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false });
    let air = 0;
    let longest = 0;
    for (let i = 0; i < 60 * 6; i++) {
      s.step(1 / 60);
      air = s.vehicle.groundedCount === 0 ? air + 1 / 60 : 0;
      longest = Math.max(longest, air);
    }
    expect(longest).toBeGreaterThan(0.6);
  }, 30_000);
});

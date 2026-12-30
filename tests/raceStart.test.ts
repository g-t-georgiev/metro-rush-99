import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import type { StaticCollider } from '@metro/sim/engine/physics';
import { runSteps } from '@metro/sim/engine/steps';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { Simulation } from '@metro/sim/sim/Simulation';

const lineNow = (sim: Simulation) => sim.rivals.lines.of(sim.city, sim.missions.getCurrentMission());

for (const id of ['midtown', 'chicago']) {
  describe(`race starts in ${id}`, () => {
    const level = getLevel(id);
    const bake = bakeLevel(level, GAME_CONTENT);
    const ready = new Simulation({ level, catalog: GAME_CONTENT, bake, vehicleId: 'kestrel_gt' });
    const plain = new Simulation({ level, catalog: GAME_CONTENT, bake, vehicleId: 'kestrel_gt' });

    test('the lines worked out while loading are those a start would work out', () => {
      const steps = ready.prepareRaces();
      let last = 0;
      for (let next = steps.next(); !next.done; next = steps.next()) {
        expect(next.value.part).toBe('races');
        expect(next.value.done).toBeGreaterThanOrEqual(last);
        last = next.value.done;
      }
      expect(last).toBeLessThanOrEqual(1);
      expect(ready.city.circuitActive).toBe(plain.city.circuitActive);

      const races = plain.missions.list().filter((m) => m.hasRivals);
      expect(races.length).toBeGreaterThan(2);
      for (const { id: race } of races) {
        plain.startMission(race);
        ready.startMission(race);
        const line = lineNow(ready);
        expect(line!.ribbon.samples.length).toBeGreaterThan(20);
        expect([race, Bun.deepEquals(line, lineNow(plain))]).toEqual([race, true]);
      }
    }, 30_000);

    test('a race the player has changed gets a line of its own', () => {
      const race = plain.missions.list().find((m) => m.kind === 'circuit' && m.hasRivals) ?? plain.missions.list().find((m) => m.hasRivals)!;
      ready.startMission(race.id);
      const standard = lineNow(ready);
      ready.startMission(race.id, { laps: (race.laps ?? 1) + 1 });
      expect(lineNow(ready)).not.toBe(standard);
      ready.startMission(race.id);
      expect(lineNow(ready)).toBe(standard);
    });

    test('closing and opening the streets leaves the walls as if put up anew, in the same order', () => {
      const city = createCitySim(bake);
      const fresh = createCitySim(bake);
      const rng = createRng(3);
      const spots = [...bake.circuitColliders.slice(0, 40).map((c) => [c.min.x, c.min.z]), ...Array.from({ length: 200 }, () => [rng() * 3000 - 1500, rng() * 3000 - 1500])];
      const same = () => spots.every(([x, z]) => {
        const [a, b]: StaticCollider[][] = [[], []];
        city.spatialGrid.queryRadius(x, z, 30, a);
        fresh.spatialGrid.queryRadius(x, z, 30, b);
        return a.length === b.length && a.every((c, i) => c === b[i]);
      });
      const whole = [...fresh.staticColliders];
      for (const closed of [true, false, true, false]) {
        city.setCircuitMode(closed);
        fresh.spatialGrid.build(closed ? [...whole, ...bake.circuitColliders] : whole);
        expect([closed, same(), city.staticColliders.length]).toEqual([closed, true, whole.length + (closed ? bake.circuitColliders.length : 0)]);
      }
    });
  });
}

test('a city with a drawbridge works its lines out at the start, as the bridge stands then', () => {
  const level = getLevel('midtown-classic');
  const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  expect(sim.city.drawbridge).toBeDefined();
  runSteps(sim.prepareRaces());
  const race = sim.missions.list().find((m) => m.hasRivals)!;
  sim.startMission(race.id);
  expect(lineNow(sim)).not.toBeNull();
});

import { describe, expect, test } from 'bun:test';
import { buildCatalog, ContentFormat } from '@metro/content';
import { ActiveComponent, PoliceBrainComponent, RoamerBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import type { AgentDresser } from '@metro/sim/game/prefabs';
import { isPoliceCar, VEHICLE_CATALOG, type VehicleArchetypeSpec } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';

/** A light bar means a cop: whoever rams a police car has to get a chase for it. */
describe('police cars', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`only cops drive one in ${id}, in free roam and in every mission`, () => {
      const level = GAME_CONTENT.get(ContentFormat.Level, id)!;
      const cars = new Map<number, VehicleArchetypeSpec>();
      const dresser: AgentDresser = { dressVehicle: (_world, eid, _body, look) => void cars.set(eid, look.spec), dressPedestrian: () => {}, dressHelicopter: () => {} };
      const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt', dresser: () => dresser });
      sim.roamers.assetBudget = VEHICLE_CATALOG.length;
      for (const mission of sim.missions.list()) {
        sim.startMission(mission.id);
        sim.step(1 / 60);
        const fakes = [...cars].filter(([eid, spec]) => isPoliceCar(spec) && !sim.ecs.getComponent(eid, PoliceBrainComponent));
        expect(fakes.map(([eid, spec]) => `${mission.id}: ${spec.id} is no cop (${eid})`)).toEqual([]);
      }
      const cops = sim.ecs.query(PoliceBrainComponent);
      expect(cops.length).toBeGreaterThan(0);
      for (const eid of cops) expect(isPoliceCar(cars.get(eid)!)).toBe(true);
      const racers = sim.ecs.query(RoamerBrainComponent, ActiveComponent);
      expect(racers.length).toBeGreaterThan(0);
      for (const eid of racers) expect(cars.has(eid)).toBe(true);
    });
  }

  test('a police car in traffic or among the rivals is a content error', () => {
    const base = CONTENT_FILES.find((f) => f.source.endsWith('vehicles/interceptor_gt.json'))!;
    const data = { ...(base.data as Record<string, unknown>), roles: ['player', 'police', 'traffic'] };
    const { errors } = buildCatalog([...CONTENT_FILES.filter((f) => f !== base), { source: base.source, data }]);
    expect(errors.join('\n')).toContain('a police car cannot be a traffic or rival car too');
  });
});

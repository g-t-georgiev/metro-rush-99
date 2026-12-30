import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { PedestrianAISystem } from '@metro/sim/ecs/aiSystems';
import { PedestrianBrainComponent, PlayerVehicleComponent } from '@metro/sim/ecs/components';
import { RaycastVehicle } from '@metro/sim/engine/physics';
import { EntityFactory } from '@metro/sim/game/prefabs';
import { getLevel } from '@metro/sim/game/content/levels';
import {
  buildCatalog,
  ContentFormat,
  createRng,
  Level,
  pickOne,
  pickWeighted,
  sampleRange,
} from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { DEFAULT_LEVEL_ID, loadDefaultPopulation, populationBuilds, resolvePopulation } from '@metro/sim/game/content/population';
import { findVehicleSpec, VEHICLE_ROSTER } from '@metro/sim/game/vehicles';

const midtown = (): Level => GAME_CONTENT.get(ContentFormat.Level, DEFAULT_LEVEL_ID)!;

describe('seeded random', () => {
  test('the same seed gives the same sequence, a different seed a different one', () => {
    const a = createRng(7);
    const b = createRng(7);
    const c = createRng(8);
    const seqA = Array.from({ length: 5 }, a);
    expect(Array.from({ length: 5 }, b)).toEqual(seqA);
    expect(Array.from({ length: 5 }, c)).not.toEqual(seqA);
    for (const v of seqA) expect(v >= 0 && v < 1).toBe(true);
  });

  test('ranges, weights and single values', () => {
    const rng = createRng(1);
    expect(sampleRange(rng, 3)).toBe(3);
    for (let i = 0; i < 50; i++) {
      const v = sampleRange(rng, [2, 4]);
      expect(v >= 2 && v <= 4).toBe(true);
    }
    expect(pickOne(rng, '#fff')).toBe('#fff');

    const counts = { a: 0, b: 0 };
    for (let i = 0; i < 4000; i++) counts[pickWeighted(rng, [{ id: 'a' as const, weight: 3 }, { id: 'b' as const, weight: 1 }]).id]++;
    expect(counts.a / counts.b).toBeGreaterThan(2.5);
    expect(counts.a / counts.b).toBeLessThan(3.5);
  });
});

describe('level population', () => {
  test('Midtown fills the city from its level file', () => {
    const pop = loadDefaultPopulation(GAME_CONTENT);
    const level = midtown();
    expect(pop.traffic).toHaveLength(level.population.traffic!.count);
    expect(pop.police).toHaveLength(level.population.police!.count);
    expect(pop.rivals.filter((r) => r.carClass === null).map((r) => r.name)).toEqual(['Viper Blue', 'Solaris Gold', 'Volt Green']);
    for (const r of pop.rivals) if (r.carClass) expect(r.spec.carClass).toBe(r.carClass);
    expect(pop.walkers).toHaveLength(level.population.pedestrians!.count);
    expect(pop.crossers).toHaveLength(level.population.pedestrians!.crossers);
    for (const t of pop.traffic) expect(t.spec.roles).toContain('traffic');
    for (const w of pop.walkers) {
      expect(w.shirt).toMatch(/^#[0-9a-f]{6}$/);
      // From the slowest elder to the fastest jogger.
      expect(w.speedMs >= 0.8 && w.speedMs <= 3.4).toBe(true);
      expect(w.heightScale).toBeGreaterThan(0.85);
      expect(w.heightScale).toBeLessThan(1.1);
    }
  });

  test('the same level resolves the same way every time', () => {
    expect(resolvePopulation(midtown(), GAME_CONTENT)).toEqual(resolvePopulation(midtown(), GAME_CONTENT));
    const reseeded = resolvePopulation({ ...midtown(), seed: 42 }, GAME_CONTENT);
    expect(reseeded.traffic.map((t) => t.spec.id)).not.toEqual(
      resolvePopulation(midtown(), GAME_CONTENT).traffic.map((t) => t.spec.id),
    );
  });

  test('AI-only variants stay out of the garage but keep their parent car', () => {
    expect(VEHICLE_ROSTER.some((v) => v.id.startsWith('traffic_') || v.id.startsWith('rival_'))).toBe(false);
    const bus = findVehicleSpec('traffic_bus_green')!;
    const parent = findVehicleSpec('metro_bus')!;
    expect(bus.bodyStyle).toBe('bus');
    expect(bus.halfLength).toBe(parent.halfLength);
    expect(bus.primaryColor).not.toEqual(parent.primaryColor);
    expect(bus.cruiseSpeedMs).toBe(12);
  });
});

describe('catalog references', () => {
  const withLevel = (population: Record<string, unknown>) => {
    const base = CONTENT_FILES.find((f) => f.source.endsWith('levels/midtown/level.json'))!;
    const keep = (base.data as { population: { rivals: unknown } }).population.rivals;
    const data = { ...(base.data as Record<string, unknown>), population: { rivals: keep, ...population } };
    return buildCatalog([...CONTENT_FILES.filter((f) => f !== base), { source: base.source, data }]).errors;
  };

  test('the bundled content has no broken references', () => {
    expect(buildCatalog(CONTENT_FILES).errors).toEqual([]);
  });

  test('a missing prefab or a car in the wrong role is reported with its path', () => {
    const errors = withLevel({
      traffic: { count: 2, pool: [{ prefab: 'no_such_car' }] },
      police: { count: 1, prefab: 'buggy98' },
      pedestrians: { count: 1, pool: [{ prefab: 'ghost' }] },
    });
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('population.traffic.pool[0].prefab: no vehicle "no_such_car"');
    expect(errors[1]).toContain('vehicle "buggy98" lacks the "police" role');
    expect(errors[2]).toContain('no pedestrian "ghost"');
  });
});

describe('pedestrian variety', () => {
  test('Midtown walkers come in several builds, heights and outfits', () => {
    const pop = loadDefaultPopulation(GAME_CONTENT);
    const all = [...pop.walkers, ...pop.crossers];
    expect(new Set(all.map((p) => p.build)).size).toBe(3);
    expect(new Set(all.map((p) => p.heightScale)).size).toBeGreaterThan(10);
    expect(new Set(all.map((p) => p.skin)).size).toBeGreaterThan(2);
    const looks = [...all, ...pop.crowd];
    expect(new Set(looks.map((p) => `${p.build} ${p.shirt} ${p.pants} ${p.skin}`)).size).toBeGreaterThan(10);
    for (const p of looks) for (const color of [p.shirt, p.pants, p.skin]) expect(color).toMatch(/^#[0-9a-f]{6}$/i);
    expect([...populationBuilds(pop)].sort()).toEqual(['average', 'broad', 'slim']);
  });
});

describe('crowds at landmarks', () => {
  test('Midtown gathers people round its plazas and Park Square, facing the middle', () => {
    const pop = loadDefaultPopulation(GAME_CONTENT);
    const crowds = getLevel('midtown').population.pedestrians!.crowds;
    expect(crowds.length).toBeGreaterThanOrEqual(4);
    expect(pop.crowd).toHaveLength(crowds.reduce((n, c) => n + c.count, 0));
    for (const p of pop.crowd) {
      const c = crowds.find((k) => k.at[0] === p.facing.x && k.at[1] === p.facing.z)!;
      expect(Math.hypot(p.at.x - c.at[0], p.at.z - c.at[1])).toBeLessThanOrEqual(c.radius + 0.01);
    }
  });

  test('a crowd member stands a while, facing the middle, then shuffles a step', () => {
    const ecs = new ECSWorld();
    const pop = loadDefaultPopulation(GAME_CONTENT);
    new EntityFactory(ecs, null, { ...pop, walkers: [], crossers: [], crowd: pop.crowd.slice(0, 1) }).spawnAll({ nodes: [] } as never);
    const [id] = ecs.query(PedestrianBrainComponent);
    const ped = ecs.requireComponent(id, PedestrianBrainComponent);
    const start = { ...ped.position };
    expect(ped.pauseSec).toBeGreaterThan(0);
    const sys = new PedestrianAISystem();
    const player = ecs.createEntity();
    ecs.addComponent(player, PlayerVehicleComponent, new PlayerVehicleComponent(new RaycastVehicle(1000, 0.6, 1000, 0)));
    let moved = false;
    let stood = 0;
    for (let i = 0; i < 60 * 20; i++) {
      sys.update(ecs, { dt: 1 / 60, alpha: 1, elapsedTime: i / 60 });
      if (Math.hypot(ped.position.x - start.x, ped.position.z - start.z) > 0.5) moved = true;
      if (ped.pauseSec > 0) stood++;
    }
    expect(moved).toBe(true);
    expect(stood / (60 * 20)).toBeGreaterThan(0.4);
    // Standing, they face the crowd's middle.
    const f = ped.facing!;
    const want = Math.atan2(-(f.x - ped.position.x), -(f.z - ped.position.z));
    if (ped.pauseSec > 0.5) expect(Math.abs(Math.atan2(Math.sin(want - ped.headingRad), Math.cos(want - ped.headingRad)))).toBeLessThan(0.3);
  });
});

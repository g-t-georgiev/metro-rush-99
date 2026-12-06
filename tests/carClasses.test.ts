import { describe, expect, test } from 'bun:test';
import { buildCatalog, CAR_CLASSES } from '@metro/content';
import { ActiveComponent, RivalBrainComponent } from '@metro/sim/ecs/components';
import { RaycastVehicle } from '@metro/sim/engine/physics';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { getLevel } from '@metro/sim/game/content/levels';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { CITY_MISSIONS, missionsFromLevel } from '@metro/sim/game/missions';
import { replayRun } from '@metro/sim/sim/ghostReplay';
import { findVehicleSpec, getVehicleArchetype, rosterOfClass, vehicleFitsClass } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RaceRoom } from '../apps/server/src/race/RaceRoom';
import { contentRaceTrack } from '../apps/server/src/race/raceTrack';

const DT = 1 / 60;
const classRaces = CITY_MISSIONS.filter((m) => m.carClass);

describe('car classes', () => {
  test('every class has a race in Midtown, with rivals of that class', () => {
    expect(new Set(classRaces.map((m) => m.carClass))).toEqual(new Set(CAR_CLASSES));
    const rivals = getLevel('midtown').population.rivals ?? [];
    for (const c of CAR_CLASSES) {
      const ofClass = rivals.filter((r) => r.class === c);
      expect(ofClass.length).toBe(3);
      for (const r of ofClass) expect(findVehicleSpec(r.prefab)?.carClass).toBe(c);
    }
  });

  test('a car fits an open race and only its own class race', () => {
    expect(vehicleFitsClass('kestrel_gt', undefined)).toBe(true);
    expect(vehicleFitsClass('kestrel_gt', 'sport')).toBe(true);
    expect(vehicleFitsClass('kestrel_gt', 'heavy')).toBe(false);
    expect(vehicleFitsClass('parcel_van', 'heavy')).toBe(true);
    expect(vehicleFitsClass('no_such_car', 'heavy')).toBe(false);
    expect(rosterOfClass('compact').map((v) => v.id)).toEqual(['pip_600', 'buggy98', 'lumen_estate']);
  });

  test('the content check wants a class on player cars and matching rival classes', () => {
    const level = CONTENT_FILES.find((f) => f.source === 'levels/midtown/level.json')!;
    const data = structuredClone(level.data) as { population: { rivals: Array<{ class?: string; prefab: string }> } };
    data.population.rivals.find((r) => r.class === 'heavy')!.prefab = 'rival_pip_red';
    const pip = CONTENT_FILES.find((f) => f.source === 'catalog/vehicles/pip_600.json')!;
    const { class: _dropped, ...classless } = pip.data as Record<string, unknown>;
    const files = CONTENT_FILES.filter((f) => f !== level && f !== pip);
    const { errors } = buildCatalog([...files, { source: level.source, data }, { source: pip.source, data: classless }]);
    expect(errors.some((e) => e.includes('pip_600.json: class: a player car needs a class'))).toBe(true);
    expect(errors.some((e) => e.includes('"rival_pip_red" is a') && e.includes('not heavy'))).toBe(true);
  });
});

describe('class races in the sim', () => {
  test('only the rivals of the class line up and race', () => {
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'parcel_van' });
    sim.startMission('class-heavy-haul');
    for (let i = 0; i < 30; i++) sim.step(DT);
    const rivals = sim.ecs.query(RivalBrainComponent);
    const racing = rivals.filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);
    expect(racing.length).toBe(3);
    for (const id of racing) expect(sim.ecs.requireComponent(id, RivalBrainComponent).carClass).toBe('heavy');
    expect(sim.missions.getHudState({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }).totalRacers).toBe(4);

    // The open race takes the open-race rivals only.
    sim.startMission('checkpoint-midtown-loop');
    for (let i = 0; i < 30; i++) sim.step(DT);
    const open = rivals.filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);
    expect(open.length).toBe(3);
    for (const id of open) expect(sim.ecs.requireComponent(id, RivalBrainComponent).carClass).toBeNull();
  });
});

describe('class races on the server', () => {
  test('a racer in a car of another class cannot be ready', () => {
    const room = new RaceRoom('lab', contentRaceTrack, {});
    room.join('a', 'A', [1, 0, 0]);
    expect(room.select('midtown', 'class-compact-cup')).toBe(true);
    expect(room.setReady('a', true, 'midtown', 0, 'kestrel_gt')).toBe(false);
    expect(room.setReady('a', true, 'midtown', 0)).toBe(false);
    expect(room.setReady('a', true, 'midtown', 0, 'pip_600')).toBe(true);
    // Open races take any car, as before.
    const open = new RaceRoom('lab', contentRaceTrack, {});
    open.join('a', 'A', [1, 0, 0]);
    expect(open.select('midtown', 'checkpoint-midtown-loop')).toBe(true);
    expect(open.setReady('a', true, 'midtown', 0)).toBe(true);
  });
});

describe('class races in time trials', () => {
  test('the server refuses a run in a car of another class', () => {
    const level = getLevel('midtown');
    const replay = { bake: bakeLevel(level, GAME_CONTENT), missions: missionsFromLevel(level) };
    const run = {
      levelId: 'midtown',
      missionId: 'class-compact-cup',
      difficulty: 'amateur' as const,
      vehicleId: 'kestrel_gt',
      grip: 1,
      worldTime: 0,
      inputs: [],
      keyframes: [],
    };
    expect(replayRun(run as never, replay)).toEqual({ ok: false, reason: 'Not a compact car' });
  });
});

describe('off-road tyres', () => {
  test('the dune buggy keeps its pace on grass where a road car bogs down', () => {
    const grassRun = (id: string) => {
      const car = new RaycastVehicle(0, 0.9, 0, 0);
      car.applyArchetype(getVehicleArchetype(id));
      for (let i = 0; i < 60 * 4; i++) car.step({ throttle: 1, brake: 0, steer: 0, handbrake: false }, [], [], 5000, DT, () => 'grass');
      const onGrass = Math.hypot(car.velocity.x, car.velocity.z);
      const road = new RaycastVehicle(0, 0.9, 0, 0);
      road.applyArchetype(getVehicleArchetype(id));
      for (let i = 0; i < 60 * 4; i++) road.step({ throttle: 1, brake: 0, steer: 0, handbrake: false }, [], [], 5000, DT, () => 'asphalt');
      return onGrass / Math.hypot(road.velocity.x, road.velocity.z);
    };
    // Share of its road speed each car keeps on grass after 4 s flat out.
    expect(grassRun('dune_runner')).toBeGreaterThan(grassRun('buggy98') + 0.05);
  });
});

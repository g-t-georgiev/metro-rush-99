import { describe, expect, test } from 'bun:test';
import { type Level, WEATHERS } from '@metro/content';
import { isRaceMission } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RivalBrainComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { RACE_CHOICES } from '@metro/sim/game/content/raceChoices';
import { limitOf } from '@metro/sim/game/mission/blocks';
import type { BestRuns, TimedRun } from '@metro/sim/game/mission/gateRun';
import { runKey } from '@metro/sim/game/mission/stages';
import { type MissionDefinition, MissionManager, missionsFromLevel } from '@metro/sim/game/missions';
import { raceOptions, raceSetup, type RaceSetup, rivalRanks, setupGrip, withSetup } from '@metro/sim/game/raceSetup';
import { Simulation } from '@metro/sim/sim/Simulation';
import { SettingsService, type SettingsTargets, WEATHER_GRIP } from '../src/game/services/SettingsService';

const DT = 1 / 60;
const rivalsOf = (level: Level) => level.population?.rivals ?? [];
const CITIES = ['midtown', 'chicago'].map((id) => ({ id, level: getLevel(id), missions: missionsFromLevel(getLevel(id)) }));
const RACES = CITIES.flatMap(({ id, level, missions }) => missions.filter((m) => isRaceMission(m) && !m.stage).map((mission) => ({ id, level, mission, options: raceOptions(mission, rivalsOf(level), 'clear')! })));
const LOOP = RACES.find((r) => r.mission.id === 'checkpoint-midtown-loop')!;
const CHICAGO = RACES.find((r) => r.mission.id === 'chicago-loop-race')!;
const CIRCUITS = RACES.filter((r) => r.mission.kind === 'circuit');

function simOf(level: string): Simulation {
  const sim = new Simulation({ level: getLevel(level), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.traffic.density = 0;
  sim.police.enabled = false;
  return sim;
}
/** Rolls over the line and stands still there. */
function begin(sim: Simulation, id: string, setup?: RaceSetup): void {
  sim.startMission(id, setup);
  sim.setPlayerInput({ throttle: 0.3, brake: 0, steer: 0, handbrake: false });
  for (let i = 0; i < 20; i++) sim.step(DT);
  sim.setPlayerInput({ throttle: 0, brake: 1, steer: 0, handbrake: true });
}
const racers = (sim: Simulation) =>
  sim.ecs
    .query(RivalBrainComponent, KinematicBodyComponent)
    .filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active)
    .map((id) => ({ brain: sim.ecs.requireComponent(id, RivalBrainComponent), kin: sim.ecs.requireComponent(id, KinematicBodyComponent) }));

describe('what can be chosen', () => {
  test('every race offers its own standard, and choosing just that is no choice', () => {
    expect(RACES.length).toBeGreaterThan(10);
    for (const { options } of RACES) {
      const { standard } = options;
      if (options.laps.length) expect(options.laps).toContain(standard.laps);
      if (options.opponents.length) expect(options.opponents).toContain(standard.opponents);
      expect(options.weather).toContain(standard.weather);
      expect(raceSetup(options, standard)).toBeNull();
      expect(raceSetup(options, {})).toBeNull();
    }
  });

  test('laps only on circuits, opponents only where there are some, and nothing for what is no race', () => {
    for (const { mission, options } of RACES) {
      expect(options.laps.length > 0).toBe((mission.laps ?? 1) > 1);
      expect(options.opponents.length > 0).toBe(!!mission.hasRivals);
    }
    for (const { level, missions } of CITIES) for (const m of missions) if (!isRaceMission(m)) expect(raceOptions(m, rivalsOf(level), 'clear')).toBeNull();
  });

  test('open races take up to five opponents in both cities, class races only their own class', () => {
    expect(LOOP.options.opponents).toEqual([1, 2, 3, 4, 5]);
    expect(CHICAGO.options.opponents).toEqual([1, 2, 3, 4, 5]);
    for (const { level, mission, options } of RACES) if (mission.carClass) expect(Math.max(...options.opponents)).toBe(rivalsOf(level).filter((r) => r.class === mission.carClass).length);
  });

  test('what is not on offer is dropped', () => {
    expect(raceSetup(LOOP.options, { laps: 5, opponents: 99 })).toBeNull();
    expect(raceSetup(LOOP.options, { laps: 5, opponents: 2 })).toEqual({ opponents: 2 });
  });

  test('those who join an open race are the ones as fast as its own drivers', () => {
    const ranks = rivalRanks([{ speedMs: 40 }, { speedMs: 30, class: 'compact' }, { speedMs: 42, class: 'sport' }, { speedMs: 38 }]);
    expect(ranks).toEqual([{ own: 0, open: 0 }, { own: 0, open: 3 }, { own: 0, open: 2 }, { own: 1, open: 1 }]);
  });
});

describe('the race as chosen', () => {
  test('a time limit goes with the laps, on every difficulty, and the level keeps its own', () => {
    const mission: MissionDefinition = { ...CIRCUITS[0].mission, laps: 2, timeLimitSec: 100, timeLimitByTier: { easy: 120, normal: 100, hard: 80 }, blocks: undefined };
    const longer = withSetup(mission, { laps: 5 });
    expect(longer.laps).toBe(5);
    expect(longer.timeLimitSec).toBe(250);
    expect(longer.timeLimitByTier).toEqual({ easy: 300, normal: 250, hard: 200 });
    expect(mission.laps).toBe(2);
    expect(limitOf(longer, 'time')).not.toBeNull();
    expect(withSetup(mission, { weather: 'rain' }).timeLimitSec).toBe(100);
  });

  test('each choice has its own best time, apart from the standard one', () => {
    const { mission } = CIRCUITS[0];
    const keys = [mission, ...[{ laps: 1 }, { laps: 5 }, { opponents: 1 }, { weather: 'rain' as const }, { laps: 1, weather: 'rain' as const }].map((s) => withSetup(mission, s))].map(runKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[0]).toBe(mission.id);
  });

  test('a finished race of your own neither beats nor meets the standard best time', () => {
    const kept: TimedRun[] = [];
    const asked: string[] = [];
    const store: BestRuns = { recall: (id) => (asked.push(id), null), keep: (run) => void kept.push(run) };
    const mission: MissionDefinition = { id: 'test', title: 'T', subtitle: '', kind: 'blitz', timeLimitSec: 0, spawn: { x: 0, y: 0.8, z: 0, yawRad: 0 }, checkpoints: [{ x: 0, z: -60, radius: 8, label: 'Finish' }] };
    const m = new MissionManager([mission]);
    m.saveBestRuns(store);
    const drive = (setup?: RaceSetup) => {
      m.startMissionById('test', 0, setup);
      for (let z = 0; z > -90; z -= 0.4) m.step({ x: 0, y: 0, z }, { x: 0, y: 0, z: -1 }, 0, DT);
      expect(m.state).toBe('completed');
    };
    drive({ weather: 'snow' });
    drive();
    expect(kept.map((r) => r.id)).toEqual(['test~snow', 'test']);
    expect(new Set(asked)).toEqual(new Set(['test~snow', 'test']));
  });

  test('retry, a rewind and a rebuilt world keep the choice; starting it anew or another one does not', () => {
    const m = new MissionManager(CITIES[0].missions);
    const { id } = CIRCUITS[0].mission;
    const setup: RaceSetup = { laps: 1, weather: 'rain' };
    const chosen: (RaceSetup | undefined)[] = [];
    m.onChosen = (now) => chosen.push(now.setup);
    m.startMissionById(id, 0, setup);
    const race = m.getCurrentMission();
    expect(race.laps).toBe(1);
    m.restartCurrentMission(0);
    expect(m.getCurrentMission()).toBe(race);
    const saved = m.snapshot();
    m.restore(saved);
    expect(m.getCurrentMission()).toBe(race);

    const rebuilt = new MissionManager(CITIES[0].missions);
    rebuilt.restore(saved);
    expect(rebuilt.getCurrentMission()).toMatchObject({ id, laps: 1, setup });

    m.startMissionById(id, 0);
    expect(m.getCurrentMission()).toBe(CITIES[0].missions.find((x) => x.id === id)!);
    m.startMissionById(id, 0, setup);
    m.enterFreeRoam();
    expect(m.getCurrentMission().setup).toBeUndefined();
    expect(chosen.at(-1)).toBeUndefined();
    m.restore(saved);
    expect(m.getCurrentMission().setup).toEqual(setup);
  });

  test('a circuit of one lap is over after one', () => {
    for (const { id, mission } of CIRCUITS) {
      const m = new MissionManager(CITIES.find((c) => c.id === id)!.missions, simOf(id).city.bake.roadGraph);
      m.startMissionById(mission.id, 0, { laps: 1 });
      expect(m.course.laps).toBe(1);
      expect(m.getHudState({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 })).toMatchObject({ totalLaps: 1, setup: { laps: 1 } });
    }
  }, 30_000);
});

describe('on the road', () => {
  test('as many opponents line up as were chosen, each on a place of their own, and all of them race', () => {
    for (const { id, mission } of [LOOP, CHICAGO]) {
      const sim = simOf(id);
      begin(sim, mission.id);
      const usual = racers(sim).map((r) => r.brain.name);
      expect(usual).toHaveLength(3);
      for (const opponents of [1, 2, 4, 5]) {
        begin(sim, mission.id, { opponents });
        const cars = racers(sim);
        expect(cars).toHaveLength(opponents);
        expect(cars.slice(0, 3).map((r) => r.brain.name)).toEqual(usual.slice(0, opponents));
        const at = cars.map((r) => r.kin.body.position);
        at.forEach((a, i) => at.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(3)));
        expect(sim.missions.getHudState(sim.vehicle.position, { x: 0, y: 0, z: -1 }).totalRacers).toBe(opponents + 1);
      }
      for (let i = 0; i < 40 / DT; i++) sim.step(DT);
      for (const { kin } of racers(sim)) expect(Math.hypot(kin.body.position.x - mission.spawn.x, kin.body.position.z - mission.spawn.z)).toBeGreaterThan(80);
      // And back to the race as it is.
      begin(sim, mission.id);
      expect(racers(sim).map((r) => r.brain.name)).toEqual(usual);
    }
  }, 60_000);

  test('the weather of a race takes grip from its drivers and the police, not from traffic, and goes with the race', () => {
    const sim = simOf('midtown');
    const gripOf = (type: typeof RivalBrainComponent | typeof PoliceBrainComponent | typeof TrafficBrainComponent) =>
      [...new Set(sim.ecs.query(type as typeof RivalBrainComponent, KinematicBodyComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active).map((id) => sim.ecs.requireComponent(id, KinematicBodyComponent).vehicle?.weatherGripMultiplier ?? null))].filter((g) => g !== null);
    begin(sim, LOOP.mission.id, { weather: 'snow' });
    expect(gripOf(RivalBrainComponent)).toEqual([RACE_CHOICES.weatherGrip.snow]);
    expect(gripOf(PoliceBrainComponent).every((g) => g === RACE_CHOICES.weatherGrip.snow)).toBe(true);
    expect(gripOf(TrafficBrainComponent).every((g) => g === 1)).toBe(true);
    begin(sim, LOOP.mission.id);
    expect(gripOf(RivalBrainComponent)).toEqual([1]);
  }, 20_000);

  test('rivals are slower in snow and still get round', () => {
    const far = (setup?: RaceSetup) => {
      const sim = simOf('midtown');
      begin(sim, LOOP.mission.id, setup);
      const seen = new Map<string, number>();
      for (let i = 0; i < 110 / DT; i++) {
        sim.step(DT);
        for (const { brain } of racers(sim)) if (brain.checkpointIndex >= 2 && !seen.has(brain.name)) seen.set(brain.name, i * DT);
      }
      return [...seen.values()];
    };
    const [dry, snow] = [far(), far({ weather: 'snow' })];
    expect(dry).toHaveLength(3);
    expect(snow).toHaveLength(3);
    expect(Math.min(...snow)).toBeGreaterThan(Math.min(...dry));
  }, 60_000);

  test('no choice costs no grip', () => {
    expect(setupGrip({})).toBe(1);
    expect(setupGrip({ setup: { laps: 5 } })).toBe(1);
  });
});

test("a race's weather comes over the usual one and is never saved as the player's", () => {
  const vehicle = { weatherGripMultiplier: 0 };
  // Whatever else the settings reach takes anything.
  const any: unknown = new Proxy(() => any, { get: (_t, key) => (key === Symbol.toPrimitive ? () => 0 : any), set: () => true, apply: () => any });
  const settings = new SettingsService({ ...(Object.fromEntries(['renderer', 'traffic', 'police', 'camera', 'mirror', 'audio', 'onResolutionChanged'].map((k) => [k, any])) as unknown as SettingsTargets), vehicle });
  settings.setWeather('cloudy');
  settings.setRaceWeather('snow');
  expect(settings.get().weather).toBe('snow');
  expect(settings.usualWeather).toBe('cloudy');
  expect(settings.snapshot().weather).toBe('cloudy');
  expect(vehicle.weatherGripMultiplier).toBe(WEATHER_GRIP.snow);
  // A restored graphics context puts the settings back in the middle of the race.
  settings.restore(settings.snapshot());
  expect(settings.get().weather).toBe('snow');
  settings.setRaceWeather(null);
  expect(settings.get().weather).toBe('cloudy');
  expect(vehicle.weatherGripMultiplier).toBe(WEATHER_GRIP.cloudy);
  expect(Object.keys(WEATHER_GRIP).sort()).toEqual([...WEATHERS].sort());
});

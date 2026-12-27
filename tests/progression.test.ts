import { describe, expect, test } from 'bun:test';
import { getLevel, listLevels } from '@metro/sim/game/content/levels';
import { missionsFromLevel } from '@metro/sim/game/missions';
import { shallowEqual } from '../src/hooks/shallowEqual';
import { KeyValueStore, PROGRESS_STORAGE_KEY, ProgressionService } from '../src/game/services/ProgressionService';
import { VEHICLE_ROSTER } from '@metro/sim/game/vehicles';

function memoryStore(initial?: object): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  if (initial) data.set(PROGRESS_STORAGE_KEY, JSON.stringify(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

const lockedCar = VEHICLE_ROSTER.find((v) => v.unlockWinsRequired > 0)!;
/** Every mission that counts as a win: the races and the new kinds with a clear finish. */
const WIN_KINDS = new Set(['blitz', 'checkpoint', 'circuit', 'delivery', 'escape', 'hide', 'stunt', 'tail', 'steps']);
/** Every winnable mission in every city, the default city's first. */
const RACES = listLevels()
  .flatMap((l) => missionsFromLevel(getLevel(l.id)))
  .filter((m) => WIN_KINDS.has(m.kind));

describe('ProgressionService', () => {
  test('starts with defaults when nothing is saved', () => {
    const p = new ProgressionService(memoryStore());
    expect(p.missionWins).toBe(0);
    expect(p.unlockAll).toBe(false);
    expect(p.vehicleId).toBe('kestrel_gt');
  });

  test('a locked car cannot be selected until enough wins are recorded', () => {
    const store = memoryStore();
    const p = new ProgressionService(store);
    expect(p.selectVehicle(lockedCar.id)).toBe(false);
    const races = RACES.slice(0, lockedCar.unlockWinsRequired);
    for (const m of races) p.recordWin(m.id, m.kind);
    expect(p.selectVehicle(lockedCar.id)).toBe(true);
    expect(JSON.parse(store.data.get(PROGRESS_STORAGE_KEY)!)).toEqual({
      missionWins: lockedCar.unlockWinsRequired,
      legacyWins: 0,
      wonMissions: races.map((m) => m.id),
      unlockAll: false,
      vehicleId: lockedCar.id,
    });
  });

  test('progress survives a reload', () => {
    const store = memoryStore();
    const a = new ProgressionService(store);
    a.toggleUnlockAll();
    a.selectVehicle(lockedCar.id);
    const b = new ProgressionService(store);
    expect(b.unlockAll).toBe(true);
    expect(b.vehicleId).toBe(lockedCar.id);
  });

  test('a saved car that is no longer unlocked falls back to the default', () => {
    const p = new ProgressionService(memoryStore({ missionWins: 0, unlockAll: false, vehicleId: lockedCar.id }));
    expect(p.vehicleId).toBe('kestrel_gt');
  });

  test('unknown cars and junk values in the save are ignored', () => {
    const p = new ProgressionService(memoryStore({ missionWins: 'lots', unlockAll: 1, vehicleId: 'hovercar' }));
    expect(p.missionWins).toBe(0);
    expect(p.unlockAll).toBe(false);
    expect(p.vehicleId).toBe('kestrel_gt');
  });

  test('a corrupt save or missing storage does not throw', () => {
    const store = memoryStore();
    store.data.set(PROGRESS_STORAGE_KEY, '{not json');
    expect(() => new ProgressionService(store)).not.toThrow();
    const noStore = new ProgressionService(null);
    expect(() => noStore.recordWin(RACES[0].id, RACES[0].kind)).not.toThrow();
    expect(noStore.missionWins).toBe(1);
  });
});

describe('shallowEqual', () => {
  test('compares top-level fields only', () => {
    const arr = [1];
    expect(shallowEqual({ a: 1, b: arr }, { a: 1, b: arr })).toBe(true);
    expect(shallowEqual({ a: 1, b: [1] }, { a: 1, b: [1] })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 1, b: undefined } as { a: number })).toBe(false);
  });

  test('handles primitives, NaN and null', () => {
    expect(shallowEqual(3, 3)).toBe(true);
    expect(shallowEqual(NaN, NaN)).toBe(true);
    expect(shallowEqual<unknown>(null, {})).toBe(false);
    expect(shallowEqual<unknown>([1, 2], { 0: 1, 1: 2 })).toBe(false);
  });

  test('replaying a won race, or winning Rampage or Cruise, does not add wins (bug: win farming)', () => {
    const p = new ProgressionService(memoryStore());
    const [race] = RACES;
    expect(p.recordWin(race.id, race.kind)).toBe(true);
    for (let i = 0; i < 10; i++) expect(p.recordWin(race.id, race.kind)).toBe(false);
    for (const m of missionsFromLevel(getLevel('midtown')).filter((m) => m.kind === 'rampage' || m.kind === 'cruise')) {
      for (let i = 0; i < 10; i++) expect(p.recordWin(m.id, m.kind)).toBe(false);
    }
    expect(p.missionWins).toBe(1);
  });

  test('won races survive a reload', () => {
    const store = memoryStore();
    const a = new ProgressionService(store);
    a.recordWin(RACES[0].id, RACES[0].kind);
    a.recordWin(RACES[1].id, RACES[1].kind);
    const b = new ProgressionService(store);
    expect(b.missionWins).toBe(2);
    expect(b.recordWin(RACES[0].id, RACES[0].kind)).toBe(false);
  });

  test('an old save keeps its unlocks, capped at the number of races', () => {
    const store = memoryStore({ missionWins: 40, unlockAll: false, vehicleId: 'kestrel_gt' });
    const a = new ProgressionService(store);
    expect(a.missionWins).toBe(RACES.length);
    a.recordWin(RACES[0].id, RACES[0].kind); // rewrites the save in the new format
    expect(new ProgressionService(store).missionWins).toBe(RACES.length);
  });
});

import { describe, expect, test } from 'bun:test';
import { shallowEqual } from '../src/hooks/shallowEqual';
import { KeyValueStore, PROGRESS_STORAGE_KEY, ProgressionService } from '../src/game/services/ProgressionService';
import { VEHICLE_ROSTER } from '../src/game/vehicles';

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
    for (let i = 0; i < lockedCar.unlockWinsRequired; i++) p.recordWin();
    expect(p.selectVehicle(lockedCar.id)).toBe(true);
    expect(JSON.parse(store.data.get(PROGRESS_STORAGE_KEY)!)).toEqual({
      missionWins: lockedCar.unlockWinsRequired,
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
    expect(() => noStore.recordWin()).not.toThrow();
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
});

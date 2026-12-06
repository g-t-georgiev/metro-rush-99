import { describe, expect, test } from 'bun:test';
import { createArcadeCarBodyMesh, createVehicleBodyMesh } from '../src/engine/mesh';
import { CITY_MISSIONS } from '@metro/sim/game/missions';
import { ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import {
  buildVehicleRoster,
  CAR_CLASS_ORDER,
  rosterOfClass,
  DEFAULT_VEHICLE_ID,
  getVehicleArchetype,
  isKnownVehicleId,
  vehicleSpecFromPrefab,
  VEHICLE_ROSTER,
} from '@metro/sim/game/vehicles';

describe('vehicle roster', () => {
  test('known ids pass and stale ids are rejected (bug 5)', () => {
    for (const v of VEHICLE_ROSTER) expect(isKnownVehicleId(v.id)).toBe(true);
    expect(isKnownVehicleId('panther_1998')).toBe(false);
    expect(isKnownVehicleId('')).toBe(false);
  });

  test('the police-immune flag is only on the interceptor', () => {
    expect(VEHICLE_ROSTER.filter((v) => v.policeImmune).map((v) => v.id)).toEqual(['interceptor_gt']);
  });
});

describe('the full roster', () => {
  const starters = VEHICLE_ROSTER.filter((v) => v.unlockWinsRequired === 0);
  const unlockables = VEHICLE_ROSTER.filter((v) => v.unlockWinsRequired > 0);

  test('sixteen cars: seven to start with and nine to unlock', () => {
    expect(VEHICLE_ROSTER).toHaveLength(16);
    expect(new Set(VEHICLE_ROSTER.map((v) => v.id)).size).toBe(16);
    expect(starters).toHaveLength(7);
    expect(unlockables).toHaveLength(9);
  });

  test('four classes, each with a car to start with', () => {
    for (const c of CAR_CLASS_ORDER) {
      const cars = rosterOfClass(c);
      expect(cars.length).toBeGreaterThanOrEqual(3);
      expect(cars.some((v) => v.unlockWinsRequired === 0)).toBe(true);
    }
    expect(CAR_CLASS_ORDER.flatMap((c) => rosterOfClass(c))).toHaveLength(VEHICLE_ROSTER.length);
  });

  test('every unlock is reachable with the races', () => {
    const races = CITY_MISSIONS.filter((m) => ['blitz', 'checkpoint', 'circuit'].includes(m.kind)).length;
    for (const v of VEHICLE_ROSTER) expect(v.unlockWinsRequired).toBeLessThanOrEqual(races);
  });

  test('every car has its own body mesh, not the generic fallback', () => {
    const fallback = createArcadeCarBodyMesh([1, 1, 1]).positions.length;
    for (const v of VEHICLE_ROSTER) {
      const mesh = createVehicleBodyMesh(v.bodyStyle, [1, 1, 1]);
      expect(mesh.positions.length).toBeGreaterThan(0);
      expect(mesh.indices.length % 3).toBe(0);
      if (v.bodyStyle !== 'coupe') expect(mesh.positions.length).not.toBe(fallback);
    }
  });

  test('wheels sit under the body and the numbers are sane', () => {
    for (const v of VEHICLE_ROSTER) {
      expect(v.wheelRadius).toBeGreaterThan(0.2);
      expect(v.wheelBaseFrontZ).not.toBe(v.wheelBaseRearZ);
      expect(v.topSpeedMs).toBeGreaterThan(20);
      expect(v.topSpeedMs).toBeLessThan(90);
      expect(v.mass).toBeGreaterThan(500);
    }
  });
});

describe('vehicle catalog', () => {
  test('the roster is built from content/catalog/vehicles in garage order', () => {
    const prefabs = GAME_CONTENT.all(ContentFormat.Vehicle).filter((p) => p.roles.includes('player'));
    expect(prefabs).toHaveLength(VEHICLE_ROSTER.length);
    const orders = VEHICLE_ROSTER.map((v) => prefabs.find((p) => p.id === v.id)!.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
  });

  test('a prefab maps onto the flat runtime spec', () => {
    const kestrel = GAME_CONTENT.get(ContentFormat.Vehicle, 'kestrel_gt')!;
    const spec = vehicleSpecFromPrefab({ ...kestrel, visual: { ...kestrel.visual, primary: '#ff8000' } });
    expect(spec.primaryColor).toEqual([1, 128 / 255, 0]);
    expect(spec.suspensionRestLength).toBe(kestrel.suspension.restLength);
    expect(spec.unlockWinsRequired).toBe(kestrel.unlock?.winsRequired ?? 0);
    expect(spec.bodyStyle).toBe('coupe');
  });

  test('cars with the same order sort by id, and unknown ids fall back to the default car', () => {
    const kestrel = GAME_CONTENT.get(ContentFormat.Vehicle, 'kestrel_gt')!;
    const roster = buildVehicleRoster([
      { ...kestrel, id: 'zeta', order: 5 },
      { ...kestrel, id: 'alpha', order: 5 },
      { ...kestrel, id: 'first', order: 1 },
    ]);
    expect(roster.map((v) => v.id)).toEqual(['first', 'alpha', 'zeta']);
    expect(getVehicleArchetype('no_such_car').id).toBe(DEFAULT_VEHICLE_ID);
  });
});

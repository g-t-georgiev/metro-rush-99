import { describe, expect, test } from 'bun:test';
import { createArcadeCarBodyMesh, createVehicleMeshByArchetype } from '../src/engine/mesh';
import { CITY_MISSIONS } from '../src/game/missions';
import { isKnownVehicleId, VEHICLE_ROSTER } from '../src/game/vehicles';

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

  test('ten cars: five to start with and five to unlock', () => {
    expect(VEHICLE_ROSTER).toHaveLength(10);
    expect(new Set(VEHICLE_ROSTER.map((v) => v.id)).size).toBe(10);
    expect(starters).toHaveLength(5);
    expect(unlockables).toHaveLength(5);
  });

  test('every unlock is reachable with the three races', () => {
    const races = CITY_MISSIONS.filter((m) => ['blitz', 'checkpoint', 'circuit'].includes(m.kind)).length;
    for (const v of VEHICLE_ROSTER) expect(v.unlockWinsRequired).toBeLessThanOrEqual(races);
  });

  test('every car has its own body mesh, not the generic fallback', () => {
    const fallback = createArcadeCarBodyMesh([1, 1, 1]).positions.length;
    for (const v of VEHICLE_ROSTER) {
      const mesh = createVehicleMeshByArchetype(v.id, [1, 1, 1]);
      expect(mesh.positions.length).toBeGreaterThan(0);
      expect(mesh.indices.length % 3).toBe(0);
      if (v.id !== 'kestrel_gt') expect(mesh.positions.length).not.toBe(fallback);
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

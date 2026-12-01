import { describe, expect, test } from 'bun:test';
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

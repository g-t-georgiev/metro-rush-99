import { describe, expect, test } from 'bun:test';
import { type AimAt, type CarAbout, type Drive, freeFor, lineFreeFor, placesBeside } from '@metro/sim/ecs/lookAhead';

/** A lane's width, m. */
const LANE_M = 3.6;
const DRIVE: Drive = { speedMs: 20, lookM: 50, circleM: 45, lateM: 0, roomM: 0.3 };
/** The driver is at 0, 0 and faces -z; right is +x. */
const me = { x: 0, y: 0.6, z: 0, headingRad: 0, halfWidth: 1, halfLength: 2.2 };
/** A car so far ahead and to the right, going the same way. */
const car = (aheadM: number, rightM: number, speedMs = 0): CarAbout => ({ ...me, x: rightM, z: -aheadM, vx: 0, vz: -speedMs });

/** Drives on in the lane that is `rightM` to the right. */
const lane =
  (rightM: number): AimAt =>
  (drivenM, out) => {
    out.x = rightM;
    out.z = -drivenM - 14;
    return true;
  };
const free = (rightM: number, cars: readonly CarAbout[], drive: Partial<Drive> = {}): number => freeFor(me, lane(rightM), { ...DRIVE, ...drive }, cars);

describe('looking ahead', () => {
  test('a standing car ends the lane it is in, and leaves the next one free', () => {
    expect(free(0, [car(30, 0)])).toBeLessThan(30 - 2 * me.halfLength);
    expect(free(0, [car(30, 0)])).toBeGreaterThan(20);
    expect(free(LANE_M, [car(30, 0)])).toBe(Infinity);
  });

  test('one that drives on is not where it was', () => {
    expect(free(0, [car(15, 0, 20)])).toBe(Infinity);
    expect(free(0, [car(15, 0, 5)])).toBeLessThan(50);
  });

  test('a car right beside keeps a driver out of its lane, not in their own', () => {
    expect(free(LANE_M, [car(0, LANE_M, 20)])).toBeLessThan(30);
    expect(free(0, [car(0, LANE_M, 20)])).toBe(Infinity);
  });

  test('so does one half a length back', () => {
    expect(free(LANE_M, [car(-me.halfLength, LANE_M, 20)])).toBeLessThan(30);
    expect(free(-LANE_M, [car(-me.halfLength, LANE_M, 20)])).toBe(Infinity);
  });

  test('and one that comes up from behind in the free lane, unless it is far enough back', () => {
    expect(free(LANE_M, [car(-14, LANE_M, 32)])).toBeLessThan(50);
    expect(free(LANE_M, [car(-60, LANE_M, 32)])).toBe(Infinity);
    expect(free(LANE_M, [car(-14, LANE_M, 20)])).toBe(Infinity);
  });

  test('who is too near already may drive away from the car, not on into it', () => {
    expect(free(0, [car(4.5, 0)], { speedMs: 2, lookM: 10 })).toBe(0);
    expect(free(0, [car(-4.5, 0)], { speedMs: 2, lookM: 10 })).toBe(Infinity);
  });

  test('a car on the deck above is not in the way', () => {
    expect(free(0, [{ ...car(30, 0), y: 6 }])).toBe(Infinity);
  });
});

test('a line over the corner of a standing car is not free, one past its side is', () => {
  const line = (rightM: number) => (alongM: number, out: { x: number; z: number }): void => void Object.assign(out, { x: rightM, z: -alongM });
  expect(lineFreeFor(me, line(1.8), 60, 0.3, [car(30, 0)])).toBeLessThan(30);
  expect(lineFreeFor(me, line(2.6), 60, 0.3, [car(30, 0)])).toBe(Infinity);
});

test('the places on the side where the car is come first, and none is off the road', () => {
  const rule = { everyM: 1, mostM: 3 };
  const wide = { fromM: -9, toM: 9 };
  expect(placesBeside(0, 2, wide, rule)).toEqual([1, 2, -1, 3, -2, -3]);
  expect(placesBeside(0, -2, wide, rule)).toEqual([-1, -2, -3, 1, 2, 3]);
  // The very edge of the road is one of them.
  expect(placesBeside(0, 2, { fromM: -1.4, toM: 2.5 }, rule)).toEqual([1, 2, 2.5, -1, -1.4]);
});

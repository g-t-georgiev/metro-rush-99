import { expect, test } from 'bun:test';
import { type DriverOnRoad, carsTouch, drivesInto, freeBehind, getsBy, isPast, leftsOf, passBehindMs, planPass, rightsOf, roadFree } from '@metro/sim/ecs/traffic/wayPast';
import { DEFAULT_TRAFFIC_PROFILE } from '@metro/sim/game/content/trafficProfiles';
import type { CarFootprint, TrafficObstacle } from '@metro/sim/game/trafficRules';

const { swerve, turning } = DEFAULT_TRAFFIC_PROFILE;
const LANE = 3;
/** Driving to -z, so right is +x. */
const driver = (z = 0, halfRoad = 7): DriverOnRoad => ({ self: car(LANE, z), dirX: 0, dirZ: -1, from: LANE, lane: LANE, halfRoad, circleM: 4.4 });
function car(x: number, z: number, headingRad = 0): CarFootprint {
  return { x, y: 0.6, z, headingRad, halfWidth: 0.95, halfLength: 2.2 };
}
const seen = (x: number, z: number, headingRad: number, speedMs: number, parked = false): TrafficObstacle => ({ ...car(x, z, headingRad), speedMs, parked });

test('cars touch by their outlines, not by a circle round them', () => {
  expect(carsTouch(car(0, 0), car(2.2, 0), 0.15)).toBe(false);
  expect(carsTouch(car(0, 0), car(2, 0), 0.15)).toBe(true);
  expect(carsTouch(car(0, 0), car(2.2, 0, Math.PI / 2), 0.15)).toBe(true);
  expect(carsTouch(car(0, 0), { ...car(0, 0), y: 6 }, 0.15)).toBe(false);
});

test('a car left of the lane is passed on its right, within the lane', () => {
  const [right] = rightsOf(driver(), car(0, -12), swerve);
  expect(right).toBeCloseTo(LANE, 5);
  expect(getsBy(driver(), right, [car(0, -12)])).toBe(true);
});

test('one in the middle of the lane is passed on the left, and not at all where the road is too narrow', () => {
  const blocker = car(LANE, -12);
  expect(rightsOf(driver(0, 6.5), blocker, swerve)).toEqual([]);
  expect(leftsOf(driver(0, 6.5), blocker, 6, swerve).length).toBeGreaterThan(0);
  const alley = { ...driver(0, 2.5), self: car(1.2, 0), from: 1.2, lane: 1.2 };
  expect(rightsOf(alley, car(1.2, -12), swerve)).toEqual([]);
  expect(leftsOf(alley, car(1.2, -12), 6, swerve)).toEqual([]);
});

test('nobody starts from too near: they back first, as far as it takes, and stay where they are with no room behind', () => {
  const blocker = car(LANE, -6);
  const lefts = leftsOf(driver(), blocker, 6, swerve);
  expect(planPass(driver(), lefts, [blocker], 0)).toBeNull();
  const way = planPass(driver(), lefts, [blocker], swerve.backM);
  expect(way?.backM).toBeGreaterThan(0);
  expect(getsBy(driver(way?.backM), way?.lateral ?? 0, [blocker])).toBe(true);
  expect(freeBehind(driver().self, swerve.backM, [car(LANE, 7)])).toBe(false);
  expect(freeBehind(driver().self, swerve.backM, [car(LANE, 14), blocker])).toBe(true);
});

test('a car that stands on the other side is not one that arrives', () => {
  const blocker = car(LANE, -12);
  const free = (o: TrafficObstacle): boolean => roadFree(driver(), blocker, -LANE, 60, [o], swerve);
  expect(free(seen(-LANE, -50, Math.PI, 0))).toBe(true);
  expect(free(seen(-LANE, -50, Math.PI, 10))).toBe(false);
  // No room to be back in the lane, but one parked at the curb leaves it.
  expect(free(seen(LANE, -20, 0, 0))).toBe(false);
  expect(free(seen(LANE + 2.4, -20, 0, 0, true))).toBe(true);
  // From behind, on a road with two lanes one way.
  expect(free(seen(-LANE, 12, 0, 12))).toBe(false);
  expect(roadFree(driver(), blocker, -LANE, 20, [], swerve)).toBe(false);
});

test('a driver sees when the next metres end in the other car', () => {
  const { self, circleM } = driver();
  expect(drivesInto(self, LANE, -20, circleM, car(LANE, -5.5), 2.4)).toBe(true);
  expect(drivesInto(self, LANE, -20, circleM, car(LANE, -9), 2.4)).toBe(false);
  expect(drivesInto(self, LANE, -20, circleM, car(0, -5.5), 2.4)).toBe(false);
});

test('on its way past, a driver minds those who go past before it, not who stands elsewhere or comes the other way', () => {
  const lateral = -2;
  const behind = (o: TrafficObstacle): number => passBehindMs(driver(), lateral, [o], turning);
  expect(behind(seen(-2, -8, 0, 0))).toBeLessThan(5);
  expect(behind(seen(-2, -5, 0, 0))).toBe(0);
  expect(behind(seen(-2, -8, 0, 7))).toBeGreaterThan(behind(seen(-2, -8, 0, 0)));
  // One that brakes hard is still not run into.
  expect(behind(seen(-2, -6, 0, 7))).toBeLessThan(7);
  for (const o of [seen(LANE, -8, 0, 0), seen(-2, 8, 0, 0), seen(-2, -8, Math.PI, 7), seen(-2, -8, 0, 0, true)]) expect(behind(o)).toBe(Infinity);
});

test('a driver is past a car once its own tail is', () => {
  expect(isPast(driver(-3), car(LANE, 0))).toBe(false);
  expect(isPast(driver(-5), car(LANE, 0))).toBe(true);
  expect(isPast(driver(20), car(LANE, 0))).toBe(false);
});

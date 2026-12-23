import { describe, expect, test } from 'bun:test';
import { createBoxCollider, createRampCollider, RaycastVehicle, type StaticCollider, vehicleConfigFromSpec } from '@metro/sim/engine/physics';
import { createRailCollider } from '@metro/sim/game/roadDecks';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';

const DT = 1 / 60;
const LONG = 900;
const railPieces = Array.from({ length: 220 }, (_, i) => createRailCollider(-1, 0, 0.31, -0.3, i * 8 - LONG, 0.62, 1.6, 8.3));

/** Each has its face at x = `x`, the road on the side of smaller x. */
const WALLS: Record<string, { x: number; y: number; colliders: StaticCollider[]; halfExtent: number }> = {
  building: { x: 0, y: 0, colliders: [createBoxCollider(5, 0, 0, 10, 6, 2 * LONG)], halfExtent: 5000 },
  rail: { x: 0, y: 0, colliders: railPieces, halfExtent: 5000 },
  'map edge': { x: 700, y: 0, colliders: [], halfExtent: 700 },
  'edge of a raised road': { x: 0, y: 7, colliders: [createRampCollider(-20, 7, 0, 40, 0, 2 * LONG, 0, true)], halfExtent: 5000 },
};

/** Drives a car into a wall at an angle and gives what happens from the first touch on. */
function hit(wallName: string, carId: string, deg: number, kmh: number, steer: (sec: number) => number = () => 0, subSteps?: number) {
  const wall = WALLS[wallName];
  const cfg = vehicleConfigFromSpec(getVehicleArchetype(carId));
  const car = new RaycastVehicle(0, 0.65, 0, 0, cfg);
  const a = (deg * Math.PI) / 180;
  const speed = kmh / 3.6;
  car.reset(wall.x - cfg.halfLength * Math.sin(a) - cfg.halfWidth * Math.cos(a) - 0.4, wall.y + 0.65, 300, -a);
  car.velocity.x = Math.sin(a) * speed;
  car.velocity.z = -Math.cos(a) * speed;
  const after: Array<{ kmh: number; awayMs: number; turnedRad: number; scrape: number; x: number }> = [];
  for (let i = 0; i < 170; i++) {
    car.step({ throttle: 1, brake: 0, steer: steer(after.length * DT), handbrake: false }, wall.colliders, [], wall.halfExtent, DT, undefined, undefined, subSteps);
    if (after.length === 0 && car.lastImpactDeltaV === 0) continue;
    after.push({
      kmh: Math.hypot(car.velocity.x, car.velocity.z) * 3.6,
      awayMs: -car.velocity.x,
      turnedRad: Math.abs(car.angularVelocity.y),
      scrape: car.lastScrapeIntensity,
      x: car.position.x - wall.x,
    });
  }
  return { at: (sec: number) => after[Math.round(sec / DT)].kmh, after, health: car.health };
}

const INTO = () => -1;

for (const wall of Object.keys(WALLS)) {
  describe(`against the ${wall}`, () => {
    for (const car of ['pip_600', 'kestrel_gt', 'metro_bus']) {
      test(`${car} scrapes along at a shallow angle, even steered into it`, () => {
        for (const deg of [5, 10, 15]) {
          const scrape = hit(wall, car, deg, 120, INTO);
          expect(scrape.at(1), `${deg} degrees`).toBeGreaterThan(75);
          expect(scrape.at(2), `${deg} degrees`).toBeGreaterThan(70);
          // It neither bounces off nor spins round, and it sparks all the way.
          expect(Math.max(...scrape.after.map((s) => s.awayMs))).toBeLessThan(1.5);
          expect(Math.max(...scrape.after.map((s) => s.turnedRad))).toBeLessThan(3);
          expect(Math.min(...scrape.after.slice(0, 60).map((s) => s.scrape))).toBeGreaterThan(0.12);
          expect(scrape.health).toBeGreaterThan(85);
        }
      });

      test(`${car} crashes head-on`, () => {
        const crash = hit(wall, car, 90, 120);
        expect(crash.at(1)).toBeLessThan(20);
        expect(crash.health).toBeLessThan(75);
      });

      test(`${car} loses more the steeper it hits, with no jump on the way`, () => {
        const speeds = Array.from({ length: 45 }, (_, i) => hit(wall, car, 2 + i * 2, 120).at(0.5));
        speeds.forEach((s, i) => {
          if (i > 0) expect(speeds[i - 1] - s, `${i * 2} to ${2 + i * 2} degrees`).toBeLessThan(22);
          // Past the crash it may roll back a little faster or slower.
          if (i > 0 && i < 25) expect(s).toBeLessThan(speeds[i - 1] + 6);
        });
        expect(speeds[14]).toBeLessThan(85);
        expect(speeds[14]).toBeGreaterThan(40);
      });
    }

    test('steering away works at once', () => {
      const { after } = hit(wall, 'kestrel_gt', 10, 120, (sec) => (sec > 0.5 ? 1 : 0));
      expect(after[45].x).toBeLessThan(after[30].x - 0.1);
      expect(after[60].x).toBeLessThan(after[30].x - 1.2);
    });
  });
}

test('how finely a step is cut up hardly matters to a scrape', () => {
  const speeds = [3, 4, 6].map((n) => hit('building', 'kestrel_gt', 15, 120, INTO, n).at(1));
  expect(Math.max(...speeds) - Math.min(...speeds)).toBeLessThan(12);
});

test('a car that stands at a wall is not turned by it', () => {
  const car = new RaycastVehicle(0, 0.65, 0, 0, vehicleConfigFromSpec(getVehicleArchetype('kestrel_gt')));
  car.reset(-1.5, 0.65, 0, -0.5);
  for (let i = 0; i < 120; i++) car.step({ throttle: 0, brake: 0, steer: 0, handbrake: false }, WALLS.building.colliders, [], 5000, DT);
  expect(2 * Math.atan2(car.rotation.y, car.rotation.w)).toBeCloseTo(-0.5, 1);
});

describe('a second driven again from a saved state', () => {
  // The server checks time trials this way, and online cars are corrected this way. The browser's
  // Math differs from the server's in the last digit, so the copy starts a hair off.
  const cfg = vehicleConfigFromSpec(getVehicleArchetype('kestrel_gt'));
  const drift = (deg: number, kmh: number, steer: number): number => {
    const step = (car: RaycastVehicle) => car.step({ throttle: 1, brake: 0, steer, handbrake: false }, railPieces, [], 5000, DT);
    const a = (deg * Math.PI) / 180;
    const first = new RaycastVehicle(0, 0.65, 0, 0, cfg);
    first.reset(-cfg.halfLength * Math.sin(a) - cfg.halfWidth * Math.cos(a) - 0.4, 0.65, 300, -a);
    first.velocity.x = (Math.sin(a) * kmh) / 3.6;
    first.velocity.z = (-Math.cos(a) * kmh) / 3.6;
    let worst = 0;
    for (let sec = 0; sec < 4; sec++) {
      const second = new RaycastVehicle(0, 0.65, 0, 0, cfg);
      second.loadDynamics(first.saveDynamics());
      second.detachedParts = { ...first.detachedParts }; // the server's car lost its bumpers on the way, too
      second.position.x += 1e-13;
      second.velocity.x += 1e-14;
      for (let i = 0; i < 60; i++) {
        step(first);
        step(second);
      }
      worst = Math.max(worst, Math.hypot(second.position.x - first.position.x, second.position.z - first.position.z));
    }
    return worst;
  };

  test('scraping along a rail comes out the same', () => {
    for (const deg of [3, 8, 15, 25]) for (const steer of [0, -0.6]) expect(drift(deg, 120, steer), `${deg} degrees, steer ${steer}`).toBeLessThan(0.1);
  });

  test('so does going on after a crash that tore the bumper off', () => {
    for (const deg of [50, 70, 90]) expect(drift(deg, 140, 0), `${deg} degrees`).toBeLessThan(0.1);
  });
});

test('a car that creeps along a wall it wants to cross says so, one that scrapes along at speed does not', () => {
  const car = new RaycastVehicle(0, 0.65, 0, 0, vehicleConfigFromSpec(getVehicleArchetype('kestrel_gt')));
  for (const [speed, grinds] of [[2, true], [25, false]] as const) {
    car.reset(-1.1, 0.65, 300, -0.15);
    car.velocity.x = 0.1 * speed;
    car.velocity.z = -speed;
    let touched = false;
    for (let i = 0; i < 40 && !touched; i++) {
      car.step({ throttle: 0.1, brake: 0, steer: -1, handbrake: false }, WALLS.building.colliders, [], 5000, DT);
      touched = car.lastWallMaterial !== null;
    }
    expect(touched).toBe(true);
    expect(car.grindsOnWall).toBe(grinds);
  }
});

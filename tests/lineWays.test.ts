import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { KinematicBodyComponent, RoamerBrainComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { LineCourse } from '@metro/sim/ecs/driving/courses';
import { DriveInHead } from '@metro/sim/ecs/driving/driveInHead';
import { LinePilot } from '@metro/sim/ecs/linePilot';
import type { BoxedCar } from '@metro/sim/ecs/rivals/standoff';
import { carsTouch } from '@metro/sim/ecs/traffic/wayPast';
import { vec3 } from '@metro/sim/engine/math';
import { type AgentPhysicsBody, SpatialHashGrid } from '@metro/sim/engine/physics';
import { PropGrid } from '@metro/sim/engine/propGrid';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { racerCharacter } from '@metro/sim/game/content/racerCharacters';
import { driveToward, vehicleHeading } from '@metro/sim/sim/aiDriver';
import { buildTrackRibbon, projectOntoRibbon, solveSpeedProfile, type TrackRibbon } from '@metro/sim/sim/racingLine';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const wide = (roadM: number) => () => ({ left: { roadM, lineM: roadM }, right: { roadM, lineM: roadM } });
/** A road to the north, so wide to either side. */
const straight = (roadM: number) => buildTrackRibbon([{ x: 0, z: 0, y: 0 }, { x: 0, z: -400, y: 0 }], { stepM: 5, roomAt: wide(roadM) });
const bends = buildTrackRibbon([{ x: 0, z: 0 }, { x: 0, z: -90 }, { x: 60, z: -150 }, { x: 60, z: -240 }, { x: 0, z: -300 }, { x: 0, z: -420 }], { stepM: 5, roomAt: wide(8) });
const sim = new Simulation({ level: getLevel('midtown-classic'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
const [grid, props] = [new SpatialHashGrid(36), new PropGrid([])];
const other = (x: number, z: number, speedMs = 0, headingRad = 0): BoxedCar => ({
  id: 7, x, y: 0.6, z, vx: -Math.sin(headingRad) * speedMs, vz: -Math.cos(headingRad) * speedMs, headingRad, radius: 1.8, halfLength: 2.2, halfWidth: 1,
});

/** One that drives `ribbon` on the player's physics among others, which hold their course. */
function driver(ribbon: TrackRibbon, ms: number, cars: BoxedCar[] = []) {
  const world = new ECSWorld();
  const car = sim.vehicle;
  car.reset(0, 0.6, 0, 0);
  car.repairAll();
  const { halfWidth, halfLength, topSpeedMs } = car.config;
  const body = { position: vec3.create(0, 0.6, 0), velocity: vec3.create(0, 0, -ms), headingRad: 0, mass: 1400, radius: 2, halfWidth, halfLength, stunTimer: 0 } as AgentPhysicsBody;
  const kin = new KinematicBodyComponent(body, car);
  // Only now: a body that gets its car is put where it stands.
  car.velocity.z = -ms;
  car.forwardSpeedMs = ms;
  const [steer, brain, pilot] = [new SteeringComponent(), new RoamerBrainComponent('me', 'Me', 'kestrel_gt', racerCharacter().street, 30), new LinePilot()];
  const id = world.createEntity();
  const { targetSpeeds } = solveSpeedProfile(ribbon, { topSpeedMs: 40, mu: 1.05, brakeDecelMs2: 11.5 });
  const inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  let hint = 0;
  const where = () => projectOntoRibbon(ribbon, car.position.x, car.position.z, hint);
  const step = (): void => {
    const at = where();
    hint = at.sampleIndex;
    pilot.drive(world, id, kin, steer, brain, ribbon, at, { all: cars, going: cars.filter((c) => c.vx !== 0 || c.vz !== 0) }, {
      look: ribbon.samples[Math.min(ribbon.samples.length - 1, hint + 4)], offsetM: ribbon.samples[hint].racingOffsetM, speedMs: targetSpeeds[hint], limitMs: Infinity, speeds: targetSpeeds,
      brakeMs2: 11.5, cornerMs2: 9, racing: false, round: () => null,
    }, DT);
    driveToward(car, { x: steer.targetX, z: steer.targetZ, speed: steer.targetSpeed, next: null, cornerAccel: steer.cornerAccel, onLine: steer.onLine }, inputs);
    car.step(inputs, grid, props, 900, DT, undefined, undefined, 3);
    vec3.copy(body.position, car.position);
    vec3.copy(body.velocity, car.velocity);
    body.headingRad = vehicleHeading(car);
    for (const c of cars) {
      c.x += c.vx * DT;
      c.z += c.vz * DT;
    }
  };
  const touches = () => cars.some((c) => carsTouch({ x: car.position.x, y: 0.6, z: car.position.z, headingRad: body.headingRad, halfWidth, halfLength }, c, 0));
  return { car, brain, step, touches, where, targetSpeeds, topSpeedMs };
}

/** What comes of driving for `sec`: whether it touched anybody and how fast, how far over it went and how slow it got. */
function drive(roadM: number, ms: number, cars: BoxedCar[], sec = 5) {
  const d = driver(straight(roadM), ms, cars);
  let [touched, touchMs, aside, slowest] = [false, 0, 0, ms];
  for (let i = 0; i < sec * 60; i++) {
    d.step();
    if (!touched && d.touches()) [touched, touchMs] = [true, d.car.forwardSpeedMs];
    slowest = Math.min(slowest, d.car.forwardSpeedMs);
    if (Math.abs(d.car.position.x) > Math.abs(aside)) aside = d.car.position.x;
  }
  return { touched, touchMs, aside, slowest, aheadM: -d.car.position.z, endsAt: d.car.position.x };
}

describe('a racing driver and the cars on its line', () => {
  test('goes round one that stands, by the shorter side, without slowing down, and back to its line', () => {
    for (const ms of [12, 20, 30]) {
      for (const [x, side] of [[1, -1], [-1, 1]]) {
        const { touched, aside, slowest, endsAt } = drive(8, ms, [other(x, -60)], 7);
        expect(touched).toBe(false);
        expect(aside * side).toBeGreaterThan(1);
        expect(slowest).toBeGreaterThan(ms * 0.8);
        expect(Math.abs(endsAt)).toBeLessThan(1);
      }
    }
  });

  test('takes no notice of one that stands well beside it', () => {
    expect(Math.abs(drive(8, 25, [other(6.5, -60)]).aside)).toBeLessThan(0.3);
  });

  test('gets past one on a narrow street', () => {
    const { touched, aheadM } = drive(4, 15, [other(-0.6, -60)], 9);
    expect(touched).toBe(false);
    expect(aheadM).toBeGreaterThan(75);
  });

  test('creeps up to those who fill the street', () => {
    const { touchMs, slowest } = drive(5, 20, [-3, 0, 3].map((x) => other(x, -70)), 8);
    expect(slowest).toBeLessThan(3);
    expect(touchMs).toBeLessThan(3);
  });

  test('passes a slower one, and lets one that crosses go', () => {
    const slow = drive(8, 25, [other(0, -35, 10)], 6);
    expect(slow.touched).toBe(false);
    expect(slow.aheadM).toBeGreaterThan(35 + 60 + 5);
    expect(drive(8, 25, [other(-25, -60, 10, -Math.PI / 2)]).touched).toBe(false);
  });
});

test('a racing driver knows where it will be on its line', () => {
  const offs: number[] = [];
  const d = driver(bends, 20);
  for (let n = 0; n < 9; n++) {
    for (let i = 0; i < 30; i++) d.step();
    const [x0, z0] = [d.car.position.x, d.car.position.z];
    const at = d.where();
    const head = new DriveInHead();
    head.start(d.car);
    const course = new LineCourse({ x: x0, z: z0 }, bends, at, d.brain.currentLateralOffsetM, at.lateralOffsetM - bends.samples[at.sampleIndex].racingOffsetM - d.brain.currentLateralOffsetM, 5, d.targetSpeeds);
    const { steerFor } = course.beside(0, 8, true)!;
    const aim = { x: 0, z: 0, mostMs: 0 };
    for (let i = 1; i <= 60; i++) {
      d.step();
      if (i % 6 !== 0) continue;
      steerFor(head, aim);
      head.step(aim.x, aim.z, aim.mostMs, 9, d.topSpeedMs, 0.1, true);
      // To the side is what counts for who it would touch.
      const s = bends.samples[d.where().sampleIndex];
      offs.push(Math.abs((head.x + x0 - d.car.position.x) * s.nx + (head.z + z0 - d.car.position.z) * s.nz));
    }
  }
  expect(offs.reduce((a, b) => a + b, 0) / offs.length).toBeLessThan(0.7);
  expect(Math.max(...offs)).toBeLessThan(3);
});

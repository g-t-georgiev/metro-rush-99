import { describe, expect, test } from 'bun:test';
import { quat, vec3 } from '@metro/sim/engine/math';
import { RaycastVehicle } from '@metro/sim/engine/physics';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';

const DT = 1 / 60;
const NO_INPUT = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const FULL_THROTTLE = { throttle: 1, brake: 0, steer: 0, handbrake: false };

function makeCar(id: Parameters<typeof getVehicleArchetype>[0] = 'kestrel_gt'): RaycastVehicle {
  const car = new RaycastVehicle(0, 0.85, 0, 0);
  car.applyArchetype(getVehicleArchetype(id));
  return car;
}

function run(car: RaycastVehicle, inputs: typeof NO_INPUT, seconds: number): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) car.step(inputs, [], [], 320, DT);
}

describe('RaycastVehicle', () => {
  test('settles on flat ground and accelerates forward under throttle', () => {
    const car = makeCar();
    run(car, NO_INPUT, 1);
    expect(car.groundedCount).toBe(4);
    run(car, FULL_THROTTLE, 2);
    expect(car.forwardSpeedMs).toBeGreaterThan(10);
  });

  test('a wrecked car stays put instead of reversing (bug 1)', () => {
    const car = makeCar();
    run(car, NO_INPUT, 1);
    const start = vec3.clone(car.position);
    car.applyDamageImpulse(200, 0, -1);
    expect(car.disabledTimer).toBeGreaterThan(0);

    run(car, NO_INPUT, 2.5);
    expect(car.forwardSpeedMs).toBeGreaterThan(-0.5);
    expect(Math.hypot(car.position.x - start.x, car.position.z - start.z)).toBeLessThan(0.5);
  });

  test('a wrecked car moving forward is towed to a stop and ignores the throttle', () => {
    const car = makeCar();
    run(car, NO_INPUT, 1);
    run(car, FULL_THROTTLE, 2);
    car.applyDamageImpulse(200, 0, -1);
    run(car, FULL_THROTTLE, 2.4);
    expect(Math.abs(car.forwardSpeedMs)).toBeLessThan(1);
  });

  test('the tow repairs the car to 50 health after the disabled window', () => {
    const car = makeCar();
    run(car, NO_INPUT, 0.5);
    car.applyDamageImpulse(200, 0, -1);
    run(car, NO_INPUT, 3);
    expect(car.disabledTimer).toBe(0);
    expect(car.health).toBe(50);
  });

  test('damage lands on the quadrant that took the hit (bug 13)', () => {
    const forward = vec3.create();
    const right = vec3.create();
    const front = makeCar();
    quat.getForward(forward, front.rotation);
    quat.getRight(right, front.rotation);

    front.applyDamageImpulse(20, forward.x, forward.z);
    expect(front.deformLevels[0]).toBeGreaterThan(0);
    expect(front.deformLevels[1]).toBe(0);

    const rear = makeCar();
    rear.applyDamageImpulse(20, -forward.x, -forward.z);
    expect(rear.deformLevels[1]).toBeGreaterThan(0);
    expect(rear.deformLevels[0]).toBe(0);

    const rightSide = makeCar();
    rightSide.applyDamageImpulse(20, right.x, right.z);
    expect(rightSide.deformLevels[3]).toBeGreaterThan(0);
    expect(rightSide.deformLevels[2]).toBe(0);
  });

  test('heavier archetypes take less damage from the same impact', () => {
    const roadster = makeCar('apex_roadster');
    const hauler = makeCar('hauler_c120');
    roadster.applyDamageImpulse(15, 0, -1);
    hauler.applyDamageImpulse(15, 0, -1);
    expect(100 - roadster.health).toBeGreaterThan(100 - hauler.health);
  });
});

describe('RaycastVehicle snapshots', () => {
  test('restore reproduces pose, motion and damage', () => {
    const a = makeCar();
    run(a, NO_INPUT, 0.5);
    run(a, FULL_THROTTLE, 1.5);
    a.applyDamageImpulse(14, 0, -1);
    a.propsSmashed = 7;

    const b = makeCar();
    b.restore(a.snapshot());
    expect(b.snapshot()).toEqual(a.snapshot());

    // Both continue identically from the same state.
    run(a, FULL_THROTTLE, 0.5);
    run(b, FULL_THROTTLE, 0.5);
    expect(b.position.z).toBeCloseTo(a.position.z, 6);
  });
});

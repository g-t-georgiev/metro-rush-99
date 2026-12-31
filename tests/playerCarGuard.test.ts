import { expect, test } from 'bun:test';
import type { AimAt } from '@metro/sim/ecs/lookAhead';
import { PlayerCarGuard } from '@metro/sim/ecs/playerCarGuard';
import type { AgentPhysicsBody, RaycastVehicle } from '@metro/sim/engine/physics';
import { quat } from '@metro/sim/engine/math';

const at = (x: number, z: number) => ({ x, y: 0.65, z });
const SPEED_MS = 28;

/** The most a racer at full speed may do, `fromM` before the player's standing car, whose way passes that `asideM` to the left. */
function limitMs(fromM: number, asideM: number): number {
  const guard = new PlayerCarGuard();
  guard.begin({ position: at(0, 0), velocity: at(0, 0), rotation: quat.identity(), config: { halfWidth: 1, halfLength: 2.2 } } as unknown as RaycastVehicle, 1 / 60);
  const racer = { position: at(0, fromM), velocity: { x: 0, y: 0, z: -SPEED_MS }, headingRad: 0, halfWidth: 1, halfLength: 2.2 } as unknown as AgentPhysicsBody;
  const way: AimAt = (drivenM, out) => {
    out.x = -asideM;
    out.z = fromM - drivenM - 15;
    return true;
  };
  return guard.limitMs(racer, 9.7, way);
}

test('a racer brakes for the player\'s standing car that it could only miss if it followed the wheel at once', () => {
  expect(limitMs(36, 4)).toBeLessThan(SPEED_MS);
});

test('and drives on where there is time to swing out', () => {
  expect(limitMs(55, 4)).toBe(Infinity);
});

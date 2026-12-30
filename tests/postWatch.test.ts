import { describe, expect, test } from 'bun:test';
import { KinematicBodyComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { PostWatch } from '@metro/sim/ecs/police/postWatch';
import { AgentPhysicsBody, SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import type { CitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { Simulation } from '@metro/sim/sim/Simulation';

const { posts: POSTS } = POLICE_TUNING;

/** A cop's car at (0, 0) heading north (-z) at 12 m/s, steering for a target, with posts and other solid boxes about. */
function look(target: [number, number], boxes: [x: number, z: number, half: number][], rules = POSTS) {
  const sim = new Simulation({ level: getLevel('midtown-classic'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const car = sim.vehicle;
  car.reset(0, 0.6, 0, 0);
  const grid = new SpatialHashGrid(20);
  for (const [x, z, half] of boxes) grid.insert({ kind: 'box', min: { x: x - half, y: 0, z: z - half }, max: { x: x + half, y: 6, z: z + half } } as StaticCollider);
  const body = { position: car.position, velocity: car.velocity, headingRad: 0, radius: 2, halfWidth: 1, halfLength: 2.2, stunTimer: 0 } as unknown as AgentPhysicsBody;
  const kin = new KinematicBodyComponent(body, car);
  // Only now: the component puts the car where its body is, standing.
  car.velocity.z = -12;
  car.forwardSpeedMs = 12;
  const steer = new SteeringComponent();
  steer.seek(target[0], target[1], 20, 3.6, 10);
  new PostWatch().keepClear({ spatialGrid: grid } as unknown as CitySim, kin, steer, rules);
  return steer;
}

describe('a chasing cop and the posts in its bend', () => {
  /** To the right: the bend leads past (2.2, -8.5), the straight line there does not. */
  const RIGHT: [number, number] = [14, -14];

  test('no post on its way: it steers where it wanted to', () => {
    const steer = look(RIGHT, [[-6, -8, 0.15]]);
    expect([steer.targetX, steer.targetZ, steer.targetSpeed]).toEqual([...RIGHT, 20]);
    expect(steer.postsClear).toBe(true);
  });

  test('one that the bend leads into: it steers past it', () => {
    const steer = look(RIGHT, [[1.5, -8, 0.15]]);
    expect(Math.hypot(steer.targetX - RIGHT[0], steer.targetZ - RIGHT[1])).toBeGreaterThan(1);
    // Still on toward where it was going.
    expect(steer.targetX * RIGHT[0] + steer.targetZ * RIGHT[1]).toBeGreaterThan(0);
  });

  test('with posts all across it brakes, and its eyes stay on them', () => {
    const steer = look([0, -30], Array.from({ length: 15 }, (_, i): [number, number, number] => [i * 1.6 - 11.2, -8, 0.15]));
    expect(steer.targetSpeed).toBeLessThan(12);
    expect(steer.postsClear).toBe(false);
  });

  test('walls are not its business, nor anything with the look ahead off', () => {
    expect(look([0, -30], [[0, -8, 3]]).targetX).toBe(0);
    const off = look([0, -30], [[0.5, -8, 0.15]], { ...POSTS, lookSec: 0 });
    expect([off.targetX, off.targetSpeed, off.postsClear]).toEqual([0, 20, false]);
  });
});

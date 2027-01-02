import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { addPostsNear, SurroundingsReader } from '@metro/sim/ecs/driving/surroundings';
import { vec3 } from '@metro/sim/engine/math';
import { type AgentPhysicsBody, SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import { isPost, type Post } from '@metro/sim/engine/posts';
import { planPass } from '@metro/sim/game/passTraffic';
import type { TrafficObstacle } from '@metro/sim/game/trafficRules';

const LOOK_SEC = 1.8;
const bodyAt = (x: number, z: number, ms = 20): AgentPhysicsBody => ({ position: vec3.create(x, 0.65, z), velocity: vec3.create(0, 0, -ms), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 });
const carAt = (x: number, z: number, more: Partial<TrafficObstacle> = {}): TrafficObstacle => ({ x, y: 0.65, z, headingRad: 0, speedMs: 0, halfWidth: 1, halfLength: 2.2, ...more });

/** How one who passes others by `planPass` looks ahead. */
const PASS = { lookSec: 1.6, lookMinM: 6, roomM: 0.7, maxSideM: 7, brakeMs2: 8 };

describe('the cars a driver sees', () => {
  test('leaves out only cars that no pass would mind', () => {
    const random = createRng(5);
    const between = (from: number, to: number): number => from + random() * (to - from);
    const reader = new SurroundingsReader();
    let [minded, left] = [0, 0];
    for (let i = 0; i < 1000; i++) {
      reader.begin();
      const body = bodyAt(0, 0, between(0, 50));
      const all = Array.from({ length: 30 }, () => carAt(between(-220, 220), between(-320, 40), { headingRad: between(-4, 4), speedMs: between(0, 40), halfLength: between(1.9, 6), halfWidth: between(0.8, 1.4) }));
      const seen = reader.carsFor(body, all, LOOK_SEC);
      const me = { x: 0, y: 0.65, z: 0, ux: 0, uz: -1, speedMs: -body.velocity.z, halfWidth: 1, halfLength: 2.2, offsetM: 0 };
      const plan = planPass(me, all, PASS, () => true);
      expect(planPass(me, seen, PASS, () => true)).toEqual(plan);
      if (plan) minded++;
      left += all.length - seen.length;
    }
    expect(minded).toBeGreaterThan(50);
    expect(left).toBeGreaterThan(1000);
  });

  test('keeps their order, and leaves out those on another level', () => {
    const all = [carAt(0, -30), carAt(0, -20, { y: 7 }), carAt(4, -10), carAt(0, -900)];
    expect(new SurroundingsReader().carsFor(bodyAt(0, 0), all, LOOK_SEC)).toEqual([all[0], all[2]]);
  });

  test('looks once a step, and again when the driver was put elsewhere', () => {
    const reader = new SurroundingsReader();
    const body = bodyAt(0, 0);
    const all = [carAt(0, -30)];
    expect(reader.carsFor(body, all, LOOK_SEC)).toHaveLength(1);
    all.push(carAt(0, -40));
    expect(reader.carsFor(body, all, LOOK_SEC)).toHaveLength(1);
    body.position.x = 1;
    expect(reader.carsFor(body, all, LOOK_SEC)).toHaveLength(2);
    all.pop();
    reader.begin();
    expect(reader.carsFor(body, all, LOOK_SEC)).toHaveLength(1);
  });
});

describe('the posts a driver sees', () => {
  const box = (x: number, z: number, half: number, minY = 0, maxY = 6): StaticCollider => ({ kind: 'box', min: { x: x - half, y: minY, z: z - half }, max: { x: x + half, y: maxY, z: z + half } });

  test('are the thin things among the walls there, in the same order, near and wide', () => {
    const random = createRng(9);
    const walls = Array.from({ length: 300 }, () => box(random() * 400 - 200, random() * 400 - 200, random() < 0.6 ? 0.15 : 3));
    const grid = new SpatialHashGrid(36);
    grid.build(walls);
    for (const reachM of [2, 12, 40, 190]) {
      for (let i = 0; i < 20; i++) {
        const [x, z] = [random() * 300 - 150, random() * 300 - 150];
        const there = grid.queryRadius(x, z, reachM, []).filter(isPost);
        expect(grid.postsNear(x, z, reachM).map((p) => p.maxY)).toHaveLength(there.length);
        expect(grid.postsNear(x, z, reachM).map((p) => Math.round(p.x * 1e6))).toEqual(there.map((c) => (c.kind === 'box' ? Math.round(((c.min.x + c.max.x) / 2) * 1e6) : NaN)));
      }
    }
  });

  test('only those at the height of the car, and new ones once they are put up', () => {
    const spatialGrid = new SpatialHashGrid(36);
    spatialGrid.build([box(1, 1, 0.15), box(2, 2, 0.15, 7, 12)]);
    const seen = (y: number): number => {
      const posts: Post[] = [];
      addPostsNear({ spatialGrid }, 0, y, 0, 12, posts);
      return posts.length;
    };
    expect([seen(0.65), seen(7.6)]).toEqual([1, 1]);
    const late = box(3, 3, 0.15);
    spatialGrid.insert(late);
    expect(seen(0.65)).toBe(2);
    spatialGrid.removeLast([late]);
    expect(seen(0.65)).toBe(1);
  });
});

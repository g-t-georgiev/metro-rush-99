import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { SpatialHashGrid, type StaticCollider } from '@metro/sim/engine/physics';
import { isDiveThreat, isOn, stepClear } from '@metro/sim/game/pedestrianRules';

const rng = createRng(11);
const between = (a: number, b: number): number => a + rng() * (b - a);

/** A vehicle of any size, anywhere near, sliding any way; straight on when it doesn't turn. */
function vehicle() {
  const [heading, way, speed] = [between(-Math.PI, Math.PI), between(-Math.PI, Math.PI), between(0.3, 70)];
  return {
    x: between(-40, 40),
    y: 0.5,
    z: between(-40, 40),
    vx: Math.sin(way) * speed,
    vz: Math.cos(way) * speed,
    turnRate: 0,
    halfWidth: between(0.8, 1.4),
    halfLength: between(1.8, 6),
    fx: -Math.sin(heading),
    fz: -Math.cos(heading),
  };
}

describe('the quick looks that spare people the full ones never miss a vehicle', () => {
  test('nobody told to stay is touched in the next 0.4 s', () => {
    let warned = 0;
    for (let i = 0; i < 40000; i++) {
      const h = vehicle();
      const [vx, vz] = i % 2 ? [between(-9, 9), between(-9, 9)] : [0, 0];
      if (stepClear(0, 0, vx, vz, h, 1 / 60)) {
        warned++;
        continue;
      }
      for (let t = 0; t <= 0.4; t += 0.02) expect(isOn(vx * t, vz * t, { ...h, x: h.x + h.vx * t, z: h.z + h.vz * t }, 0)).toBe(false);
    }
    expect(warned).toBeGreaterThan(500);
  });

  test('one that drives straight into someone is seen coming', () => {
    let hits = 0;
    for (let i = 0; i < 60000; i++) {
      const h = vehicle();
      const speed = Math.hypot(h.vx, h.vz);
      // Pointing the way it goes, within sight of people.
      const straight = { ...h, fx: h.vx / speed, fz: h.vz / speed };
      if (speed < 3 || Math.hypot(h.x, h.z) > 15 || isOn(0, 0, straight, 0)) continue;
      let hit = false;
      for (let t = 0; t <= 1.3 && !hit; t += 0.02) hit = isOn(0, 0, { ...straight, x: h.x + h.vx * t, z: h.z + h.vz * t }, 0);
      if (!hit) continue;
      hits++;
      expect(isDiveThreat(0, 0, h)).toBe(true);
    }
    expect(hits).toBeGreaterThan(100);
  });
});

test('a grid only to be read gives what a query gives', () => {
  const grid = new SpatialHashGrid(36);
  const boxes = Array.from({ length: 300 }, (): StaticCollider => {
    const [x, z] = [between(-200, 200), between(-200, 200)];
    return { kind: 'box', min: { x, y: 0, z }, max: { x: x + between(1, 40), y: 5, z: z + between(1, 40) } } as StaticCollider;
  });
  grid.build(boxes);
  const [a, b]: StaticCollider[][] = [[], []];
  let own = 0;
  for (let i = 0; i < 2000; i++) {
    const [x, z, r] = [between(-230, 230), between(-230, 230), between(0.5, 20)];
    const near = grid.near(x, z, r, a);
    expect(near).toEqual(grid.queryRadius(x, z, r, b));
    if (near !== a) own++;
  }
  expect(own).toBeGreaterThan(500);
});

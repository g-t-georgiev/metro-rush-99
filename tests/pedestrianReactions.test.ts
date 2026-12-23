import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, PedestrianBrainComponent } from '@metro/sim/ecs/components';
import { HonkEvent } from '@metro/sim/ecs/events';
import { vec3 } from '@metro/sim/engine/math';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { DIVE_SEC, isDiveThreat, isHonkedAt, isHopThreat, isPointOnGroundRoad, PedestrianHazard, pickDive } from '@metro/sim/game/pedestrianRules';
import { Simulation } from '@metro/sim/sim/Simulation';

/* Bug report: "pedestrians react like a car is approaching but there is nothing there". */

const DT = 1 / 60;
/** A car at (x, z) driving at `v` m/s along +x. */
const east = (x: number, z: number, v: number, more: Partial<PedestrianHazard> = {}): PedestrianHazard => ({ x, z, vx: v, vz: 0, y: 0.6, ...more });

describe('which cars people react to', () => {
  test('one driving by in its lane startles nobody on the sidewalk', () => {
    for (let x = -22; x <= 10; x += 2) {
      expect(isHopThreat(0, 0, east(x, 4, 14))).toBe(false);
      expect(isDiveThreat(0, 0, east(x, 4, 14))).toBe(false);
    }
  });

  test('one coming straight at them startles them first, then makes them dive', () => {
    expect([isHopThreat(0, 0, east(-20, 0.5, 9)), isDiveThreat(0, 0, east(-20, 0.5, 9))]).toEqual([true, false]);
    expect(isDiveThreat(0, 0, east(-12, 0.5, 9))).toBe(true);
  });

  test('one in a bend that only points at them for a moment does not', () => {
    // Turning away to its right (+z), and past them by the time it gets there.
    expect(isDiveThreat(0, 0, east(-14, 0, 12))).toBe(true);
    expect(isDiveThreat(0, 0, east(-14, 0, 12, { turnRate: -0.9 }))).toBe(false);
  });

  test('one about to hit them does, turning or not', () => {
    expect(isDiveThreat(0, 0, east(-6, 0, 12, { turnRate: -0.9 }))).toBe(true);
  });

  test("a bus reaches them with its nose, not its middle", () => {
    const bus = { halfWidth: 1.25, halfLength: 5.5 };
    expect(isDiveThreat(0, 0, east(-8, 0, 2.5))).toBe(false);
    expect(isDiveThreat(0, 0, east(-8, 0, 2.5, bus))).toBe(true);
  });

  test('a horn is for whoever is in front of the car', () => {
    // Facing north (-z).
    expect(isHonkedAt(0, -10, { x: 0, z: 0, headingRad: 0 })).toBe(true);
    expect(isHonkedAt(10, 0, { x: 0, z: 0, headingRad: 0 })).toBe(false);
    expect(isHonkedAt(0, 10, { x: 0, z: 0, headingRad: 0 })).toBe(false);
    expect(isHonkedAt(0, -20, { x: 0, z: 0, headingRad: 0 })).toBe(false);
  });
});

describe('which way people dive', () => {
  test('sideways, clear of the car', () => {
    for (const z of [-1, -0.3, 0.3, 1]) {
      const h = east(-8, 0, 12);
      const v = pickDive(0, z, h);
      expect(Math.sign(v.z)).toBe(Math.sign(z));
      expect(Math.abs(z + v.z * DIVE_SEC)).toBeGreaterThan(2.5);
    }
  });

  test('off the road when there is a safe way that is', () => {
    const h = east(-10, -0.4, 11);
    const onRoad = (_x: number, z: number) => z > 1.5;
    const v = pickDive(0, 0, h, onRoad);
    expect(onRoad(v.x * DIVE_SEC, v.z * DIVE_SEC)).toBe(false);
    // With no such way they still get clear of the car.
    const any = pickDive(0, 0, h, () => true);
    expect(Math.hypot(any.x, any.z)).toBeGreaterThan(9);
    expect(any.z).toBeGreaterThan(0);
  });
});

describe('people in the city', () => {
  const sim = () => {
    const s = new Simulation({ level: getLevel('chicago'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    s.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    return s;
  };

  test('few are startled, nobody is run over and nobody stands in a road', () => {
    const s = sim();
    const peds = s.ecs.query(PedestrianBrainComponent).map((id) => s.ecs.requireComponent(id, PedestrianBrainComponent));
    const cars = s.ecs.query(KinematicBodyComponent, ActiveComponent);
    const { nodes } = s.city.roadGraph;
    let hops = 0;
    let hit = 0;
    let inRoad = 0;
    for (let i = 0; i < 60 * 30; i++) {
      const before = peds.map((p) => p.hopTimer);
      s.step(DT);
      peds.forEach((p, k) => {
        if (p.hopTimer > 0 && before[k] <= 0) hops++;
        if (i % 30 === 0 && !p.crossing && p.diveTimer <= 0 && isPointOnGroundRoad(nodes, s.city.bake.groundEdges, p.position.x, p.position.z, -0.3)) inRoad++;
        if (p.diveTimer > 0) return;
        for (const id of cars) {
          const { body: b } = s.ecs.requireComponent(id, KinematicBodyComponent);
          const dx = p.position.x - b.position.x;
          const dz = p.position.z - b.position.z;
          if (Math.abs(dx) > 8 || Math.abs(dz) > 8 || b.position.y > 2 || !s.ecs.requireComponent(id, ActiveComponent).active) continue;
          if (Math.hypot(b.velocity.x, b.velocity.z) < 2.2 || dx * b.velocity.x + dz * b.velocity.z <= 0) continue;
          const fx = -Math.sin(b.headingRad);
          const fz = -Math.cos(b.headingRad);
          if (Math.abs(dx * fx + dz * fz) < (b.halfLength ?? 2) && Math.abs(dz * fx - dx * fz) < (b.halfWidth ?? 0.9)) hit++;
        }
      });
    }
    // It was over 100 before, nearly all for cars passing by.
    expect(hops).toBeLessThan(50);
    expect([hit, inRoad]).toEqual([0, 0]);
  }, 60_000);

  test('nobody reacts to a horn behind a building', () => {
    const react = (behind: boolean) => {
      const s = sim();
      const ped = s.ecs.requireComponent(s.ecs.query(PedestrianBrainComponent)[0], PedestrianBrainComponent);
      // The walker right of a wall 6 m wide; the car honks through it, or from the open side.
      const box = { kind: 'box' as const, min: { x: -3, y: 0, z: -20 }, max: { x: 3, y: 20, z: 20 } };
      const grid = s.city.spatialGrid;
      grid.queryRadius = (_x, _z, _r, out = []) => {
        out.length = 0;
        out.push(box);
        return out;
      };
      vec3.set(ped.position, 5, 0, 0);
      ped.hopTimer = ped.hopCooldown = ped.diveTimer = 0;
      const x = behind ? -5 : 15;
      s.ecs.events.send(HonkEvent, new HonkEvent(-1, x, 0, 1, 0.6, behind ? -Math.PI / 2 : Math.PI / 2));
      s.pedestrians.update(s.ecs, { dt: DT, elapsedTime: 0 } as never);
      return ped.hopTimer > 0;
    };
    expect(react(false)).toBe(true);
    expect(react(true)).toBe(false);
  });
});

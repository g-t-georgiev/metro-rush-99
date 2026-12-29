import { describe, expect, test } from 'bun:test';
import { dentSteer } from '@metro/sim/engine/dentPull';
import { RaycastVehicle } from '@metro/sim/engine/physics';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DAMAGE_HANDLING } from '@metro/sim/game/content/damageHandling';
import { createCitySim } from '@metro/sim/game/citySim';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { getLevel } from '@metro/sim/game/content/levels';
import { LooseWheelTrack, leanOnCorner, lostWheelOf, type WheelPose } from '@metro/sim/game/looseWheel';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import { loadCarState, saveCarState } from '@metro/sim/sim/netCar';
import { PlayerCar } from '@metro/sim/sim/playerCar';
import { wheelLayoutOf } from '../src/engine/vehicleMesh';
import { createAgentVehicleMesh } from '../src/game/agentVisuals';

const { pull } = DAMAGE_HANDLING;
const FLAT = 5000;

type Dents = [number, number, number, number];
/** Drives on an empty plain and returns how far to the right of straight on the car ends up, m. */
function drift(dents: Dents, sec: number, steer = 0, dentPull: typeof pull | null = pull): number {
  const v = new RaycastVehicle(0, 0.65, 0, 0);
  v.dentPull = dentPull;
  v.deformLevels = [...dents];
  v.velocity.z = -25;
  for (let i = 0; i < sec * 60; i++) v.step({ throttle: 0.5, brake: 0, steer, handbrake: false }, [], [], FLAT, 1 / 60);
  return v.position.x;
}

describe('a car dented on one side', () => {
  test('pulls to that side, more the deeper the dent', () => {
    expect(drift([0, 0, 0, 0.9], 2)).toBeGreaterThan(1);
    expect(drift([0, 0, 0.9, 0], 2)).toBeLessThan(-1);
    expect(drift([0, 0, 0, 0.5], 2)).toBeGreaterThan(0.2);
    expect(drift([0, 0, 0, 0.9], 2)).toBeGreaterThan(drift([0, 0, 0, 0.5], 2));
  });

  test('is held straight by a light hand on the wheel', () => {
    expect(Math.abs(drift([0, 0, 0, 1], 3, pull.steer))).toBeLessThan(0.5);
    expect(pull.steer).toBeLessThan(0.1);
  });

  test('does nothing with small dents, dents all round, a dented nose or at walking pace', () => {
    for (const dents of [[0, 0, 0, pull.fromDent], [1, 1, 1, 1], [1, 0, 0, 0]] as Dents[]) expect(dentSteer(dents, 40, pull)).toBe(0);
    expect(Math.abs(dentSteer([0, 0, 0, 1], pull.fromMs, pull))).toBe(0);
  });

  test('leaves the cars of the AI alone', () => {
    expect(new RaycastVehicle().dentPull).toBeNull();
    expect(Math.abs(drift([0, 0, 0, 1], 2, 0, null))).toBeLessThan(0.01);
  });

  test('drives the same for the server from the state it is sent', () => {
    const city = createCitySim(bakeLevel(getLevel('midtown'), GAME_CONTENT));
    const spawn = city.respawnFromWater(0, 0);
    const [here, there] = [0, 1].map(() => new PlayerCar(new RaycastVehicle(), city));
    here.teleport({ ...spawn, y: 0.85 });
    here.vehicle.deformLevels = [0.2, 0, 0.8, 0];
    const input = { throttle: 1, brake: 0, steer: 0.1, handbrake: false };
    for (let i = 0; i < 60; i++) here.step(input, 1 / 60);
    loadCarState(there, JSON.parse(JSON.stringify(saveCarState(here))));
    for (let i = 0; i < 60; i++) for (const car of [here, there]) car.step(input, 1 / 60);
    const [a, b] = [here.vehicle.position, there.vehicle.position];
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(0.05);
  });
});

describe('a wreck without a wheel', () => {
  const city = createCitySim(bakeLevel(getLevel('midtown'), GAME_CONTENT));
  const { lostWheel } = DAMAGE_HANDLING;
  const pose = (): WheelPose => ({ x: 0, y: 0, z: 0, headingRad: 0, spinRad: 0, tiltRad: 0 });

  test('loses the one at its worst corner', () => {
    expect([[1, 0, 1, 0], [1, 0, 0, 1], [0, 1, 1, 0], [0, 1, 0, 1]].map((d) => lostWheelOf(d as Dents))).toEqual([0, 1, 2, 3]);
  });

  test('leans on that corner', () => {
    expect(leanOnCorner(0, 0.16, 0.9, 1.3)).toMatchObject({ pitch: expect.any(Number), roll: expect.any(Number) });
    expect(leanOnCorner(0, 0.16, 0.9, 1.3).pitch).toBeLessThan(0);
    expect(leanOnCorner(0, 0.16, 0.9, 1.3).roll).toBeGreaterThan(0);
    expect(leanOnCorner(3, 0.16, 0.9, 1.3).pitch).toBeGreaterThan(0);
    expect(leanOnCorner(3, 0.16, 0.9, 1.3).roll).toBeLessThan(0);
  });

  test('sees it roll off, stay out of buildings and end up flat on the ground', () => {
    const nodes = city.roadGraph.nodes.filter((_, i) => i % 40 === 0);
    let rolled = 0;
    for (const [i, n] of nodes.entries()) {
      const headingRad = i * 1.1;
      const y = city.groundHeightAt(n.x, n.z, n.y ?? 0, 1) + 0.35;
      const track = new LooseWheelTrack({ x: n.x, y, z: n.z, headingRad, vx: -Math.sin(headingRad) * 22, vz: -Math.cos(headingRad) * 22, side: i % 2 ? 1 : -1, radiusM: 0.35, widthM: 0.26 }, lostWheel, city);
      for (let t = 0; t < lostWheel.rollSec; t += 0.1) {
        const p = track.at(t, pose());
        const inside = city.spatialGrid.queryRadius(p.x, p.z, 1, []).some((c) => {
          if (c.kind !== 'box') return false;
          const { turn } = c;
          const [dx, dz] = turn ? [p.x - turn.cx, p.z - turn.cz] : [0, 0];
          const [x, z] = turn ? [turn.cx + dx * turn.cos - dz * turn.sin, turn.cz + dx * turn.sin + dz * turn.cos] : [p.x, p.z];
          return x > c.min.x + 0.05 && x < c.max.x - 0.05 && z > c.min.z + 0.05 && z < c.max.z - 0.05 && p.y > c.min.y && p.y < c.max.y;
        });
        expect(inside).toBe(false);
      }
      const end = track.at(99, pose());
      rolled += Math.hypot(end.x - n.x, end.z - n.z) / nodes.length;
      expect(Math.abs(end.y - city.groundHeightAt(end.x, end.z, end.y, 0.5))).toBeLessThan(0.4);
      expect(Math.abs(end.tiltRad)).toBeGreaterThan(1.5);
    }
    expect(rolled).toBeGreaterThan(8);
  });

  test('is drawn without just that wheel', () => {
    const spec = findVehicleSpec('kestrel_gt')!;
    const mesh = createAgentVehicleMesh(spec);
    const at = wheelLayoutOf(spec);
    for (let wheel = 0; wheel < 4; wheel++) {
      const from = mesh.indices.length - (4 - wheel) * mesh.wheelIndices!;
      const [x, z] = [wheel % 2 ? at.trackX : -at.trackX, wheel < 2 ? at.frontZ : at.rearZ];
      for (const v of mesh.indices.subarray(from, from + mesh.wheelIndices!)) {
        expect(Math.hypot(mesh.positions[v * 3] - x, mesh.positions[v * 3 + 1] - at.centerY, mesh.positions[v * 3 + 2] - z)).toBeLessThan(at.radius + at.width);
      }
    }
  });
});

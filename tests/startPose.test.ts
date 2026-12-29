import { describe, expect, test } from 'bun:test';
import { KinematicBodyComponent, TransformComponent } from '@metro/sim/ecs/components';
import { Camera } from '@metro/sim/engine/scene';
import { quat, vec3 } from '@metro/sim/engine/math';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { ChaseCameraController } from '../src/game/chaseCamera';

const drawn = (sim: Simulation) => sim.ecs.requireComponent(sim.playerEntity, TransformComponent);
const expectDrawnWhereItIs = (sim: Simulation) => {
  const tf = drawn(sim);
  for (const [a, b] of [[tf.position, sim.vehicle.position], [tf.prevPosition, sim.vehicle.position], [tf.rotation, sim.vehicle.rotation], [tf.prevRotation, sim.vehicle.rotation]]) {
    expect({ ...a }).toEqual({ ...b });
  }
};

describe('the first picture, before any step', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`${id}: every car is drawn as it stands, with the camera behind the player's`, () => {
      const level = getLevel(id)!;
      const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      expectDrawnWhereItIs(sim);

      const camera = new Camera();
      new ChaseCameraController().snapToVehicle(camera, sim.vehicle);
      const nose = quat.getForward(vec3.create(), drawn(sim).rotation);
      const look = { x: camera.target.x - camera.position.x, z: camera.target.z - camera.position.z };
      expect((nose.x * look.x + nose.z * look.z) / Math.hypot(look.x, look.z)).toBeGreaterThan(0.999);

      let cars = 0;
      for (const eid of sim.ecs.query(KinematicBodyComponent)) {
        const kin = sim.ecs.requireComponent(eid, KinematicBodyComponent);
        expect([kin.prevX, kin.prevZ, kin.prevHeadingRad]).toEqual([kin.body.position.x, kin.body.position.z, kin.body.headingRad]);
        if (!kin.vehicle) continue;
        cars++;
        const f = quat.getForward(vec3.create(), kin.vehicle.rotation);
        expect(f.x).toBeCloseTo(-Math.sin(kin.body.headingRad), 5);
        expect(f.z).toBeCloseTo(-Math.cos(kin.body.headingRad), 5);
        expect({ ...kin.vehicle.prevRotation }).toEqual({ ...kin.vehicle.rotation });
      }
      expect(cars).toBeGreaterThan(0);

      // Nor does a car put on another start, or back on its own, show at the old place first.
      const turned = level.missions.find((m) => m.kind === 'circuit')!;
      sim.startMission(turned.id);
      expectDrawnWhereItIs(sim);
      for (let i = 0; i < 30; i++) sim.step(1 / 60);
      sim.resetVehicle();
      expectDrawnWhereItIs(sim);
    }, 30_000);
  }
});

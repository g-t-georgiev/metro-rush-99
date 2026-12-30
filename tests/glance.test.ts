import { describe, expect, test } from 'bun:test';
import { KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { Camera } from '@metro/sim/engine/scene';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { GlanceSystem, glanceAmount } from '../src/ecs/glanceSystem';
import { CameraRigComponent } from '../src/ecs/presentationComponents';
import { ChaseCameraController, glanceTurn } from '../src/game/chaseCamera';
import { RIVAL_LOOK } from '../src/game/content/glanceLook';

const DT = 1 / 60;
const DEG = Math.PI / 180;
const newSim = () => new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });

describe('the glance at a street racer', () => {
  test('takes less than a second, there and back', () => {
    const { inSec, holdSec, outSec } = RIVAL_LOOK;
    const all = inSec + holdSec + outSec;
    expect(all).toBeLessThan(1);
    const amounts = [0, inSec, inSec + holdSec, all].map((t) => glanceAmount(t, RIVAL_LOOK));
    [0, 1, 1, 0].forEach((want, i) => expect(amounts[i]).toBeCloseTo(want, 9));
  });

  test('turns toward it, never far, and not at all toward one behind', () => {
    const glance = { amount: 1, turnDeg: 20, besideDeg: 110 };
    const turn = (deg: number) => glanceTurn(0, -1, Math.sin(deg * DEG), -Math.cos(deg * DEG), glance) / DEG;
    expect(turn(10)).toBeCloseTo(10);
    expect(turn(60)).toBeCloseTo(20);
    expect(turn(-60)).toBeCloseTo(-20);
    expect(turn(178)).toBeCloseTo(0);
    expect(turn(-178)).toBeCloseTo(0);
  });

  const drive = (lessMotion: boolean, glances: boolean) => {
    const sim = newSim();
    const world = sim.ecs;
    const [player] = world.query(PlayerVehicleComponent);
    const rig = new ChaseCameraController();
    world.addComponent(player, CameraRigComponent, new CameraRigComponent(rig));
    const [other] = world.query(PoliceBrainComponent, KinematicBodyComponent);
    const { position } = sim.vehicle;
    Object.assign(world.requireComponent(other, KinematicBodyComponent).body.position, { x: position.x + 30, z: position.z - 30 });
    const system = new GlanceSystem(() => lessMotion);
    const camera = new Camera();
    const frames = (n: number) => {
      const fovs: number[] = [];
      for (let i = 0; i < n; i++) {
        system.update(world, { dt: DT, elapsedTime: 0, alpha: 1 } as never);
        rig.update(camera, sim.vehicle, position, DT);
        fovs.push(camera.fovDeg);
      }
      return fovs;
    };
    frames(120);
    if (glances) system.glanceAt(other, RIVAL_LOOK);
    const fovs = frames(70);
    return { fovs, target: { ...camera.target }, rig };
  };

  test('zooms in, and leaves the view just as it would have been', () => {
    const plain = drive(false, false);
    const look = drive(false, true);
    expect(Math.min(...look.fovs)).toBeCloseTo(plain.fovs[0] - RIVAL_LOOK.zoomDeg, 0);
    expect(look.rig.glance).toBeNull();
    expect(look.fovs.at(-1)!).toBeCloseTo(plain.fovs.at(-1)!, 6);
    expect(look.target.x).toBeCloseTo(plain.target.x, 6);
    expect(look.target.z).toBeCloseTo(plain.target.z, 6);
  }, 20_000);

  test('does not move the camera of somebody who wants less motion', () => {
    expect(drive(true, true).fovs).toEqual(drive(true, false).fovs);
  }, 20_000);
});

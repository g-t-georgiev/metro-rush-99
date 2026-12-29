import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { PlayerVehicleComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { BoostLookSystem, easeBlur } from '../src/ecs/boostLookSystem';
import { CameraRigComponent } from '../src/ecs/presentationComponents';
import { NO_SPEED_BLUR, type SpeedBlur } from '../src/engine/postProcess';
import { ChaseCameraController } from '../src/game/chaseCamera';
import { BOOST_LOOK } from '../src/game/content/boostLook';

const DT = 1 / 60;
const LOOK = BOOST_LOOK.nitro;

function setUp(lessMotion = false) {
  const sim = new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const world = new ECSWorld();
  const camera = new ChaseCameraController();
  world.addComponent(world.createEntity(), PlayerVehicleComponent, sim.ecs.requireComponent(sim.ecs.query(PlayerVehicleComponent)[0], PlayerVehicleComponent));
  world.addComponent(world.query(PlayerVehicleComponent)[0], CameraRigComponent, new CameraRigComponent(camera));
  const blur: SpeedBlur = { ...NO_SPEED_BLUR };
  const system = new BoostLookSystem(blur, BOOST_LOOK, () => lessMotion);
  const frames = (sec: number, each?: () => void) => {
    for (let i = 0; i < Math.round(sec * 60); i++) {
      each?.();
      system.update(world, { dt: DT, alpha: 1, elapsedTime: 0 });
    }
  };
  return { sim, car: sim.vehicle, camera, blur, system, frames };
}

describe('what nitro looks like', () => {
  test('the blur comes and goes smoothly, never all at once', () => {
    const { car, blur, frames, camera } = setUp();
    const seen: number[] = [];
    frames(0.5, () => seen.push(blur.amount));
    expect(blur.amount).toBe(0);
    car.isNitroActive = true;
    frames(LOOK.blur.inSec + 0.05, () => seen.push(blur.amount));
    expect(blur.amount).toBe(1);
    expect(camera.boosting).toBe(true);
    car.isNitroActive = false;
    frames(LOOK.blur.outSec + 0.05, () => seen.push(blur.amount));
    expect(blur.amount).toBe(0);
    expect(camera.boosting).toBe(false);
    for (let i = 1; i < seen.length; i++) expect(Math.abs(seen[i] - seen[i - 1])).toBeLessThan(0.12);
    expect(easeBlur(0.5, true, 10, LOOK.blur)).toBe(1);
  });

  test('none with reduced motion; the boost itself still shows and sounds', () => {
    const { car, blur, system, frames } = setUp(true);
    car.isNitroActive = true;
    frames(1);
    expect(blur.amount).toBe(0);
    expect(system.lit).toBe(true);
  });

  test('held on an empty tank it goes out once, without flickering', () => {
    const { sim, system, frames } = setUp();
    let changes = 0;
    let was = false;
    let caught = 0;
    frames(9, () => {
      sim.setPlayerInput({ throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: true });
      sim.step(DT);
      if (sim.vehicle.isNitroActive && !system.lit && sim.elapsedTime > 2) caught++;
      if (system.lit !== was) changes++;
      was = system.lit;
    });
    // The car itself does catch and lose it again and again.
    expect(caught).toBeGreaterThan(5);
    expect(changes).toBe(2);
    expect(system.lit).toBe(false);
  }, 30_000);
});

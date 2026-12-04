import { ECSWorld, System, SystemContext } from '@metro/shared';
import { quat, vec3 } from '../engine/math';
import { stepDynamicProps } from '../engine/physics';
import { PlayerVehicleComponent, TransformComponent, VehicleInputComponent } from './components';
import { CityResource, MissionResource } from './resources';

/*
 * The fixed-step systems every simulation runs, on the client and on the
 * game server: the player's car, the breakable props and the mission.
 * Nothing here draws, plays sound, reads devices or talks to the network.
 */

export class VehiclePhysicsSystem extends System {
  public readonly name = 'VehiclePhysicsSystem';
  /**
   * Runs at the start of every physics step, after the input systems have
   * set this step's controls: the client's prediction records them here.
   */
  public beforeStep: (() => void) | null = null;

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    if (!cityRes) return;
    const { city } = cityRes;
    this.beforeStep?.();

    city.updateDynamicWorld(ctx.elapsedTime);

    const carEntities = world.query(PlayerVehicleComponent, VehicleInputComponent, TransformComponent);
    for (let i = 0; i < carEntities.length; i++) {
      const id = carEntities[i];
      const car = world.requireComponent(id, PlayerVehicleComponent);
      const input = world.requireComponent(id, VehicleInputComponent);
      const tf = world.requireComponent(id, TransformComponent);

      car.vehicle.step(
        input.inputs,
        city.spatialGrid,
        city.propGrid,
        city.halfExtent,
        ctx.dt,
        city.getSurfaceAt,
      );

      vec3.copy(tf.prevPosition, car.vehicle.prevPosition);
      vec3.copy(tf.position, car.vehicle.position);
      quat.copy(tf.prevRotation, car.vehicle.prevRotation);
      quat.copy(tf.rotation, car.vehicle.rotation);
    }
  }
}

export class PropSimulationSystem extends System {
  public readonly name = 'PropSimulationSystem';

  public update(world: ECSWorld, ctx: SystemContext): void {
    const cityRes = world.getResource(CityResource);
    if (!cityRes) return;
    stepDynamicProps(cityRes.city.props, cityRes.city.halfExtent, ctx.dt);
    cityRes.city.propGrid.rebuild();
  }
}

/** Steps the current mission (timer, checkpoints, laps, smash count) from the player's car. */
export class MissionSystem extends System {
  public readonly name = 'MissionSystem';
  public override readonly phase = 'gameplay' as const;
  private readonly forwardTmp = vec3.create();

  public update(world: ECSWorld, ctx: SystemContext): void {
    const players = world.query(PlayerVehicleComponent);
    const missions = world.getResource(MissionResource);
    if (players.length === 0 || !missions) return;

    const { vehicle } = world.requireComponent(players[0], PlayerVehicleComponent);
    quat.getForward(this.forwardTmp, vehicle.rotation);
    const input = world.getComponent(players[0], VehicleInputComponent);
    const playerStarted =
      (input !== undefined && input.inputs.throttle > 0.05) || Math.abs(vehicle.forwardSpeedMs) > 1.5;
    missions.manager.step(
      vehicle.position,
      this.forwardTmp,
      vehicle.propsSmashed,
      ctx.dt,
      playerStarted,
      vehicle.disabledTimer > 0,
    );
  }
}

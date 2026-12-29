import { type ECSWorld, System } from '@metro/shared';
import type { StaticCollider } from '../../engine/physics';
import { clearSpot } from '../../game/pedestrianRules';
import { PedestrianBrainComponent, PlayerVehicleComponent } from '../components';
import { CityResource } from '../resources';
import { HazardField } from './hazards';
import { pointInsideWallOrWater } from './walls';

/**
 * A crash can shove a car aside after everybody has already moved out of its
 * way for this step. So once the collisions are done, whoever a vehicle now
 * stands on is moved to the nearest place beside it: nobody is ever run over.
 */
export class PedestrianClearSystem extends System {
  public readonly name = 'PedestrianClearSystem';
  public override readonly phase = 'collision';
  private readonly field = new HazardField();
  private readonly walls: StaticCollider[] = [];

  public update(world: ECSWorld): void {
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return;
    const city = world.getResource(CityResource)?.city;
    const isBlocked = city ? (x: number, z: number) => pointInsideWallOrWater(city, x, z, this.walls) : undefined;
    this.field.gather(world, world.requireComponent(players[0], PlayerVehicleComponent), 1);
    for (const id of world.query(PedestrianBrainComponent)) {
      const ped = world.requireComponent(id, PedestrianBrainComponent);
      const to = clearSpot(ped.position.x, ped.position.z, this.field.near(ped.position.x, ped.position.z), isBlocked);
      if (!to) continue;
      ped.position.x = to.x;
      ped.position.z = to.z;
      ped.touchingWall = true;
    }
  }
}

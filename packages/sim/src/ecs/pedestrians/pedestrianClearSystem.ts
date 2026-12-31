import { type ECSWorld, type EntityId, System } from '@metro/shared';
import { flatLength } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import { NearbyIndex } from '../../game/nearbyIndex';
import { clearSpot, isOn, SLIP_MIN_MS } from '../../game/pedestrianRules';
import { PedestrianBrainComponent, PlayerVehicleComponent } from '../components';
import { CityResource } from '../resources';
import { isAbout } from '../walkersNear';
import { type Hazard, HazardField } from './hazards';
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
  private readonly moving = new NearbyIndex<Hazard>();
  private readonly hit = new Set<number>();

  public update(world: ECSWorld): void {
    const players = world.query(PlayerVehicleComponent);
    if (players.length === 0) return;
    const city = world.getResource(CityResource)?.city;
    const isBlocked = city ? (x: number, z: number) => pointInsideWallOrWater(city, x, z, this.walls) : undefined;
    this.field.gather(world, world.requireComponent(players[0], PlayerVehicleComponent), 1);
    const ids = world.query(PedestrianBrainComponent);
    this.findHit(world, ids);
    for (const i of this.hit) {
      const ped = world.requireComponent(ids[i], PedestrianBrainComponent);
      const to = clearSpot(ped.position.x, ped.position.z, this.field.vehicles, isBlocked);
      if (!to) continue;
      ped.position.x = to.x;
      ped.position.z = to.z;
      ped.touchingWall = true;
    }
  }

  /** Whom a moving vehicle stands on. */
  private findHit(world: ECSWorld, ids: readonly EntityId[]): void {
    this.hit.clear();
    this.moving.clear();
    // Each is filed only where its own body reaches: mostly one square, and most people have none in theirs.
    for (const h of this.field.vehicles) if (flatLength(h.vx, h.vz) >= SLIP_MIN_MS) this.moving.add(h.x, h.z, h, h.halfWidth + h.halfLength);
    for (let i = 0; i < ids.length; i++) {
      if (!isAbout(world, ids[i])) continue;
      const { x, z } = world.requireComponent(ids[i], PedestrianBrainComponent).position;
      for (const h of this.moving.near(x, z)) if (isOn(x, z, h, 0)) this.hit.add(i);
    }
  }
}

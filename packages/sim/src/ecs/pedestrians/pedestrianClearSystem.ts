import { type ECSWorld, type EntityId, System } from '@metro/shared';
import { flatLength } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import { clearSpot, isOn, SLIP_MIN_MS } from '../../game/pedestrianRules';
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
  /** Where everybody is, packed: each moving vehicle is held against all of them. */
  private at = new Float64Array(0);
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
    if (this.at.length < ids.length * 2) this.at = new Float64Array(ids.length * 2);
    const { at } = this;
    for (let i = 0; i < ids.length; i++) {
      const { position } = world.requireComponent(ids[i], PedestrianBrainComponent);
      at[i * 2] = position.x;
      at[i * 2 + 1] = position.z;
    }
    for (const h of this.field.vehicles) {
      if (flatLength(h.vx, h.vz) < SLIP_MIN_MS) continue;
      const reach = h.halfWidth + h.halfLength;
      const { x, z } = h;
      for (let i = 0; i < ids.length; i++) {
        const dx = at[i * 2] - x;
        if (dx > reach || dx < -reach) continue;
        const dz = at[i * 2 + 1] - z;
        if (dz <= reach && dz >= -reach && isOn(at[i * 2], at[i * 2 + 1], h, 0)) this.hit.add(i);
      }
    }
  }
}

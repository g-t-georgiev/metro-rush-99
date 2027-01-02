import type { ECSWorld } from '@metro/shared';
import { flatLength } from '../../engine/math';
import type { RaycastVehicle } from '../../engine/physics';
import type { TrafficObstacle } from '../../game/trafficRules';
import { vehicleHeading } from '../../sim/aiDriver';
import type { DynamicObstacle } from '../../sim/overtakeAvoidance';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, PedestrianBrainComponent, SteeringComponent } from '../components';

/** The player's car among the others. */
export const PLAYER_CAR = -1;
const HALF_LENGTH_M = 2.2;
const HALF_WIDTH_M = 1;

/** A car as every other driver sees it. */
export interface RoadCar extends DynamicObstacle, TrafficObstacle {
  y: number;
  speedMs: number;
  halfLength: number;
  halfWidth: number;
  parked: boolean;
}

/**
 * All cars on the road as they are at this moment: the one list that traffic,
 * police, race rivals and street racers go by. Each system looks anew when its
 * turn comes, as the one before may have put a car somewhere else. The cars are
 * the same objects from step to step: read them, and never hold on to one.
 */
export class CarsOnRoad {
  public readonly all: RoadCar[] = [];
  /** By entity; the player's is `PLAYER_CAR`. */
  public readonly byId = new Map<number, RoadCar>();
  private readonly pool: RoadCar[] = [];

  /** Looks at everybody who drives now, the player's car first where it is given. */
  public collect(world: ECSWorld, player?: RaycastVehicle): void {
    this.all.length = 0;
    this.byId.clear();
    if (player) {
      const { position, velocity, config: { halfLength, halfWidth } } = player;
      this.add(PLAYER_CAR, position, velocity, vehicleHeading(player), Math.max(1.5, (halfLength + halfWidth) * 0.52), halfLength, halfWidth);
    }
    for (const id of world.query(KinematicBodyComponent, SteeringComponent, ActiveComponent)) {
      if (!world.requireComponent(id, ActiveComponent).active || world.hasComponent(id, PedestrianBrainComponent)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const car = this.add(id, body.position, body.velocity, body.headingRad, body.radius, body.halfLength ?? HALF_LENGTH_M, body.halfWidth ?? HALF_WIDTH_M);
      const curb = world.getComponent(id, ParkedCarComponent);
      car.parked = curb !== undefined && curb.parked && !curb.knocked;
    }
  }

  /**
   * Writes the cars to `out` that are within `reachM` of (x, z) either way, or could be in `sec`, in the order of `all`:
   * what one driver has to look at, whatever it then asks about them.
   */
  public near(x: number, z: number, reachM: number, sec: number, out: RoadCar[]): readonly RoadCar[] {
    out.length = 0;
    for (const car of this.all) {
      const reach = reachM + car.speedMs * sec;
      if (Math.abs(car.x - x) <= reach && Math.abs(car.z - z) <= reach) out.push(car);
    }
    return out;
  }

  private add(id: number, at: Readonly<{ x: number; y: number; z: number }>, going: Readonly<{ x: number; z: number }>, headingRad: number, radius: number, halfLength: number, halfWidth: number): RoadCar {
    const car = (this.pool[this.all.length] ??= { id: 0, x: 0, y: 0, z: 0, vx: 0, vz: 0, radius: 0, headingRad: 0, speedMs: 0, halfLength: 0, halfWidth: 0, parked: false, racing: false });
    [car.id, car.x, car.y, car.z, car.vx, car.vz, car.radius, car.headingRad] = [id, at.x, at.y, at.z, going.x, going.z, radius, headingRad];
    [car.speedMs, car.halfLength, car.halfWidth, car.parked, car.racing] = [flatLength(going.x, going.z), halfLength, halfWidth, false, false];
    this.all.push(car);
    this.byId.set(id, car);
    return car;
  }
}

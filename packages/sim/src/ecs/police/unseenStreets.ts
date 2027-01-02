import { flatLength } from '../../engine/math';
import { putCar } from '../putCar';
import { ECSWorld, EntityId } from '@metro/shared';
import type { StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { pickCatchUpSpot, PatrolPose } from '../../game/policeTactics';
import type { PoliceReason } from '../../game/policeOrders';
import { isSpotVisibleToPlayer } from '../../game/trafficBubble';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../components';
import type { PoliceControlRoom } from './policeControlRoom';
import type { PoliceState } from './policeState';

/** Puts police cars on streets near the player, and never where the player could see it happen. */
export class UnseenStreets {
  private tries = 0;
  private readonly sightScratch: StaticCollider[] = [];

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  /** Whether the player could see something at `at`. */
  public seen(city: CitySim, player: { x: number; z: number }, at: { x: number; z: number }): boolean {
    return isSpotVisibleToPlayer(city, this.state.frustum, player.x, player.z, at.x, at.z, this.sightScratch);
  }

  /** A free junction out of sight, behind the player or to the side; null when there is none. */
  public spot(world: ECSWorld, city: CitySim, player: { x: number; y: number; z: number }, velocity: { x: number; z: number }, minM: number, maxM: number, aheadDot?: number): PatrolPose | null {
    return pickCatchUpSpot(city.roadGraph.nodes, player, velocity, minM, maxM, this.tries++, this.isFree(world, city, player), aheadDot);
  }

  /** Tells whether a place is out of sight with no car near it. */
  public isFree(world: ECSWorld, city: CitySim, player: { x: number; y: number; z: number }): (x: number, z: number) => boolean {
    const cars = world
      .query(KinematicBodyComponent)
      .filter((id) => world.getComponent(id, ActiveComponent)?.active !== false)
      .map((id) => world.requireComponent(id, KinematicBodyComponent).body.position);
    const { clearM } = this.state.tuning.catchUp;
    return (x, z) => !cars.some((c) => flatLength(c.x - x, c.z - z) < clearM) && !this.seen(city, player, { x, z });
  }

  /** Puts a car there, already going at `speedMs`. */
  public place(kin: KinematicBodyComponent, spot: PatrolPose, speedMs: number): void {
    putCar(kin, spot, speedMs);
  }

  /** The same for one that is after the player from there on. */
  public join(world: ECSWorld, id: EntityId, why: PoliceReason, spot: PatrolPose, speedMs: number): void {
    const brain = world.requireComponent(id, PoliceBrainComponent);
    brain.behindSec = 0;
    brain.route.length = 0;
    brain.replanSec = 0;
    brain.sightCheckSec = 0;
    this.place(world.requireComponent(id, KinematicBodyComponent), spot, speedMs);
    this.control.order(world, id, 'chase', why);
  }
}

import { ECSWorld } from '@metro/shared';
import { vec3 } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { pickCatchUpSpot, PatrolPose } from '../../game/policeTactics';
import { isSpotVisibleToPlayer } from '../../game/trafficBubble';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../components';
import type { PoliceState } from './policeState';

/** Puts police cars on streets near the player, and never where the player could see it happen. */
export class UnseenStreets {
  private tries = 0;
  private readonly sightScratch: StaticCollider[] = [];

  constructor(private readonly state: PoliceState) {}

  /** Whether the player could see something at `at`. */
  public seen(city: CitySim, player: { x: number; z: number }, at: { x: number; z: number }): boolean {
    return isSpotVisibleToPlayer(city, this.state.frustum, player.x, player.z, at.x, at.z, this.sightScratch);
  }

  /** A free junction out of sight, behind the player or to the side; null when there is none. */
  public spot(world: ECSWorld, city: CitySim, player: { x: number; y: number; z: number }, velocity: { x: number; z: number }, minM: number, maxM: number, aheadDot?: number): PatrolPose | null {
    const cars = world
      .query(KinematicBodyComponent)
      .filter((id) => world.getComponent(id, ActiveComponent)?.active !== false)
      .map((id) => world.requireComponent(id, KinematicBodyComponent).body.position);
    const { clearM } = this.state.tuning.catchUp;
    return pickCatchUpSpot(city.roadGraph.nodes, player, velocity, minM, maxM, this.tries++, (x, z) => {
      return !cars.some((c) => Math.hypot(c.x - x, c.z - z) < clearM) && !this.seen(city, player, { x, z });
    }, aheadDot);
  }

  /** Puts a car there, already going at `speedMs`. */
  public place(kin: KinematicBodyComponent, spot: PatrolPose, speedMs: number): void {
    const { body } = kin;
    vec3.set(body.position, spot.x, spot.y + (body.rideHeight ?? 0.65), spot.z);
    vec3.set(body.velocity, -Math.sin(spot.headingRad) * speedMs, 0, -Math.cos(spot.headingRad) * speedMs);
    body.headingRad = spot.headingRad;
    body.stunTimer = 0;
    kin.reverseSec = 0;
    kin.wedgedSec = 0;
    kin.capturePrev();
  }

  /** The same for one that is after the player from there on. */
  public join(brain: PoliceBrainComponent, kin: KinematicBodyComponent, spot: PatrolPose, speedMs: number): void {
    brain.chasing = true;
    brain.behindSec = 0;
    brain.route.length = 0;
    brain.replanSec = 0;
    brain.sightCheckSec = 0;
    this.place(kin, spot, speedMs);
  }
}

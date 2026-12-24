import { ECSWorld, System, SystemContext } from '@metro/shared';
import { vec3 } from '../engine/math';
import type { StaticCollider } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import { pickCatchUpSpot, PatrolPose } from '../game/policeTactics';
import { isSpotVisibleToPlayer } from '../game/trafficBubble';
import type { PolicePursuitSystem } from './police/policePursuitSystem';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent } from './components';
import { CityResource } from './resources';

/** With nowhere to put a car right now, look again after this long. */
const RETRY_SEC = 1;

/**
 * Brings police cars back into play, always out of the player's sight: one
 * that fell far behind in a chase joins it again from a street nearby (or
 * leaves it, if enough others are on the player), a
 * patrol car makes up the numbers when a chase is short of cars and none is
 * near enough to be called (PoliceDispatchSystem), and a
 * wrecked one stays where it stopped until nobody looks, then is back on
 * patrol, repaired. Runs before PolicePursuitSystem.
 */
export class PoliceRecoverySystem extends System {
  public readonly name = 'PoliceRecoverySystem';
  private waitSec = 0;
  private tries = 0;
  private readonly sightScratch: StaticCollider[] = [];

  constructor(private readonly police: PolicePursuitSystem) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const city = world.getResource(CityResource)?.city;
    const players = world.query(PlayerVehicleComponent);
    if (!city || players.length === 0) return;
    const { position: at, velocity } = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;
    this.waitSec = Math.max(0, this.waitSec - ctx.dt);
    const { police } = this;
    const { catchUp, wreck } = police.tuning;
    // They only catch up with a player one of them sees, and an escape is a matter of outrunning them.
    const mayCatchUp = police.enabled && police.anyChasing && !police.searching && !police.escape && !police.arresting;

    const cops = world.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent);
    let onIt = 0;
    const enough = police.wantedCars;
    const near = cops.filter((id) => {
      if (!world.requireComponent(id, PoliceBrainComponent).chasing) return false;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      return Math.hypot(position.x - at.x, position.z - at.z) <= catchUp.fromM;
    }).length;
    let idle = -1;
    for (const id of cops) {
      const brain = world.requireComponent(id, PoliceBrainComponent);
      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body, vehicle } = kin;
      if (vehicle && vehicle.disabledTimer > 0 && !brain.wrecked) {
        brain.wrecked = true;
        brain.wreckedSec = 0;
      }
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const dist = Math.hypot(body.position.x - at.x, body.position.z - at.z);
      if (brain.wrecked) {
        brain.wreckedSec += ctx.dt;
        // It would mend itself where it stands.
        if (vehicle) vehicle.disabledTimer = Math.max(vehicle.disabledTimer, 1);
        if (brain.wreckedSec < wreck.staySec || this.waitSec > 0 || this.seen(city, at, body.position)) continue;
        const spot = this.spot(world, city, at, velocity, wreck.minM, wreck.maxM);
        if (!spot) continue;
        vehicle?.repairAll();
        brain.wrecked = false;
        brain.offRoute = true;
        this.place(kin, spot, 0);
        continue;
      }
      if (brain.chasing) onIt++;
      else if (!brain.roadblock && idle < 0 && !this.seen(city, at, body.position)) idle = id;
      brain.behindSec = mayCatchUp && brain.chasing && !brain.roadblock && dist > catchUp.fromM ? brain.behindSec + ctx.dt : 0;
      if (brain.behindSec < catchUp.afterSec || this.waitSec > 0 || this.seen(city, at, body.position)) continue;
      if (near >= enough) {
        // The others manage without it.
        brain.chasing = false;
        brain.heatTimer = 0;
        brain.behindSec = 0;
        onIt--;
        continue;
      }
      const spot = this.spot(world, city, at, velocity, catchUp.minM, catchUp.maxM);
      if (!spot) continue;
      this.join(brain, kin, spot);
    }

    if (!mayCatchUp || !police.shortOfCars || onIt >= enough || idle < 0 || this.waitSec > 0) return;
    const spot = this.spot(world, city, at, velocity, catchUp.minM, catchUp.maxM);
    if (!spot) return;
    this.join(world.requireComponent(idle, PoliceBrainComponent), world.requireComponent(idle, KinematicBodyComponent), spot);
    police.state.calls.push({ kind: 'sent', x: spot.x, z: spot.z });
  }

  /** Puts a cop on a street near the chase, already after the player. */
  private join(brain: PoliceBrainComponent, kin: KinematicBodyComponent, spot: PatrolPose): void {
    brain.chasing = true;
    brain.behindSec = 0;
    brain.route.length = 0;
    brain.replanSec = 0;
    brain.sightCheckSec = 0;
    const { speedMs, againSec } = this.police.tuning.catchUp;
    this.place(kin, spot, speedMs);
    this.waitSec = againSec;
  }

  private seen(city: CitySim, player: { x: number; z: number }, at: { x: number; z: number }): boolean {
    return isSpotVisibleToPlayer(city, this.police.frustum, player.x, player.z, at.x, at.z, this.sightScratch);
  }

  /** A free junction out of sight, behind the player or to the side; null (and a short wait) when there is none. */
  private spot(world: ECSWorld, city: CitySim, player: { x: number; y: number; z: number }, velocity: { x: number; z: number }, minM: number, maxM: number): PatrolPose | null {
    const cars = world
      .query(KinematicBodyComponent)
      .filter((id) => world.getComponent(id, ActiveComponent)?.active !== false)
      .map((id) => world.requireComponent(id, KinematicBodyComponent).body.position);
    const { clearM } = this.police.tuning.catchUp;
    const spot = pickCatchUpSpot(city.roadGraph.nodes, player, velocity, minM, maxM, this.tries++, (x, z) => {
      return !cars.some((c) => Math.hypot(c.x - x, c.z - z) < clearM) && !this.seen(city, player, { x, z });
    });
    if (!spot) this.waitSec = RETRY_SEC;
    return spot;
  }

  private place(kin: KinematicBodyComponent, spot: PatrolPose, speedMs: number): void {
    const { body } = kin;
    vec3.set(body.position, spot.x, spot.y + (body.rideHeight ?? 0.65), spot.z);
    vec3.set(body.velocity, -Math.sin(spot.headingRad) * speedMs, 0, -Math.cos(spot.headingRad) * speedMs);
    body.headingRad = spot.headingRad;
    body.stunTimer = 0;
    kin.reverseSec = 0;
    kin.wedgedSec = 0;
    kin.capturePrev();
  }
}

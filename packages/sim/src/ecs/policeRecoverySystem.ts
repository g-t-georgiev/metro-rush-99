import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { Vec3, vec3 } from '../engine/math';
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
  /** How many of an escape's cops are still to be put near the player. */
  private toCome = 0;
  private tries = 0;
  /** How many cars are still to be put near a player who is about to be hunted, and whether that has begun. */
  private toHunt = 0;
  private huntNear = false;
  private readonly sightScratch: StaticCollider[] = [];

  constructor(private readonly police: PolicePursuitSystem) {
    super();
  }

  /**
   * An escape that begins on the road, with no start line to wait behind: its
   * first `cars` cops come from streets near the player, one soon after the other.
   */
  public comeFromAround(cars: number): void {
    this.toCome = cars;
    this.waitSec = 0;
  }

  /** How many of them are still to come: a rewind puts that back. */
  public get stillToCome(): number {
    return this.toCome;
  }

  public set stillToCome(cars: number) {
    this.toCome = cars;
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
    const escape = police.escapeNow(world);
    const mayCatchUp = police.enabled && police.anyChasing && !police.searching && !escape && !police.arresting;

    const cops = world.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent);
    if (!escape) this.toCome = 0;
    else if (this.waitSec === 0) this.bringOne(world, city, cops, escape, at, velocity);
    this.bringHunters(world, city, cops, at, velocity);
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

  /** Just before a hunt begins its cars are put on streets near the player, one a step. */
  private bringHunters(world: ECSWorld, city: CitySim, cops: readonly EntityId[], at: Vec3, velocity: Vec3): void {
    const { police } = this;
    const { cars, bringSec, startM, speedMs } = police.tuning.hunt;
    const { huntInSec } = police.state.step;
    const soon = huntInSec <= bringSec;
    if (soon && !this.huntNear) this.toHunt = cars;
    this.huntNear = soon;
    if (!soon || police.anyChasing) this.toHunt = 0;
    if (this.toHunt === 0 || this.waitSec > 0) return;
    const [minM, maxM] = startM;
    const near = (id: EntityId) => {
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      return Math.hypot(position.x - at.x, position.z - at.z) <= maxM;
    };
    const free = cops.filter((id) => {
      const { wrecked, roadblock } = world.requireComponent(id, PoliceBrainComponent);
      return !wrecked && !roadblock && world.requireComponent(id, ActiveComponent).active;
    });
    const id = free.filter(near).length >= cars ? undefined : free.find((c) => !near(c) && !this.seen(city, at, world.requireComponent(c, KinematicBodyComponent).body.position));
    if (id === undefined) {
      this.toHunt = 0;
      return;
    }
    const spot = this.spot(world, city, at, velocity, minM, maxM);
    if (!spot) return;
    world.requireComponent(id, PoliceBrainComponent).offRoute = true;
    this.place(world.requireComponent(id, KinematicBodyComponent), spot, speedMs);
    this.toHunt--;
  }

  /**
   * The next cop of an escape: one near enough or in view comes from where it is,
   * any other from a street out of sight. Until one of them sees the player,
   * those left behind are brought again.
   */
  private bringOne(world: ECSWorld, city: CitySim, cops: readonly EntityId[], escape: { copCount: number; toldSec: number }, at: Vec3, velocity: Vec3): void {
    const { hiddenSec, onRoad } = this.police.tuning.escape;
    const away = (id: EntityId) => {
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      return Math.hypot(position.x - at.x, position.z - at.z);
    };
    const first = this.toCome > 0;
    const id = first ? cops[this.toCome - 1] : escape.toldSec > 0 ? cops.slice(0, escape.copCount).find((c) => away(c) > onRoad.maxM && !this.seen(city, at, world.requireComponent(c, KinematicBodyComponent).body.position)) : undefined;
    if (id === undefined) return;
    const brain = world.requireComponent(id, PoliceBrainComponent);
    const kin = world.requireComponent(id, KinematicBodyComponent);
    const { position } = kin.body;
    const there = world.requireComponent(id, ActiveComponent).active && !brain.wrecked;
    if (!there || (away(id) > onRoad.maxM && !this.seen(city, at, position))) {
      // A wreck in view stays one.
      const spot = brain.wrecked && this.seen(city, at, position) ? null : this.spot(world, city, at, velocity, onRoad.minM, onRoad.maxM);
      if (!spot) {
        this.waitSec = RETRY_SEC;
        return;
      }
      if (brain.wrecked) {
        kin.vehicle?.repairAll();
        brain.wrecked = false;
      }
      world.requireComponent(id, ActiveComponent).active = true;
      this.join(brain, kin, spot, onRoad.speedMs);
      this.waitSec = onRoad.nextSec;
    }
    brain.chasing = true;
    brain.roadblock = false;
    brain.heatTimer = hiddenSec;
    if (first) this.toCome--;
  }

  /** Puts a cop on a street near the chase, already after the player. */
  private join(brain: PoliceBrainComponent, kin: KinematicBodyComponent, spot: PatrolPose, speedMs = this.police.tuning.catchUp.speedMs): void {
    brain.chasing = true;
    brain.behindSec = 0;
    brain.route.length = 0;
    brain.replanSec = 0;
    brain.sightCheckSec = 0;
    this.place(kin, spot, speedMs);
    this.waitSec = this.police.tuning.catchUp.againSec;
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

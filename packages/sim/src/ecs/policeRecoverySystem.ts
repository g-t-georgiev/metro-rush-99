import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { Vec3 } from '../engine/math';
import type { CitySim } from '../game/citySim';
import type { PoliceReason } from '../game/policeOrders';
import type { PatrolPose } from '../game/policeTactics';
import type { PolicePursuitSystem } from './police/policePursuitSystem';
import { UnseenStreets } from './police/unseenStreets';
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
  /** How many cars are still to be put near a player who is about to be hunted, and whether that has begun. */
  private toHunt = 0;
  private huntNear = false;
  private readonly streets: UnseenStreets;

  constructor(private readonly police: PolicePursuitSystem) {
    super();
    this.streets = new UnseenStreets(police.state, police.control);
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
        police.control.report(world, 'wrecked', body.position, id);
      }
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const dist = Math.hypot(body.position.x - at.x, body.position.z - at.z);
      if (brain.wrecked) {
        brain.wreckedSec += ctx.dt;
        // It would mend itself where it stands.
        if (vehicle) vehicle.disabledTimer = Math.max(vehicle.disabledTimer, 1);
        // The special ones do not come back as if nothing had happened (PoliceReserveSystem).
        if (brain.reserve || brain.wreckedSec < wreck.staySec || this.waitSec > 0 || this.streets.seen(city, at, body.position)) continue;
        const spot = this.spot(world, city, at, velocity, wreck.minM, wreck.maxM);
        if (!spot) continue;
        vehicle?.repairAll();
        brain.wrecked = false;
        brain.offRoute = true;
        this.streets.place(kin, spot, 0);
        continue;
      }
      if (brain.chasing) onIt++;
      else if (!brain.roadblock && !brain.reserve && idle < 0 && !this.streets.seen(city, at, body.position)) idle = id;
      brain.behindSec = mayCatchUp && brain.chasing && !brain.roadblock && dist > catchUp.fromM ? brain.behindSec + ctx.dt : 0;
      if (brain.behindSec < catchUp.afterSec || this.waitSec > 0 || this.streets.seen(city, at, body.position)) continue;
      if (near >= enough) {
        // The others manage without it.
        police.control.endChase(world, id, 'enough');
        brain.heatTimer = 0;
        brain.behindSec = 0;
        onIt--;
        continue;
      }
      const spot = this.spot(world, city, at, velocity, catchUp.minM, catchUp.maxM);
      if (!spot) continue;
      this.join(world, id, spot);
    }

    if (!mayCatchUp || !police.shortOfCars || onIt >= enough || idle < 0 || this.waitSec > 0) return;
    const spot = this.spot(world, city, at, velocity, catchUp.minM, catchUp.maxM);
    if (!spot) return;
    this.join(world, idle, spot);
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
      const { wrecked, roadblock, reserve } = world.requireComponent(id, PoliceBrainComponent);
      return !wrecked && !roadblock && !reserve && world.requireComponent(id, ActiveComponent).active;
    });
    const id = free.filter(near).length >= cars ? undefined : free.find((c) => !near(c) && !this.streets.seen(city, at, world.requireComponent(c, KinematicBodyComponent).body.position));
    if (id === undefined) {
      this.toHunt = 0;
      return;
    }
    const spot = this.spot(world, city, at, velocity, minM, maxM);
    if (!spot) return;
    world.requireComponent(id, PoliceBrainComponent).offRoute = true;
    this.streets.place(world.requireComponent(id, KinematicBodyComponent), spot, speedMs);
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
    const id = first ? cops[this.toCome - 1] : escape.toldSec > 0 ? cops.slice(0, escape.copCount).find((c) => away(c) > onRoad.maxM && !this.streets.seen(city, at, world.requireComponent(c, KinematicBodyComponent).body.position)) : undefined;
    if (id === undefined) return;
    const brain = world.requireComponent(id, PoliceBrainComponent);
    const kin = world.requireComponent(id, KinematicBodyComponent);
    const { position } = kin.body;
    const there = world.requireComponent(id, ActiveComponent).active && !brain.wrecked;
    if (!there || (away(id) > onRoad.maxM && !this.streets.seen(city, at, position))) {
      // A wreck in view stays one.
      const spot = brain.wrecked && this.streets.seen(city, at, position) ? null : this.spot(world, city, at, velocity, onRoad.minM, onRoad.maxM);
      if (!spot) {
        this.waitSec = RETRY_SEC;
        return;
      }
      if (brain.wrecked) {
        kin.vehicle?.repairAll();
        brain.wrecked = false;
      }
      world.requireComponent(id, ActiveComponent).active = true;
      this.join(world, id, spot, 'escape', onRoad.speedMs);
      this.waitSec = onRoad.nextSec;
    }
    this.police.control.order(world, id, 'chase', 'escape');
    brain.heatTimer = hiddenSec;
    if (first) this.toCome--;
  }

  /** Puts a cop on a street near the chase, already after the player. */
  private join(world: ECSWorld, id: EntityId, spot: PatrolPose, why: PoliceReason = 'brought', speedMs = this.police.tuning.catchUp.speedMs): void {
    this.streets.join(world, id, why, spot, speedMs);
    this.waitSec = this.police.tuning.catchUp.againSec;
  }

  /** A free street out of sight; with none, a short wait. */
  private spot(world: ECSWorld, city: CitySim, player: Readonly<Vec3>, velocity: Readonly<Vec3>, minM: number, maxM: number): PatrolPose | null {
    const spot = this.streets.spot(world, city, player, velocity, minM, maxM);
    if (!spot) this.waitSec = RETRY_SEC;
    return spot;
  }
}

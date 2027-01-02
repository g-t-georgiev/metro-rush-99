import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { flatLength, Vec3 } from '../engine/math';
import type { CitySim } from '../game/citySim';
import type { PoliceReason } from '../game/policeOrders';
import type { PatrolPose } from '../game/policeTactics';
import { ASK_AGAIN_SEC } from './police/operators';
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
 * near enough to be called, and a
 * wrecked one stays where it stopped until nobody looks, then is back on
 * patrol, repaired. Which of them is BackupDesk's. Runs before PolicePursuitSystem.
 */
export class PoliceRecoverySystem extends System {
  public readonly name = 'PoliceRecoverySystem';
  private waitSec = 0;
  /** How many of an escape's cops are still to be put near the player. */
  private toCome = 0;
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
    const { backup } = police.control;
    const { catchUp, wreck } = police.tuning;
    const escape = police.escapeNow(world);

    const cops = world.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent);
    if (!escape) this.toCome = 0;
    else if (this.waitSec === 0) this.bringOne(world, city, cops, escape, at, velocity);
    this.bringHunters(world, city, cops, at, velocity);
    backup.count(world, cops, at, police.enabled && !escape);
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
      const dist = flatLength(body.position.x - at.x, body.position.z - at.z);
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
      if (!brain.chasing && !brain.roadblock && !brain.reserve && idle < 0 && !this.streets.seen(city, at, body.position)) idle = id;
      if (!backup.isBehind(brain, dist, ctx.dt) || this.waitSec > 0 || this.streets.seen(city, at, body.position)) continue;
      if (backup.isSpare(world, id)) continue;
      const ahead = this.aheadOf(world, city, at);
      const spot = ahead?.spot ?? this.spot(world, city, at, velocity, catchUp.minM, catchUp.maxM);
      if (!spot) continue;
      this.join(world, id, spot);
      if (ahead) police.control.intercepts.take(world, id, ahead.place);
    }

    if (!backup.needsMore() || idle < 0 || this.waitSec > 0) return;
    const ahead = this.aheadOf(world, city, at);
    const spot = ahead?.spot ?? this.spot(world, city, at, velocity, catchUp.minM, catchUp.maxM);
    if (!spot) return;
    if (!police.control.operators.take('car')) {
      this.waitSec = ASK_AGAIN_SEC;
      return;
    }
    this.join(world, idle, spot);
    if (ahead) police.control.intercepts.take(world, idle, ahead.place);
  }

  /** A side street ahead of the player from where a car can cut them off, if InterceptDesk wants one to. */
  private aheadOf(world: ECSWorld, city: CitySim, at: Readonly<Vec3>): ReturnType<PolicePursuitSystem['control']['intercepts']['sideStreet']> {
    return this.police.control.intercepts.sideStreet(world, city, this.streets.isFree(world, city, at));
  }

  /** Just before a hunt begins its cars are put on streets near the player, one a step. */
  private bringHunters(world: ECSWorld, city: CitySim, cops: readonly EntityId[], at: Vec3, velocity: Vec3): void {
    const { police } = this;
    const { backup } = police.control;
    if (!backup.huntIsShort() || this.waitSec > 0) return;
    const { startM: [minM, maxM], speedMs } = police.tuning.hunt;
    const id = backup.nextHunter(world, cops, at, (c) => this.streets.seen(city, at, world.requireComponent(c, KinematicBodyComponent).body.position));
    if (id === undefined) return;
    const spot = this.spot(world, city, at, velocity, minM, maxM);
    if (!spot) return;
    world.requireComponent(id, PoliceBrainComponent).offRoute = true;
    this.streets.place(world.requireComponent(id, KinematicBodyComponent), spot, speedMs);
    backup.hunterCame();
  }

  /**
   * The next cop of an escape: one near enough or in view comes from where it is,
   * any other from a street out of sight. Until one of them sees the player,
   * those left behind are brought again.
   */
  private bringOne(world: ECSWorld, city: CitySim, cops: readonly EntityId[], escape: { copCount: number; toldSec: number }, at: Vec3, velocity: Vec3): void {
    const { control: { backup }, tuning: { escape: { onRoad } } } = this.police;
    const seen = (c: EntityId) => this.streets.seen(city, at, world.requireComponent(c, KinematicBodyComponent).body.position);
    const first = this.toCome > 0;
    const id = backup.nextForEscape(world, cops, escape, this.toCome, at, seen);
    if (id === undefined) return;
    const brain = world.requireComponent(id, PoliceBrainComponent);
    const kin = world.requireComponent(id, KinematicBodyComponent);
    const there = world.requireComponent(id, ActiveComponent).active && !brain.wrecked;
    if (!there || (backup.isTooFar(world, id, at) && !seen(id))) {
      // A wreck in view stays one.
      const spot = brain.wrecked && seen(id) ? null : this.spot(world, city, at, velocity, onRoad.minM, onRoad.maxM);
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
    backup.joinEscape(world, id);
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

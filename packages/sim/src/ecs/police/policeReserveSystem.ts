import { atHeat } from '@metro/content';
import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import type { CitySim } from '../../game/citySim';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent } from '../components';
import { CityResource } from '../resources';
import type { PolicePursuitSystem } from './policePursuitSystem';
import { reserveUnit } from './policeState';
import { UnseenStreets } from './unseenStreets';

/** With nowhere to put a car right now, look again after this long. */
const RETRY_SEC = 1;

/**
 * The special police cars, heavier or faster than the rest, which only a hot
 * chase brings out (`reserve` in the police tuning). They wait switched off,
 * join the chase from streets nearby and go again once it is over, always out
 * of the player's sight. Runs before PolicePursuitSystem.
 */
export class PoliceReserveSystem extends System {
  public readonly name = 'PoliceReserveSystem';
  /** Seconds until the next one may come. */
  private waitSec = 0;
  private readonly streets: UnseenStreets;

  constructor(private readonly police: PolicePursuitSystem) {
    super();
    this.streets = new UnseenStreets(police.state);
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    this.waitSec = Math.max(0, this.waitSec - ctx.dt);
    const city = world.getResource(CityResource)?.city;
    const players = world.query(PlayerVehicleComponent);
    if (!city || players.length === 0) return;
    const { position: at } = world.requireComponent(players[0], PlayerVehicleComponent).vehicle;
    const out = new Map<string, number>();
    const waiting: EntityId[] = [];
    for (const id of world.query(PoliceBrainComponent, KinematicBodyComponent, ActiveComponent)) {
      const brain = world.requireComponent(id, PoliceBrainComponent);
      if (!brain.reserve) continue;
      const active = world.requireComponent(id, ActiveComponent);
      const { body, vehicle } = world.requireComponent(id, KinematicBodyComponent);
      if (active.active && this.isDone(brain) && !this.streets.seen(city, at, body.position)) {
        active.active = false;
        vehicle?.repairAll();
        brain.wrecked = false;
        brain.wreckedSec = 0;
        brain.offRoute = true;
      }
      if (!active.active) waiting.push(id);
      // A wreck counts until it is gone, or each one stopped would bring the next at once.
      else out.set(brain.reserve, (out.get(brain.reserve) ?? 0) + 1);
    }
    if (this.waitSec === 0 && waiting.length > 0 && this.isWanted(world)) this.bringOne(world, city, players[0], waiting, out);
  }

  /** Whether one has nothing left to do here. */
  private isDone(brain: PoliceBrainComponent): boolean {
    if (brain.wrecked) return brain.wreckedSec >= this.police.tuning.wreck.staySec;
    return !brain.chasing && !brain.roadblock && brain.searchTimer <= 0;
  }

  /** Only for a player whom a cop sees; how many hunt in an escape is up to its mission. */
  private isWanted(world: ECSWorld): boolean {
    const { police } = this;
    return police.enabled && police.anyChasing && !police.searching && !police.arresting && !police.escapeNow(world);
  }

  private bringOne(world: ECSWorld, city: CitySim, playerId: EntityId, waiting: readonly EntityId[], out: ReadonlyMap<string, number>): void {
    const { tuning, heatLevel, state } = this.police;
    const { catchUp, reserve } = tuning;
    // One of each kind before the second of any.
    const count = (w: EntityId) => out.get(world.requireComponent(w, PoliceBrainComponent).reserve) ?? 0;
    const id = [...waiting].sort((a, b) => count(a) - count(b)).find((w) => {
      const unit = reserveUnit(state, world.requireComponent(w, PoliceBrainComponent));
      return unit !== undefined && (out.get(unit.prefab) ?? 0) < atHeat(unit.cars, heatLevel);
    });
    if (id === undefined) return;
    const { position, velocity } = world.requireComponent(playerId, PlayerVehicleComponent).vehicle;
    const { offWayDeg } = reserveUnit(state, world.requireComponent(id, PoliceBrainComponent))!;
    const spot = this.streets.spot(world, city, position, velocity, ...reserve.fromM, Math.cos((offWayDeg * Math.PI) / 180));
    if (!spot) {
      this.waitSec = RETRY_SEC;
      return;
    }
    world.requireComponent(id, ActiveComponent).active = true;
    this.streets.join(world.requireComponent(id, PoliceBrainComponent), world.requireComponent(id, KinematicBodyComponent), spot, Math.max(catchUp.speedMs, Math.hypot(velocity.x, velocity.z) * reserve.startShare));
    state.calls.push({ kind: 'special', x: spot.x, z: spot.z });
    this.waitSec = reserve.againSec;
  }
}

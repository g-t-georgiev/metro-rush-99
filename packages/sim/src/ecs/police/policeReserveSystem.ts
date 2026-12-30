import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { flatLength } from '../../engine/math';
import type { CitySim } from '../../game/citySim';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent } from '../components';
import { CityResource } from '../resources';
import { ASK_AGAIN_SEC } from './operators';
import type { PolicePursuitSystem } from './policePursuitSystem';
import { reserveUnit } from './policeState';
import { UnseenStreets } from './unseenStreets';

/** With nowhere to put a car right now, look again after this long. */
const RETRY_SEC = 1;

/**
 * The special police cars, heavier or faster than the rest, which only a hot
 * chase brings out (`reserve` in the police tuning; which and when is SpecialDesk's). They wait switched off,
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
    this.streets = new UnseenStreets(police.state, police.control);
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
      if (active.active && this.police.control.specials.isDone(brain) && !this.streets.seen(city, at, body.position)) {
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
    const { police } = this;
    if (this.waitSec > 0 || !police.enabled) return;
    const next = police.control.specials.next(world, waiting, out, police.escapeNow(world) !== null);
    if (next !== undefined) this.bring(world, city, players[0], next);
  }

  private bring(world: ECSWorld, city: CitySim, playerId: EntityId, id: EntityId): void {
    const { tuning, state } = this.police;
    const { catchUp, reserve } = tuning;
    const { position, velocity } = world.requireComponent(playerId, PlayerVehicleComponent).vehicle;
    const { offWayDeg } = reserveUnit(state, world.requireComponent(id, PoliceBrainComponent))!;
    const spot = this.streets.spot(world, city, position, velocity, ...reserve.fromM, Math.cos((offWayDeg * Math.PI) / 180));
    if (!spot) {
      this.waitSec = RETRY_SEC;
      return;
    }
    if (!this.police.control.operators.take('special')) {
      this.waitSec = ASK_AGAIN_SEC;
      return;
    }
    world.requireComponent(id, ActiveComponent).active = true;
    this.streets.join(world, id, 'special', spot, Math.max(catchUp.speedMs, flatLength(velocity.x, velocity.z) * reserve.startShare));
    this.waitSec = reserve.againSec;
  }
}

import { atHeat } from '@metro/content';
import { ECSWorld, System, SystemContext } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../components';
import type { PoliceControlRoom } from './policeControlRoom';
import { joinChase, PoliceState } from './policeState';

/**
 * Sends more cars after a player whom a cop sees: the nearest free ones, from
 * wherever they stand or drive, one call at a time. How many depends on the
 * heat; the longer the chase, the further round they are called from, and with
 * nobody near the player for a while it takes more of them.
 */
export class PoliceDispatchSystem extends System {
  public readonly name = 'PoliceDispatchSystem';
  /** Seconds until the next call, and how long already no cop has been near the player. */
  private waitSec = 0;
  private aloneSec = 0;

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, player, escape, immune, felt, loseAfterSec } = s.step;
    const { dispatch, team } = s.tuning;
    this.waitSec = Math.max(0, this.waitSec - ctx.dt);
    s.shortOfCars = false;
    s.wantedCars = 0;
    if (s.heatLevel === 0 || escape || immune) {
      this.aloneSec = 0;
      return;
    }
    const near = s.chaseCandidates.some((c) => c.dist < team.rangeM);
    this.aloneSec = near ? Math.max(0, this.aloneSec - ctx.dt) : this.aloneSec + ctx.dt;
    s.wantedCars = atHeat(dispatch.cars, s.heatLevel) + Math.min(dispatch.extraCars, Math.floor(this.aloneSec / dispatch.aloneSec));
    // Nobody can say where to go while they are still looking.
    if (!felt || s.arresting || s.chaseCandidates.length >= s.wantedCars) return;

    let nearest = -1;
    let nearestM = dispatch.maxM;
    for (const id of cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (p.chasing || p.roadblock || p.wrecked || p.reserve || !world.requireComponent(id, ActiveComponent).active) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const dist = Math.hypot(position.x - player.position.x, position.z - player.position.z);
      if (dist >= nearestM) continue;
      nearest = id;
      nearestM = dist;
    }
    if (nearest < 0) {
      s.shortOfCars = true;
      return;
    }
    if (this.waitSec > 0 || nearestM > dispatch.startM + dispatch.growMs * s.chaseAgeSec) return;
    this.control.order(world, nearest, 'chase', 'called');
    joinChase(world.requireComponent(nearest, PoliceBrainComponent), loseAfterSec);
    this.waitSec = dispatch.againSec;
  }
}

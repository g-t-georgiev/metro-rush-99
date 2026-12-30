import { atHeat } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength } from '../../../engine/math';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import type { PoliceState } from '../policeState';

/**
 * Sends more cars after a player whom a cop sees: the nearest free ones, from
 * wherever they stand or drive, one call at a time. How many depends on the
 * heat; the longer the chase, the further round they are called from, and with
 * nobody near the player for a while it takes more of them.
 */
export class CallDesk {
  public readonly name = 'PoliceCallDesk';
  /** Seconds until the next call, and how long already no cop has been near the player. */
  private waitSec = 0;
  private aloneSec = 0;

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  public update(world: ECSWorld, { dt }: { dt: number }): void {
    const { state: s } = this;
    const { escape, immune, felt } = s.step;
    const { dispatch } = s.tuning;
    this.waitSec = Math.max(0, this.waitSec - dt);
    s.shortOfCars = false;
    s.wantedCars = 0;
    if (s.heatLevel === 0 || escape || immune) {
      this.aloneSec = 0;
      return;
    }
    const near = s.chaseCandidates.some((c) => c.dist < s.tuning.team.rangeM);
    this.aloneSec = near ? Math.max(0, this.aloneSec - dt) : this.aloneSec + dt;
    s.wantedCars = atHeat(dispatch.cars, s.heatLevel) + Math.min(dispatch.extraCars, Math.floor(this.aloneSec / dispatch.aloneSec));
    // Nobody can say where to go while they are still looking.
    if (!felt || s.arresting || s.chaseCandidates.length >= s.wantedCars) return;

    const { id, dist } = this.nearestFree(world);
    if (id < 0) {
      s.shortOfCars = true;
      return;
    }
    if (this.waitSec > 0 || dist > dispatch.startM + dispatch.growMs * s.chaseAgeSec) return;
    if (!this.control.operators.take('car')) return;
    this.control.chase.join(world, id, 'called');
    this.waitSec = dispatch.againSec;
  }

  private nearestFree(world: ECSWorld): { id: EntityId; dist: number } {
    const { cops, player } = this.state.step;
    const nearest = { id: -1, dist: this.state.tuning.dispatch.maxM };
    for (const id of cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (p.chasing || p.roadblock || p.wrecked || p.reserve || !world.requireComponent(id, ActiveComponent).active) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const dist = flatLength(position.x - player.position.x, position.z - player.position.z);
      if (dist < nearest.dist) Object.assign(nearest, { id, dist });
    }
    return nearest;
  }
}

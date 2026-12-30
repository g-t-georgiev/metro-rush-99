import { createRng } from '@metro/content';
import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength } from '../../../engine/math';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import type { PoliceState } from '../policeState';

/** Decides which of the free cars wait at the curb, and how long they wait or drive. `PoliceStandbySystem` finds the places and drives them there. */
export class CurbDesk {
  private readonly random = createRng(7);

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  /** Whether a cop, the `index`th of them, has nothing else to do, near enough to the player. */
  public isFree(world: ECSWorld, id: EntityId, index: number): boolean {
    const { step, tuning } = this.state;
    const p = world.requireComponent(id, PoliceBrainComponent);
    const { position } = world.requireComponent(id, KinematicBodyComponent).body;
    return world.requireComponent(id, ActiveComponent).active && !p.reserve && !p.wrecked && !p.chasing && !p.roadblock && !p.hunting && p.searchTimer <= 0 && !p.offRoute
      && !(step.waiting && index < step.escapeCops)
      && flatLength(step.player.position.x - position.x, step.player.position.z - position.z) <= tuning.patrol.maxM;
  }

  /** Whether one that drives has done so long enough, with `parked` others at the curb already. */
  public isDue(p: PoliceBrainComponent, parked: number, dt: number): boolean {
    const { share, cruiseSec } = this.state.tuning.standby;
    if (p.standbySec < 0) p.standbySec = this.random() < share ? 0 : this.between(cruiseSec);
    if (p.standby) return false;
    p.standbySec = Math.max(0, p.standbySec - dt);
    return p.standbySec === 0 && parked < Math.round(share * this.state.step.cops.length);
  }

  /** Has it wait at the place it has found. */
  public park(world: ECSWorld, id: EntityId, p: PoliceBrainComponent): void {
    const { y } = world.requireComponent(id, KinematicBodyComponent).body.position;
    p.standby = true;
    this.control.order(world, id, 'wait', 'curb', { x: p.standbyX, y, z: p.standbyZ });
    p.standbySec = this.between(this.state.tuning.standby.staySec);
  }

  /** Has it give up its place; what else it does is up to its order. */
  public driveOn(world: ECSWorld, id: EntityId, p: PoliceBrainComponent): void {
    p.standby = false;
    if (p.order.job === 'wait') this.control.order(world, id, 'patrol', 'drive-on');
    p.standbySec = this.between(this.state.tuning.standby.cruiseSec);
  }

  public between([lo, hi]: readonly [number, number]): number {
    return lo + this.random() * (hi - lo);
  }
}

import type { ECSWorld, EntityId } from '@metro/shared';
import type { Vec3 } from '../../../engine/math';
import { flatLength } from '../../../engine/math';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import { type PoliceState, replan } from '../policeState';

/** Decides who looks for a player who hides. `PoliceHuntSystem` drives them. */
export class SearchDesk {
  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  /** Sends the nearest free cars to where the player is said to be, and calls off all others. */
  public send(world: ECSWorld, tip: Readonly<Vec3>): void {
    const { cops } = this.state.step;
    this.control.report(world, 'tip', tip);
    const distance = (id: EntityId) => {
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      return flatLength(position.x - tip.x, position.z - tip.z);
    };
    const free = cops.filter((id) => {
      const p = world.requireComponent(id, PoliceBrainComponent);
      return world.requireComponent(id, ActiveComponent).active && !p.wrecked && !p.roadblock;
    });
    const sent = new Set(free.sort((a, b) => distance(a) - distance(b)).slice(0, this.state.tuning.hunt.cars));
    for (const id of cops) {
      if (!sent.has(id)) {
        this.callOff(world, id);
        continue;
      }
      this.control.order(world, id, 'search', 'tip', tip);
      const p = world.requireComponent(id, PoliceBrainComponent);
      p.searchTimer = 0;
      p.searchLeg = 0;
      replan(p);
    }
  }

  public callOff(world: ECSWorld, id: EntityId): void {
    const p = world.requireComponent(id, PoliceBrainComponent);
    if (!p.hunting) return;
    this.control.order(world, id, 'patrol', 'called-off');
    p.lookIn = [];
    p.offRoute = true;
  }
}

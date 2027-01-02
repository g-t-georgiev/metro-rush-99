import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength } from '../../../engine/math';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import { type PoliceState, replan } from '../policeState';

/**
 * Notices a cop on the chase who wants to drive and gets nowhere. It says so, its
 * part goes to another one, and it is given none for a while: it just goes after the
 * player again as soon as it can.
 */
export class HandOverDesk {
  public readonly name = 'PoliceHandOverDesk';
  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  public update(world: ECSWorld, { dt }: { dt: number }): void {
    const { state: s } = this;
    const { afterSec, movedM, restSec } = s.tuning.stuck;
    for (const id of s.step.cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      p.outSec = Math.max(0, p.outSec - dt);
      const { x, z } = world.requireComponent(id, KinematicBodyComponent).body.position;
      if (!this.wantsToDrive(world, id, p) || flatLength(x - p.stuckX, z - p.stuckZ) > movedM) {
        p.stuckX = x;
        p.stuckZ = z;
        p.stuckSec = 0;
        continue;
      }
      p.stuckSec += dt;
      if (p.stuckSec < afterSec || p.outSec > 0 || restSec === 0) continue;
      p.stuckSec = 0;
      p.outSec = restSec;
      p.cutNode = -1;
      replan(p);
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      this.control.report(world, 'stuck', position, id);
    }
  }

  private wantsToDrive(world: ECSWorld, id: EntityId, p: Readonly<PoliceBrainComponent>): boolean {
    const { state: s } = this;
    if (!p.chasing || p.roadblock || p.wrecked || p.holding || p.gapPart !== 'none' || p.cutSec > 0) return false;
    if (s.arresting || s.playerStands || s.step.waiting || !world.requireComponent(id, ActiveComponent).active) return false;
    const steer = world.requireComponent(id, SteeringComponent);
    return steer.hasTarget && steer.targetSpeed > 0 && !steer.hold;
  }
}

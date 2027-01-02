import type { ECSWorld, EntityId } from '@metro/shared';
import type { PoliceReason } from '../../../game/policeOrders';
import { assignPursuitRoles } from '../../../game/policeTactics';
import { ActiveComponent, PoliceBrainComponent } from '../../components';
import type { PoliceControlRoom } from '../policeControlRoom';
import { joinChase, type PoliceState } from '../policeState';
import { inTeam } from './teamDesk';

/** Decides who is on the chase, from what the cops see and feel, who gives up, and what each does in it. */
export class ChaseDesk {
  public readonly name = 'PoliceChaseDesk';
  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {}

  /** Puts a cop on the chase, to begin it afresh. */
  public join(world: ECSWorld, id: EntityId, why: PoliceReason): void {
    this.control.order(world, id, 'chase', why);
    joinChase(world.requireComponent(id, PoliceBrainComponent), this.state.step.loseAfterSec);
  }

  /** Lets go of one who is on it, `known` being whether anyone can say where the player is: too far off, or nobody has seen them for long enough. */
  public review(world: ECSWorld, id: EntityId, distM: number, known: boolean, dt: number): void {
    const { step, tuning } = this.state;
    const p = world.requireComponent(id, PoliceBrainComponent);
    if (known) {
      p.heatTimer = Math.max(p.heatTimer, step.loseAfterSec);
      p.searchLeg = 0;
      if (step.escape || distM <= tuning.sight.dropOutM) return;
      this.control.endChase(world, id, 'too-far');
      p.heatTimer = 0;
      return;
    }
    p.heatTimer = Math.max(0, Math.min(p.heatTimer, step.loseAfterSec) - dt);
    if (p.heatTimer > 0) return;
    this.control.endChase(world, id, 'lost');
    p.searchTimer = tuning.lose.lingerSec;
  }

  /** Gives everyone on the chase their part, but those who have a place in the team, and notes whether there is one and whether they see the player. */
  public update(world: ECSWorld): void {
    const { state: s } = this;
    const { cops, escapeCops, waiting, escape, felt } = s.step;
    // Whoever was stuck gets a part only if there is nobody else.
    const free = s.chaseCandidates.filter(({ id }) => world.requireComponent(id, PoliceBrainComponent).outSec <= 0);
    const roles = assignPursuitRoles(free.length > 0 ? free : s.chaseCandidates);
    s.anyChasing = false;
    for (let i = 0; i < cops.length; i++) {
      const id = cops[i];
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (!p.chasing || p.roadblock || p.wrecked || (waiting && i < escapeCops) || !world.requireComponent(id, ActiveComponent).active) continue;
      s.anyChasing = true;
      if (!inTeam(s, id)) p.role = p.cutNode >= 0 ? 'interceptor' : (roles.get(id) ?? (p.outSec > 0 ? 'blocker' : 'primary'));
    }
    s.searching = s.anyChasing && !felt && !(escape && escape.toldSec > 0);
  }
}
